import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as fs from 'fs';
import * as path from 'path';
import { In, Repository } from 'typeorm';
import { AuthUser } from '../common/auth';
import { EventBus } from '../common/events';
import { config } from '../config';
import { ComputeService } from '../compute/compute.service';
import { gpuEnv } from '../compute/gpus';
import { ComputeProvider } from '../compute/provider';
import { AuditService, NotificationsService, SettingsService } from '../core/core.services';
import { RealtimeGateway } from '../core/realtime.gateway';
import { Job } from '../entities';
import { ProjectsService } from '../projects/projects.service';
import { ResourcesService } from '../resources/resources.service';

/** Minimal shell-like argument splitting (quotes supported) */
export function splitArgs(s: string): string[] {
  const out: string[] = [];
  let cur = '', quote: string | null = null, has = false;
  for (const ch of s || '') {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch; has = true;
    } else if (/\s/.test(ch)) {
      if (cur || has) out.push(cur);
      cur = ''; has = false;
    } else cur += ch;
  }
  if (cur || has) out.push(cur);
  return out;
}

const ACTIVE = ['queued', 'running'] as const;

@Injectable()
export class JobsService implements OnModuleInit {
  private log = new Logger('Jobs');
  constructor(
    @InjectRepository(Job) public jobs: Repository<Job>,
    private projects: ProjectsService,
    private compute: ComputeService,
    private settings: SettingsService,
    private notify: NotificationsService,
    private audit: AuditService,
    private bus: EventBus,
    private resources: ResourcesService,
  ) {}

  onModuleInit() {
    setInterval(() => this.poll().catch((e) => this.log.warn('poll: ' + e.message)), 4000).unref();
    RealtimeGateway.registerTopic('job', async (userId, id) => {
      const job = await this.jobs.findOne({ where: { id } });
      if (!job || !userId) return false;
      if (job.userId === userId) return true;
      const a = await this.projects.access({ id: userId, username: '', role: 'user' }, job.projectId).catch(() => null);
      return !!a?.role && a.role !== 'guest';
    });
  }

  dir(jobId: string) {
    return path.join(config.jobsDir, jobId);
  }

  providerFor(job: Pick<Job, 'provider'>): ComputeProvider {
    return job.provider === 'local' ? this.compute.local : this.compute.provider;
  }

  /** `opts.env`: extra variables for the job, set by the platform itself (never taken from a request body) */
  async submit(user: AuthUser, body: any, opts: { forceLocal?: boolean; env?: Record<string, string> } = {}) {
    const a = await this.projects.requireExecute(user, String(body.projectId));
    const kind = body.kind === 'shell' ? 'shell' : 'python';
    const command = String(body.command || '').trim();
    if (!command) throw new BadRequestException(kind === 'python' ? 'Choose a script to run' : 'Command is required');
    const provider = opts.forceLocal ? 'local' : this.compute.provider.name;
    // reserve the grade's resources (and the host's GPUs) one submission at a time
    const { job, res, gpuIds, timeLimitMin } = await this.resources.serialize(async () => {
      const quota = await this.settings.quotaFor(user.id);
      const active = await this.jobs.count({ where: { userId: user.id, status: In([...ACTIVE]) } });
      if (active >= quota.maxConcurrentJobs) throw new ForbiddenException(`You already have ${active} active jobs (limit ${quota.maxConcurrentJobs} in your ${quota.gradeName} grade)`);
      const res = this.compute.resources(a.project, quota, { ...body, gpus: body.gpus ?? 0 });
      const { gpuIds } = await this.resources.reserve(user.id, quota, res, provider === 'local');
      const timeLimitMin = Math.max(1, Math.min(quota.jobTimeLimitMin, Number(body.timeLimitMin) || 60));
      const job = await this.jobs.save(this.jobs.create({
        projectId: a.project.id, userId: user.id, name: String(body.name || command.split(/\s+/)[0]).slice(0, 128),
        kind, command, cpu: res.cpu, memoryMb: res.memoryMb, gpus: res.gpus, gpuIds: gpuIds.join(','), timeLimitMin, provider,
        partition: provider === 'slurm' ? body.partition || config.compute.slurmPartition || null : null,
      }));
      return { job, res, gpuIds, timeLimitMin };
    });
    const projectDir = this.projects.dir(a.project.id);
    let argv: string[];
    if (kind === 'python') {
      const [script, ...args] = splitArgs(command);
      if (!script.endsWith('.py') && !script.startsWith('-m')) throw new BadRequestException('Python jobs run a .py file (or "-m module")');
      argv = [this.compute.pythonFor(projectDir, a.project), script, ...args];
    } else {
      argv = process.platform === 'win32' ? ['cmd', '/c', command] : ['bash', '-lc', command];
    }
    try {
      const r = await this.providerFor(job).submitJob({
        jobId: job.id, jobDir: this.dir(job.id), projectDir, argv, cpu: res.cpu, memoryMb: res.memoryMb, gpus: res.gpus, gpuIds, timeLimitMin,
        partition: job.partition, userId: user.id, username: user.username,
        env: await this.compute.env(user, a.project, projectDir, { ...(opts.env || {}), LABX_JOB_ID: job.id, ...(provider === 'local' ? gpuEnv(gpuIds) : {}) }),
      });
      await this.jobs.update(job.id, { externalId: r.externalId, node: r.node ?? null });
    } catch (e) {
      await this.jobs.update(job.id, { status: 'failed', message: String(e.message).slice(0, 2000), finishedAt: new Date() });
      throw new BadRequestException('Job submission failed: ' + e.message);
    }
    this.projects.record(a.project.id, user, 'job.submitted', `submitted job "${job.name}"`, { jobId: job.id });
    this.audit.record(user, 'job.submit', job.id, { command, provider });
    return this.jobs.findOne({ where: { id: job.id } });
  }

