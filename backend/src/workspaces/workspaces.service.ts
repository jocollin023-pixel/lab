import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as fs from 'fs';
import * as path from 'path';
import { In, Repository } from 'typeorm';
import { AuthUser } from '../common/auth';
import { EventBus } from '../common/events';
import { randomToken } from '../common/util';
import { config } from '../config';
import { ComputeService } from '../compute/compute.service';
import { gpuEnv } from '../compute/gpus';
import { AuditService, NotificationsService, SettingsService } from '../core/core.services';
import { RealtimeGateway } from '../core/realtime.gateway';
import { Workspace, WorkspaceEvent } from '../entities';
import { ProjectsService } from '../projects/projects.service';
import { ResourcesService } from '../resources/resources.service';

@Injectable()
export class WorkspacesService implements OnModuleInit {
  private log = new Logger('Workspaces');
  private accessCache = new Map<string, { at: number; ok: boolean }>();

  constructor(
    @InjectRepository(Workspace) public repo: Repository<Workspace>,
    @InjectRepository(WorkspaceEvent) private events: Repository<WorkspaceEvent>,
    private projects: ProjectsService,
    private compute: ComputeService,
    private settings: SettingsService,
    private notify: NotificationsService,
    private audit: AuditService,
    private bus: EventBus,
    private resources: ResourcesService,
  ) {}

  onModuleInit() {
    setInterval(() => this.poll().catch((e) => this.log.warn('poll: ' + e.message)), 3000).unref();
    RealtimeGateway.registerTopic('ws', async (userId, id) => !!userId && (await this.canUse(userId, id)));
  }

  dir(id: string) {
    return path.join(config.workspacesDir, id);
  }

  private event(ws: Workspace, type: string, message = '') {
    this.events.insert({ workspaceId: ws.id, type, message: message.slice(0, 4000) }).catch(() => undefined);
    this.bus.emit('topic', { topic: 'ws:' + ws.id, event: 'workspace', data: { id: ws.id, type, message } });
  }

  serialize(ws: Workspace) {
    const { token, ...rest } = ws as any;
    return { ...rest, url: ws.status === 'running' ? `/jupyter/${ws.id}/` : null };
  }

  async listForProject(user: AuthUser, projectId: string) {
    const a = await this.projects.require(user, projectId, 'viewer');
    const rows = await this.repo.find({ where: { projectId, status: In(['starting', 'running', 'stopping']) }, order: { createdAt: 'DESC' } });
    const mine = await this.repo.findOne({ where: { projectId, userId: user.id }, order: { createdAt: 'DESC' } });
    return { workspaces: rows.map((w) => this.serialize(w)), mine: mine ? this.serialize(mine) : null, canExecute: a.canExecute };
  }

  async listForUser(userId: string) {
    const rows = await this.repo.find({ where: { userId, status: In(['starting', 'running']) }, relations: ['project'] });
    return rows.map((w) => ({ ...this.serialize(w), project: { id: w.project.id, name: w.project.name } }));
  }

  async start(user: AuthUser, projectId: string, body: any = {}) {
    const a = await this.projects.requireExecute(user, projectId);
    // reservations run one at a time: the grade's CPUs, memory and the host's GPUs cannot be handed out twice
    return this.resources.serialize(() => this.startLocked(user, a, projectId, body));
  }

  private async startLocked(user: AuthUser, a: Awaited<ReturnType<ProjectsService['requireExecute']>>, projectId: string, body: any) {
    const existing = await this.repo.findOne({ where: { projectId, userId: user.id, status: In(['starting', 'running']) } });
    if (existing) return this.serialize(existing);
    const quota = await this.settings.quotaFor(user.id);
    const active = await this.repo.count({ where: { userId: user.id, status: In(['starting', 'running']) } });
    if (active >= quota.maxWorkspaces) throw new ForbiddenException(`Kernel server limit reached (${quota.maxWorkspaces} in your ${quota.gradeName} grade). Stop another one first.`);
    const res = this.compute.resources(a.project, quota, body);
    const local = this.compute.provider.name === 'local';
    const { gpuIds } = await this.resources.reserve(user.id, quota, res, local);
    const token = randomToken(24);
    let ws = await this.repo.findOne({ where: { projectId, userId: user.id } });
    ws = await this.repo.save(this.repo.create({
      ...(ws || {}), projectId, userId: user.id, kind: 'jupyter', status: 'starting', provider: this.compute.provider.name,
      token, cpu: res.cpu, memoryMb: res.memoryMb, gpus: res.gpus, gpuIds: gpuIds.join(','), message: '', startedAt: new Date(), stoppedAt: null, lastActivityAt: new Date(),
      externalId: null, host: null, port: null,
    }));
    const projectDir = this.projects.dir(projectId);
    const wsDir = this.dir(ws.id);
    fs.mkdirSync(wsDir, { recursive: true });
    try {
      const r = await this.compute.provider.startWorkspace({
        workspaceId: ws.id, workspaceDir: wsDir, token, baseUrl: `/jupyter/${ws.id}/`, projectDir,
        cpu: res.cpu, memoryMb: res.memoryMb, gpus: res.gpus, gpuIds, timeLimitMin: quota.workspaceTimeLimitMin, userId: user.id, username: user.username,
        env: await this.compute.env(user, a.project, projectDir, {
          ...(local ? gpuEnv(gpuIds) : {}),
          JUPYTER_RUNTIME_DIR: path.join(wsDir, 'runtime'),
          JUPYTER_CONFIG_DIR: path.join(wsDir, 'config'),
          IPYTHONDIR: path.join(wsDir, 'ipython'),
          LABX_WORKSPACE_ID: ws.id,
          // notebooks draw figures under the cell (scripts and jobs keep the file-only Agg backend)
          MPLBACKEND: 'module://matplotlib_inline.backend_inline',
        }),
      });
      await this.repo.update(ws.id, { externalId: r.externalId, host: r.host ?? null, port: r.port ?? null });
    } catch (e) {
      await this.repo.update(ws.id, { status: 'error', message: String(e.message).slice(0, 2000) });
      throw new BadRequestException('Could not start workspace: ' + e.message);
    }
    this.event(ws, 'starting');
    this.projects.record(projectId, user, 'workspace.started', 'started a notebook kernel server');
    this.audit.record(user, 'workspace.start', ws.id, { projectId });
    return this.serialize((await this.repo.findOne({ where: { id: ws.id } }))!);
  }

