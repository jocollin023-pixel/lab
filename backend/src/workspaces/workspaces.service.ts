import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as fs from 'fs';
import * as path from 'path';
import { In, Repository } from 'typeorm';
import { AuthUser } from '../common/auth';
import { EventBus } from '../common/events';
import { TtlCache } from '../common/ttl-cache';
import { mapLimit, randomToken, repeatEvery } from '../common/util';
import { config } from '../config';
import { ComputeService } from '../compute/compute.service';
import { gpuEnv } from '../compute/gpus';
import { AuditService, NotificationsService, SettingsService } from '../core/core.services';
import { RealtimeGateway } from '../core/realtime.gateway';
import { Workspace, WorkspaceEvent } from '../entities';
import { ProjectsService } from '../projects/projects.service';
import { ResourcesService } from '../resources/resources.service';

/** How often kernel servers are checked, and how many at once */
const POLL_MS = 3000;
const POLL_CONCURRENCY = 8;

/** How long a "may use this kernel server" answer is reused */
const ACCESS_CACHE_MS = 30_000;

@Injectable()
export class WorkspacesService implements OnModuleInit {
  private log = new Logger('Workspaces');
  /** "user:workspace" → may this user use the kernel server (checked on every proxied request) */
  private accessCache = new TtlCache<Promise<boolean>>(ACCESS_CACHE_MS, 20_000);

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
    repeatEvery(
      POLL_MS,
      () => this.poll(),
      (e) => this.log.warn('poll: ' + e.message),
    );
    RealtimeGateway.registerTopic('ws', async (userId, id) => !!userId && (await this.canUse(userId, id)));
  }

  dir(id: string) {
    return path.join(config.workspacesDir, id);
  }

  private event(workspace: Workspace, type: string, message = '') {
    this.events.insert({ workspaceId: workspace.id, type, message: message.slice(0, 4000) }).catch(() => undefined);
    this.bus.emit('topic', {
      topic: 'ws:' + workspace.id,
      event: 'workspace',
      data: { id: workspace.id, type, message },
    });
  }

  serialize(workspace: Workspace) {
    const { token, ...rest } = workspace as any;

    return { ...rest, url: workspace.status === 'running' ? `/jupyter/${workspace.id}/` : null };
  }

  async listForProject(user: AuthUser, projectId: string) {
    const access = await this.projects.require(user, projectId, 'viewer');
    const rows = await this.repo.find({
      where: { projectId, status: In(['starting', 'running', 'stopping']) },
      order: { createdAt: 'DESC' },
    });
    const mine = await this.repo.findOne({ where: { projectId, userId: user.id }, order: { createdAt: 'DESC' } });

    return {
      workspaces: rows.map((workspace) => this.serialize(workspace)),
      mine: mine ? this.serialize(mine) : null,
      canExecute: access.canExecute,
    };
  }

  async listForUser(userId: string) {
    const rows = await this.repo.find({
      where: { userId, status: In(['starting', 'running']) },
      relations: ['project'],
    });

    return rows.map((workspace) => ({
      ...this.serialize(workspace),
      project: { id: workspace.project.id, name: workspace.project.name },
    }));
  }

  async start(user: AuthUser, projectId: string, body: any = {}) {
    const access = await this.projects.requireExecute(user, projectId);

    // reservations run one at a time: the grade's CPUs, memory and the host's GPUs cannot be handed out twice
    return this.resources.serialize(() => this.startLocked(user, access, projectId, body));
  }

  private async startLocked(
    user: AuthUser,
    access: Awaited<ReturnType<ProjectsService['requireExecute']>>,
    projectId: string,
    body: any,
  ) {
    const existing = await this.repo.findOne({
      where: { projectId, userId: user.id, status: In(['starting', 'running']) },
    });

    if (existing) return this.serialize(existing);

    const quota = await this.settings.quotaFor(user.id);
    const active = await this.repo.count({ where: { userId: user.id, status: In(['starting', 'running']) } });

    if (active >= quota.maxWorkspaces)
      throw new ForbiddenException(
        `Kernel server limit reached (${quota.maxWorkspaces} in your ${quota.gradeName} grade). Stop another one first.`,
      );

    const res = this.compute.resources(access.project, quota, body);
    const local = this.compute.provider.name === 'local';
    const { gpuIds } = await this.resources.reserve(user.id, quota, res, local);
    const token = randomToken(24);
    let workspace = await this.repo.findOne({ where: { projectId, userId: user.id } });

    workspace = await this.repo.save(
      this.repo.create({
        ...(workspace || {}),
        projectId,
        userId: user.id,
        kind: 'jupyter',
        status: 'starting',
        provider: this.compute.provider.name,
        token,
        cpu: res.cpu,
        memoryMb: res.memoryMb,
        gpus: res.gpus,
        gpuIds: gpuIds.join(','),
        message: '',
        startedAt: new Date(),
        stoppedAt: null,
        lastActivityAt: new Date(),
        externalId: null,
        host: null,
        port: null,
      }),
    );

    const projectDir = this.projects.dir(projectId);
    const wsDir = this.dir(workspace.id);

    fs.mkdirSync(wsDir, { recursive: true });

    try {
      const r = await this.compute.provider.startWorkspace({
        workspaceId: workspace.id,
        workspaceDir: wsDir,
        token,
        baseUrl: `/jupyter/${workspace.id}/`,
        projectDir,
        cpu: res.cpu,
        memoryMb: res.memoryMb,
        gpus: res.gpus,
        gpuIds,
        timeLimitMin: quota.workspaceTimeLimitMin,
        userId: user.id,
        username: user.username,
        env: await this.compute.env(user, access.project, projectDir, {
          ...(local ? gpuEnv(gpuIds) : {}),
          JUPYTER_RUNTIME_DIR: path.join(wsDir, 'runtime'),
          JUPYTER_CONFIG_DIR: path.join(wsDir, 'config'),
          IPYTHONDIR: path.join(wsDir, 'ipython'),
          LABX_WORKSPACE_ID: workspace.id,
          // notebooks draw figures under the cell (scripts and jobs keep the file-only Agg backend)
          MPLBACKEND: 'module://matplotlib_inline.backend_inline',
        }),
      });

      await this.repo.update(workspace.id, { externalId: r.externalId, host: r.host ?? null, port: r.port ?? null });
    } catch (error) {
      await this.repo.update(workspace.id, { status: 'error', message: String(error.message).slice(0, 2000) });

      throw new BadRequestException('Could not start workspace: ' + error.message);
    }

    this.event(workspace, 'starting');
    this.projects.record(projectId, user, 'workspace.started', 'started a notebook kernel server');
    this.audit.record(user, 'workspace.start', workspace.id, { projectId });

    return this.serialize((await this.repo.findOne({ where: { id: workspace.id } }))!);
  }

  async stop(user: AuthUser, id: string, reason = 'stopped by user') {
    const workspace = await this.repo.findOne({ where: { id } });

    if (!workspace) throw new NotFoundException();

    if (workspace.userId !== user.id && user.role !== 'admin')
      await this.projects.require(user, workspace.projectId, 'admin');

    await this.stopInternal(workspace, reason);
    this.audit.record(user, 'workspace.stop', id);

    return { ok: true };
  }

  private async stopInternal(workspace: Workspace, reason: string) {
    if (workspace.externalId)
      await this.compute.provider.stopWorkspace(workspace.externalId, this.dir(workspace.id)).catch(() => undefined);

    await this.repo.update(workspace.id, { status: 'stopped', stoppedAt: new Date(), message: reason });
    this.event(workspace, 'stopped', reason);
    this.accessCache.clear();
  }

  /** Brings every starting or running kernel server up to date, a few at a time; enforces the time limit */
  async poll() {
    const rows = await this.repo.find({ where: { status: In(['starting', 'running']) } });
    const quotas = new Map<string, Promise<{ workspaceTimeLimitMin: number }>>();

    const quotaOf = (userId: string) => {
      if (!quotas.has(userId)) quotas.set(userId, this.settings.quotaFor(userId));

      return quotas.get(userId)!;
    };

    await mapLimit(
      rows.filter((workspace) => workspace.externalId),
      POLL_CONCURRENCY,
      (workspace) => this.pollWorkspace(workspace, quotaOf),
    );
  }

  private async pollWorkspace(
    workspace: Workspace,
    quotaOf: (userId: string) => Promise<{ workspaceTimeLimitMin: number }>,
  ) {
    const state = await this.compute.provider
      .workspaceState(workspace.externalId!, this.dir(workspace.id), workspace.host, workspace.port)
      .catch(() => null);

    if (!state) return;

    const quota = await quotaOf(workspace.userId);

    if (workspace.startedAt && Date.now() - workspace.startedAt.getTime() > quota.workspaceTimeLimitMin * 60_000) {
      await this.stopInternal(workspace, 'time limit reached');
      await this.notify.notify(workspace.userId, {
        type: 'workspace.stopped',
        title: 'Workspace stopped: time limit reached',
        link: `/projects/${workspace.projectId}?tab=notebooks`,
      });

      return;
    }

    if (state.running) {
      const patch: Partial<Workspace> = {};

      if (workspace.status !== 'running') patch.status = 'running';

      if (state.host && state.host !== workspace.host) patch.host = state.host;

      if (state.port && state.port !== workspace.port) patch.port = state.port;

      if (Object.keys(patch).length) {
        await this.repo.update(workspace.id, patch);

        if (patch.status) this.event(workspace, 'running');
      }
    } else if (!state.pending) {
      await this.repo.update(workspace.id, {
        status: workspace.status === 'starting' ? 'error' : 'stopped',
        stoppedAt: new Date(),
        message: (state.message || '').slice(-2000),
      });
      this.event(workspace, workspace.status === 'starting' ? 'error' : 'stopped', state.message || '');
    } else if (
      workspace.status === 'starting' &&
      workspace.startedAt &&
      Date.now() - workspace.startedAt.getTime() > 10 * 60_000 &&
      this.compute.provider.name === 'local'
    ) {
      await this.stopInternal(workspace, 'Workspace did not start within 10 minutes');
    }
  }

  /** Owner of the workspace, or a project member allowed to execute code (real-time collaboration) */
  canUse(userId: string, wsId: string): Promise<boolean> {
    return this.accessCache.getOrSet(`${userId}:${wsId}`, async () => {
      const workspace = await this.repo.findOne({ where: { id: wsId } });

      if (!workspace) return false;

      if (workspace.userId === userId) return true;

      const access = await this.projects
        .access({ id: userId, username: '', role: 'user' }, workspace.projectId)
        .catch(() => null);

      return !!access?.canExecute;
    });
  }

  private lastTouch = new Map<string, number>();

  async proxyTarget(wsId: string) {
    const workspace = await this.repo
      .createQueryBuilder('w')
      .addSelect('w.token')
      .where('w.id = :id', { id: wsId })
      .getOne();

    if (!workspace || workspace.status !== 'running' || !workspace.port) return null;

    const last = this.lastTouch.get(wsId) || 0;

    if (Date.now() - last > 60_000) {
      this.lastTouch.set(wsId, Date.now());
      this.repo.update(wsId, { lastActivityAt: new Date() }).catch(() => undefined);
    }

    return { target: `http://${workspace.host || '127.0.0.1'}:${workspace.port}`, token: workspace.token! };
  }

  async logs(user: AuthUser, id: string) {
    const workspace = await this.repo.findOne({ where: { id } });

    if (!workspace) throw new NotFoundException();

    if (!(await this.canUse(user.id, id)) && user.role !== 'admin') throw new ForbiddenException();

    let log = '';

    for (const f of ['jupyter.log', 'slurm.log']) {
      try {
        log += fs.readFileSync(path.join(this.dir(id), f), 'utf8').slice(-20000);
      } catch {}
    }

    const events = await this.events.find({ where: { workspaceId: id }, order: { createdAt: 'DESC' }, take: 50 });

    return { log, events };
  }
}
