import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as fs from 'fs';
import * as path from 'path';
import { In, Repository } from 'typeorm';
import { AuthUser } from '../common/auth';
import { EventBus } from '../common/events';
import { mapLimit, repeatEvery, walkFiles } from '../common/util';
import { config } from '../config';
import { ComputeService } from '../compute/compute.service';
import { gpuEnv } from '../compute/gpus';
import { ComputeProvider } from '../compute/provider';
import { AuditService, NotificationsService, SettingsService } from '../core/core.services';
import { RealtimeGateway } from '../core/realtime.gateway';
import { Job } from '../entities';
import { ProjectsService } from '../projects/projects.service';
import { ResourcesService } from '../resources/resources.service';

/** How often queued and running jobs are checked, and how many providers are asked at once */
const POLL_MS = 4000;
const POLL_CONCURRENCY = 8;

/** Job outputs: files listed, and files looked at to find them */
const MAX_OUTPUTS = 200;
const MAX_SCANNED_FILES = 20_000;

/** Minimal shell-like argument splitting (quotes supported) */
export function splitArgs(s: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  let has = false;

  for (const ch of s || '') {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur || has) out.push(cur);

      cur = '';
      has = false;
    } else cur += ch;
  }

  if (cur || has) out.push(cur);

  return out;
}

const ACTIVE = ['queued', 'running'] as const;

@Injectable()
export class JobsService implements OnModuleInit {
  private log = new Logger('Jobs');
  /** Jobs whose process is being stopped right now */
  private cancelling = new Set<string>();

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
    repeatEvery(
      POLL_MS,
      () => this.poll(),
      (e) => this.log.warn('poll: ' + e.message),
    );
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
    const access = await this.projects.requireExecute(user, String(body.projectId));
    const kind = body.kind === 'shell' ? 'shell' : 'python';
    const command = String(body.command || '').trim();

    if (!command) throw new BadRequestException(kind === 'python' ? 'Choose a script to run' : 'Command is required');

    const provider = opts.forceLocal ? 'local' : this.compute.provider.name;
    // reserve the grade's resources (and the host's GPUs) one submission at a time
    const { job, res, gpuIds, timeLimitMin } = await this.resources.serialize(async () => {
      const quota = await this.settings.quotaFor(user.id);
      const active = await this.jobs.count({ where: { userId: user.id, status: In([...ACTIVE]) } });

      if (active >= quota.maxConcurrentJobs)
        throw new ForbiddenException(
          `You already have ${active} active jobs (limit ${quota.maxConcurrentJobs} in your ${quota.gradeName} grade)`,
        );

      const res = this.compute.resources(access.project, quota, { ...body, gpus: body.gpus ?? 0 });
      const { gpuIds } = await this.resources.reserve(user.id, quota, res, provider === 'local');
      const timeLimitMin = Math.max(1, Math.min(quota.jobTimeLimitMin, Number(body.timeLimitMin) || 60));
      const job = await this.jobs.save(
        this.jobs.create({
          projectId: access.project.id,
          userId: user.id,
          name: String(body.name || command.split(/\s+/)[0]).slice(0, 128),
          kind,
          command,
          cpu: res.cpu,
          memoryMb: res.memoryMb,
          gpus: res.gpus,
          gpuIds: gpuIds.join(','),
          timeLimitMin,
          provider,
          partition: provider === 'slurm' ? body.partition || config.compute.slurmPartition || null : null,
        }),
      );

      return { job, res, gpuIds, timeLimitMin };
    });
    const projectDir = this.projects.dir(access.project.id);
    let argv: string[];

    if (kind === 'python') {
      const [script, ...args] = splitArgs(command);

      if (!script.endsWith('.py') && !script.startsWith('-m'))
        throw new BadRequestException('Python jobs run a .py file (or "-m module")');

      argv = [this.compute.pythonFor(projectDir, access.project), script, ...args];
    } else {
      argv = process.platform === 'win32' ? ['cmd', '/c', command] : ['bash', '-lc', command];
    }

    try {
      const r = await this.providerFor(job).submitJob({
        jobId: job.id,
        jobDir: this.dir(job.id),
        projectDir,
        argv,
        cpu: res.cpu,
        memoryMb: res.memoryMb,
        gpus: res.gpus,
        gpuIds,
        timeLimitMin,
        partition: job.partition,
        userId: user.id,
        username: user.username,
        env: await this.compute.env(user, access.project, projectDir, {
          ...(opts.env || {}),
          LABX_JOB_ID: job.id,
          ...(provider === 'local' ? gpuEnv(gpuIds) : {}),
        }),
      });

      await this.jobs.update(job.id, { externalId: r.externalId, node: r.node ?? null });
    } catch (error) {
      await this.jobs.update(job.id, {
        status: 'failed',
        message: String(error.message).slice(0, 2000),
        finishedAt: new Date(),
      });

      throw new BadRequestException('Job submission failed: ' + error.message);
    }

    this.projects.record(access.project.id, user, 'job.submitted', `submitted job "${job.name}"`, { jobId: job.id });
    this.audit.record(user, 'job.submit', job.id, { command, provider });