  async poll() {
    const active = await this.jobs.find({ where: { status: In([...ACTIVE]) } });
    for (const job of active) {
      if (!job.externalId) continue;
      const st = await this.providerFor(job).jobState(job.externalId, this.dir(job.id)).catch(() => null);
      if (!st || st.status === job.status) continue;
      const patch: Partial<Job> = { status: st.status };
      if (st.exitCode !== undefined) patch.exitCode = st.exitCode;
      if (st.node) patch.node = st.node;
      if (st.message) patch.message = st.message.slice(0, 2000);
      if (st.status === 'running' && !job.startedAt) patch.startedAt = st.startedAt || new Date();
      if (!ACTIVE.includes(st.status as any)) {
        patch.finishedAt = st.finishedAt || new Date();
        if (!job.startedAt) patch.startedAt = st.startedAt || patch.finishedAt;
      }
      await this.jobs.update(job.id, patch);
      this.bus.emit('topic', { topic: 'job:' + job.id, event: 'job', data: { ...job, ...patch } });
      if (!ACTIVE.includes(st.status as any)) {
        await this.notify.notify(job.userId, {
          type: st.status === 'completed' ? 'job.completed' : 'job.failed',
          title: `Job "${job.name}" ${st.status}`, body: st.exitCode != null ? `Exit code ${st.exitCode}` : st.message || '',
          link: `/jobs/${job.id}`,
        });
        this.projects.record(job.projectId, null, 'job.' + st.status, `job "${job.name}" ${st.status}`, { jobId: job.id });
      }
    }
  }

  async get(user: AuthUser, id: string) {
    const job = await this.jobs.findOne({ where: { id }, relations: ['project', 'user'] });
    if (!job) throw new NotFoundException('Job not found');
    if (job.userId !== user.id && user.role !== 'admin') await this.projects.require(user, job.projectId, 'viewer');
    return job;
  }

  async cancel(user: AuthUser, id: string) {
    const job = await this.get(user, id);
    if (job.userId !== user.id) await this.projects.require(user, job.projectId, 'admin');
    if (!ACTIVE.includes(job.status as any)) throw new BadRequestException('Job is not active');
    if (job.externalId) await this.providerFor(job).cancelJob(job.externalId, this.dir(job.id)).catch((e) => this.log.warn(e.message));
    await this.jobs.update(id, { status: 'cancelled', finishedAt: new Date() });
    this.audit.record(user, 'job.cancel', id);
    return { ok: true };
  }

  /** Read a log file from a byte offset (for live tailing) */
  readLog(jobId: string, stream: 'stdout' | 'stderr' | 'slurm', offset = 0, max = 256 * 1024) {
    const file = path.join(this.dir(jobId), `${stream}.log`);
    if (!fs.existsSync(file)) return { content: '', offset: 0, size: 0 };
    const size = fs.statSync(file).size;
    if (offset >= size) return { content: '', offset: size, size };
    const start = offset || Math.max(0, size - max);
    const len = Math.min(max, size - start);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, 'r');
    fs.readSync(fd, buf, 0, len, start);
    fs.closeSync(fd);
    return { content: buf.toString('utf8'), offset: start + len, size, truncated: !offset && start > 0 };
  }

  /** Project files created or changed while the job ran */
  outputs(job: Job) {
    if (!job.startedAt) return [];
    const root = this.projects.dir(job.projectId);
    const since = job.startedAt.getTime() - 1000;
    const until = (job.finishedAt?.getTime() ?? Date.now()) + 5000;
    const out: { path: string; size: number }[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (['.git', '.venv', '__pycache__', '.ipynb_checkpoints'].includes(e.name)) continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else {
          const st = fs.statSync(p);
          if (st.mtimeMs >= since && st.mtimeMs <= until) out.push({ path: path.relative(root, p).split(path.sep).join('/'), size: st.size });
        }
        if (out.length > 200) return;
      }
    };
    if (fs.existsSync(root)) walk(root);
    return out;
  }
}
