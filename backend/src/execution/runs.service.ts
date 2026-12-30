import { BadRequestException, ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import { AuthUser } from '../common/auth';
import { EventBus } from '../common/events';
import { randomToken, safeJoin } from '../common/util';
import { ComputeService } from '../compute/compute.service';
import { gpuEnv } from '../compute/gpus';
import { userEnv } from '../compute/sandbox';
import { ResourcesService } from '../resources/resources.service';
import { stopTree } from '../compute/processes';
import { SettingsService } from '../core/core.services';
import { RealtimeGateway } from '../core/realtime.gateway';
import { splitArgs } from '../jobs/jobs.service';
import { ProjectsService } from '../projects/projects.service';

interface Run {
  id: string;
  userId: string;
  projectId: string;
  path: string;
  proc: ChildProcess;
  buffer: { stream: string; data: string }[];
  bufferSize: number;
  exitCode: number | null;
  startedAt: number;
  timer?: NodeJS.Timeout;
}

/**
 * Interactive execution: runs a script inside the user's workspace context (control node) and
 * streams stdout/stderr over socket.io. For long computations users submit a batch job instead.
 */
@Injectable()
export class RunsService implements OnModuleInit {
  private runs = new Map<string, Run>();

  constructor(
    private projects: ProjectsService,
    private compute: ComputeService,
    private settings: SettingsService,
    private bus: EventBus,
    private resources: ResourcesService,
  ) {}

  onModuleInit() {
    RealtimeGateway.registerTopic('run', async (userId, id) => !!userId && this.runs.get(id)?.userId === userId);
  }

  private emit(run: Run, event: string, data: any) {
    this.bus.emit('topic', { topic: 'run:' + run.id, event, data });
  }

  async start(user: AuthUser, projectId: string, body: any) {
    const access = await this.projects.requireExecute(user, projectId);
    const mine = [...this.runs.values()].filter((r) => r.userId === user.id && r.exitCode === null);

    if (mine.length >= 3) throw new ForbiddenException('You already have 3 running scripts. Stop one first.');

    const projectDir = this.projects.dir(projectId);
    const rel = String(body.path || '');
    const file = safeJoin(projectDir, rel);

    if (!fs.existsSync(file) || !rel.endsWith('.py')) throw new BadRequestException('Choose a .py file to run');

    const quota = await this.settings.quotaFor(user.id);

    await this.resources.assertStorage(user.id, quota);

    const res = this.compute.resources(access.project, quota);
    const ctx = { userId: user.id, username: user.username, projectDir, ...res, env: {} };
    const argv = this.compute.local.limitArgv(
      [this.compute.pythonFor(projectDir, access.project), '-u', rel, ...splitArgs(String(body.args || ''))],
      ctx,
    );
    // interactive runs get no GPU (GPUs go to jobs and notebook kernels, which reserve them)
    const env = userEnv({ ...(await this.compute.env(user, access.project, projectDir)), ...gpuEnv([]) });
    const proc = spawn(argv[0], argv.slice(1), {
      cwd: projectDir,
      env,
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    const run: Run = {
      id: randomToken(12),
      userId: user.id,
      projectId,
      path: rel,
      proc,
      buffer: [],
      bufferSize: 0,
      exitCode: null,
      startedAt: Date.now(),
    };

    this.runs.set(run.id, run);

    const push = (stream: string) => (chunk: Buffer) => {
      const data = chunk.toString('utf8');

      run.buffer.push({ stream, data });
      run.bufferSize += data.length;

      while (run.bufferSize > 512 * 1024 && run.buffer.length > 1) run.bufferSize -= run.buffer.shift()!.data.length;

      this.emit(run, 'output', { stream, data });
    };

    proc.stdout?.on('data', push('stdout'));
    proc.stderr?.on('data', push('stderr'));
    proc.on('error', (e) => push('stderr')(Buffer.from(`Failed to start: ${e.message}\n`)));
    proc.on('close', (code) => {
      run.exitCode = code ?? -1;
      clearTimeout(run.timer);
      this.emit(run, 'exit', { code: run.exitCode, durationMs: Date.now() - run.startedAt });
      setTimeout(() => this.runs.delete(run.id), 10 * 60_000);
    });
    run.timer = setTimeout(() => {
      push('stderr')(
        Buffer.from(
          `\n[labx] interactive time limit reached (${quota.workspaceTimeLimitMin} min). Use a batch job for long runs.\n`,
        ),
      );
      this.kill(run);
    }, quota.workspaceTimeLimitMin * 60_000);
    this.projects.record(projectId, user, 'run.started', `ran ${rel}`);

    return { id: run.id, path: rel };
  }

  private kill(run: Run) {
    if (run.exitCode !== null) return;

    void stopTree(run.proc.pid!);
  }

  get(user: AuthUser, id: string) {
    const run = this.runs.get(id);

    if (!run || run.userId !== user.id) throw new NotFoundException('Run not found');

    return run;
  }

  snapshot(user: AuthUser, id: string) {
    const r = this.get(user, id);

    return { id: r.id, path: r.path, exitCode: r.exitCode, output: r.buffer, startedAt: r.startedAt };
  }

  input(user: AuthUser, id: string, data: string) {
    const r = this.get(user, id);

    if (r.exitCode !== null) throw new BadRequestException('Process has exited');

    r.proc.stdin?.write(data);

    return { ok: true };
  }

  stop(user: AuthUser, id: string) {
    this.kill(this.get(user, id));

    return { ok: true };
  }

  list(user: AuthUser, projectId: string) {
    return [...this.runs.values()]
      .filter((r) => r.userId === user.id && r.projectId === projectId)
      .map((r) => ({ id: r.id, path: r.path, exitCode: r.exitCode, startedAt: r.startedAt }));
  }
}