    return this.jobs.findOne({ where: { id: job.id } });
  }

  /** Brings every queued or running job up to date with its provider, a few jobs at a time */
  async poll() {
    const active = await this.jobs.find({ where: { status: In([...ACTIVE]) } });

    await mapLimit(
      active.filter((job) => job.externalId),
      POLL_CONCURRENCY,
      (job) => this.pollJob(job),
    );
  }

  private async pollJob(job: Job) {
    const state = await this.providerFor(job)
      .jobState(job.externalId!, this.dir(job.id))
      .catch(() => null);

    // cancel() reports the end of a job that it stops itself
    if (!state || state.status === job.status || this.cancelling.has(job.id)) return;

    const patch: Partial<Job> = { status: state.status };

    if (state.exitCode !== undefined) patch.exitCode = state.exitCode;

    if (state.node) patch.node = state.node;

    if (state.message) patch.message = state.message.slice(0, 2000);

    if (state.status === 'running' && !job.startedAt) patch.startedAt = state.startedAt || new Date();

    if (!ACTIVE.includes(state.status as any)) {
      patch.finishedAt = state.finishedAt || new Date();

      if (!job.startedAt) patch.startedAt = state.startedAt || patch.finishedAt;
    }

    await this.jobs.update(job.id, patch);
    this.bus.emit('topic', { topic: 'job:' + job.id, event: 'job', data: { ...job, ...patch } });

    if (!ACTIVE.includes(state.status as any)) {
      await this.notify.notify(job.userId, {
        type: state.status === 'completed' ? 'job.completed' : 'job.failed',
        title: `Job "${job.name}" ${state.status}`,
        body: state.exitCode != null ? `Exit code ${state.exitCode}` : state.message || '',
        link: `/jobs/${job.id}`,
      });
      this.projects.record(job.projectId, null, 'job.' + state.status, `job "${job.name}" ${state.status}`, {
        jobId: job.id,
      });
    }
  }

  async get(user: AuthUser, id: string) {
    const job = await this.jobs.findOne({ where: { id }, relations: ['project', 'user'] });

    if (!job) throw new NotFoundException('Job not found');

    if (job.userId !== user.id && user.role !== 'admin') await this.projects.require(user, job.projectId, 'viewer');

    return job;
  }

  /** Seeing a job is not enough to cancel or delete it: only its submitter and the project's admins may */
  async canManage(user: AuthUser, job: Job) {
    if (job.userId === user.id) return true;

    const { role } = await this.projects.access(user, job.projectId);

    return role === 'owner' || role === 'admin';
  }

  private async getManaged(user: AuthUser, id: string) {
    const job = await this.get(user, id);

    if (!(await this.canManage(user, job)))
      throw new ForbiddenException('Only the submitter or a project admin can do this');

    return job;
  }

  async cancel(user: AuthUser, id: string) {
    const job = await this.getManaged(user, id);

    if (!ACTIVE.includes(job.status as any)) throw new BadRequestException('Job is not active');

    if (this.cancelling.has(id)) throw new BadRequestException('Job is already being cancelled');

    this.cancelling.add(id);

    try {
      if (job.externalId) await this.stopProcess(job);

      await this.jobs.update(id, { status: 'cancelled', finishedAt: new Date() });
    } finally {
      this.cancelling.delete(id);
    }

    this.audit.record(user, 'job.cancel', id);

    return { ok: true };
  }

  /** Resources are given back when a job is cancelled, so a job that keeps running must not be marked as cancelled */
  private async stopProcess(job: Job) {
    const provider = this.providerFor(job);
    const dir = this.dir(job.id);

    try {
      await provider.cancelJob(job.externalId!, dir);
    } catch (error: any) {
      this.log.warn(`cancel ${job.id}: ${error.message}`);

      // It may simply have ended first
      const state = await provider.jobState(job.externalId!, dir).catch(() => null);

      if (!state || ACTIVE.includes(state.status as any))
        throw new ServiceUnavailableException('The job could not be stopped. Try again or tell an administrator.');
    }
  }

  /** Delete a job with its logs; an active job is cancelled first */
  async remove(user: AuthUser, id: string) {
    const job = await this.getManaged(user, id);

    if (ACTIVE.includes(job.status as any)) await this.cancel(user, id);

    await this.jobs.delete(id);
    fs.rmSync(this.dir(id), { recursive: true, force: true });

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
  /** Files of the project written while the job ran (its results), at most MAX_OUTPUTS */
  async outputs(job: Job) {
    if (!job.startedAt) return [];

    const since = job.startedAt.getTime() - 1000;
    const until = (job.finishedAt?.getTime() ?? Date.now()) + 5000;
    const out: { path: string; size: number }[] = [];

    for await (const file of walkFiles(this.projects.dir(job.projectId), { max: MAX_SCANNED_FILES })) {
      if (file.stat.mtimeMs < since || file.stat.mtimeMs > until) continue;

      out.push({ path: file.path, size: file.stat.size });

      if (out.length >= MAX_OUTPUTS) break;
    }

    return out;
  }
}