  async stop(user: AuthUser, id: string, reason = 'stopped by user') {
    const ws = await this.repo.findOne({ where: { id } });
    if (!ws) throw new NotFoundException();
    if (ws.userId !== user.id && user.role !== 'admin') await this.projects.require(user, ws.projectId, 'admin');
    await this.stopInternal(ws, reason);
    this.audit.record(user, 'workspace.stop', id);
    return { ok: true };
  }

  private async stopInternal(ws: Workspace, reason: string) {
    if (ws.externalId) await this.compute.provider.stopWorkspace(ws.externalId, this.dir(ws.id)).catch(() => undefined);
    await this.repo.update(ws.id, { status: 'stopped', stoppedAt: new Date(), message: reason });
    this.event(ws, 'stopped', reason);
    this.accessCache.clear();
  }

  async poll() {
    const rows = await this.repo.find({ where: { status: In(['starting', 'running']) } });
    for (const ws of rows) {
      if (!ws.externalId) continue;
      const st = await this.compute.provider.workspaceState(ws.externalId, this.dir(ws.id), ws.host, ws.port).catch(() => null);
      if (!st) continue;
      const quota = await this.settings.quotaFor(ws.userId);
      if (ws.startedAt && Date.now() - ws.startedAt.getTime() > quota.workspaceTimeLimitMin * 60_000) {
        await this.stopInternal(ws, 'time limit reached');
        await this.notify.notify(ws.userId, { type: 'workspace.stopped', title: 'Workspace stopped: time limit reached', link: `/projects/${ws.projectId}?tab=notebooks` });
        continue;
      }
      if (st.running) {
        const patch: Partial<Workspace> = {};
        if (ws.status !== 'running') patch.status = 'running';
        if (st.host && st.host !== ws.host) patch.host = st.host;
        if (st.port && st.port !== ws.port) patch.port = st.port;
        if (Object.keys(patch).length) {
          await this.repo.update(ws.id, patch);
          if (patch.status) this.event(ws, 'running');
        }
      } else if (!st.pending) {
        await this.repo.update(ws.id, { status: ws.status === 'starting' ? 'error' : 'stopped', stoppedAt: new Date(), message: (st.message || '').slice(-2000) });
        this.event(ws, ws.status === 'starting' ? 'error' : 'stopped', st.message || '');
      } else if (ws.status === 'starting' && ws.startedAt && Date.now() - ws.startedAt.getTime() > 10 * 60_000 && this.compute.provider.name === 'local') {
        await this.stopInternal(ws, 'Workspace did not start within 10 minutes');
      }
    }
  }

  /** Owner of the workspace, or a project member allowed to execute code (real-time collaboration) */
  async canUse(userId: string, wsId: string): Promise<boolean> {
    const key = userId + ':' + wsId;
    const c = this.accessCache.get(key);
    if (c && Date.now() - c.at < 30_000) return c.ok;
    let ok = false;
    const ws = await this.repo.findOne({ where: { id: wsId } });
    if (ws) {
      if (ws.userId === userId) ok = true;
      else {
        const a = await this.projects.access({ id: userId, username: '', role: 'user' }, ws.projectId).catch(() => null);
        ok = !!a?.canExecute;
      }
    }
    this.accessCache.set(key, { at: Date.now(), ok });
    return ok;
  }

  private lastTouch = new Map<string, number>();

  async proxyTarget(wsId: string) {
    const ws = await this.repo.createQueryBuilder('w').addSelect('w.token').where('w.id = :id', { id: wsId }).getOne();
    if (!ws || ws.status !== 'running' || !ws.port) return null;
    const last = this.lastTouch.get(wsId) || 0;
    if (Date.now() - last > 60_000) {
      this.lastTouch.set(wsId, Date.now());
      this.repo.update(wsId, { lastActivityAt: new Date() }).catch(() => undefined);
    }
    return { target: `http://${ws.host || '127.0.0.1'}:${ws.port}`, token: ws.token! };
  }

  async logs(user: AuthUser, id: string) {
    const ws = await this.repo.findOne({ where: { id } });
    if (!ws) throw new NotFoundException();
    if (!(await this.canUse(user.id, id)) && user.role !== 'admin') throw new ForbiddenException();
    let log = '';
    for (const f of ['jupyter.log', 'slurm.log']) {
      try { log += fs.readFileSync(path.join(this.dir(id), f), 'utf8').slice(-20000); } catch {}
    }
    const events = await this.events.find({ where: { workspaceId: id }, order: { createdAt: 'DESC' }, take: 50 });
    return { log, events };
  }
}
