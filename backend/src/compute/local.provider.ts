import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { execFileSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { config } from '../config';
import {
  ComputeProvider,
  ExecContext,
  JobSpec,
  JobState,
  jupyterArgs,
  NodeInfo,
  portOpen,
  readRunnerStatus,
  RUNNER,
  runnerToState,
  WorkspaceSpec,
  WorkspaceState,
  wrapArgv,
} from './provider';
import { gpuDeviceFiles, localGpus } from './gpus';
import { isOurProcess, pidAlive, stopTree } from './processes';
import { SandboxOptions, sandboxArgv, userEnv } from './sandbox';

const isWin = process.platform === 'win32';
/** A cancelled job may take 3 s to end (job_runner.py then kills it), a kernel server closes its kernels first */
const JOB_GRACE_MS = 5000;
const WORKSPACE_GRACE_MS = 5000;

function hasCommand(cmd: string) {
  return resolveCommand(cmd) !== null;
}

/** Absolute path of an executable (a path is checked, a bare name is looked up on PATH), or null */
function resolveCommand(cmd: string): string | null {
  if (path.isAbsolute(cmd) || cmd.includes('/') || cmd.includes('\\')) {
    if (fs.existsSync(cmd)) return cmd;

    if (isWin && fs.existsSync(cmd + '.exe')) return cmd + '.exe';

    return null;
  }

  try {
    const out = execFileSync(isWin ? 'where' : 'which', [cmd], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const found = out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    // Without a shell, Windows can only start real executables (not .cmd/.bat shims)
    return (isWin ? found.find((f) => /\.exe$/i.test(f)) : found[0]) || null;
  } catch {
    return null;
  }
}

/**
 * Runs workspaces and jobs as local processes. CPU and memory limits are applied with cgroups
 * through `systemd-run --scope` (LOCAL_LIMITS=systemd), or with prlimit (LOCAL_LIMITS=prlimit).
 * Processes are detached, so batch jobs survive browser disconnects and backend restarts.
 */
export class LocalProvider implements ComputeProvider {
  readonly name = 'local' as const;
  private log = new Logger('LocalProvider');
  private limits: string;

  constructor() {
    this.limits = config.compute.limits;

    if (this.limits === 'systemd' && !hasCommand('systemd-run')) this.limits = 'none';

    if (this.limits === 'prlimit' && !hasCommand('prlimit')) this.limits = 'none';

    this.log.log(`Resource limits: ${this.limits}`);
  }

  /** Prefix argv with resource-limit and sandbox wrappers */
  limitArgv(argv: string[], ctx: ExecContext, unit?: string, box: Omit<SandboxOptions, 'projectDir'> = {}): string[] {
    const devices = gpuDeviceFiles(ctx.gpuIds || []);
    let out = wrapArgv(sandboxArgv(argv, { projectDir: ctx.projectDir, devices, ...box }), ctx);

    if (this.limits === 'systemd') {
      const pre = [
        'systemd-run',
        '--scope',
        '--quiet',
        '--collect',
        `-p`,
        `MemoryMax=${ctx.memoryMb}M`,
        `-p`,
        `CPUQuota=${Math.round(ctx.cpu * 100)}%`,
        `-p`,
        'TasksMax=512',
      ];

      if (unit) pre.push(`--unit=${unit}`);

      out = [...pre, ...out];
    } else if (this.limits === 'prlimit') {
      // RLIMIT_AS is a coarse memory limit; leave headroom for virtual-memory-hungry libraries
      out = ['prlimit', `--as=${(ctx.memoryMb + 2048) * 1024 * 1024}`, '--nproc=512', '--', ...out];
    }

    return out;
  }

  async submitJob(spec: JobSpec) {
    fs.mkdirSync(spec.jobDir, { recursive: true });

    const runnerArgs = [
      RUNNER,
      '--dir',
      spec.jobDir,
      '--cwd',
      spec.projectDir,
      '--timeout',
      String(spec.timeLimitMin * 60),
      '--',
      ...spec.argv,
    ];
    const argv = this.limitArgv([config.compute.python, ...runnerArgs], spec, `labx-job-${spec.jobId}`, {
      rw: [spec.jobDir],
      ro: [RUNNER],
      outlivesApi: true,
    });
    const child = spawn(argv[0], argv.slice(1), {
      cwd: spec.projectDir,
      env: userEnv(spec.env),
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });

    child.unref();
    fs.writeFileSync(path.join(spec.jobDir, 'launcher.pid'), String(child.pid));

    return { externalId: String(child.pid), node: os.hostname() };
  }

  private jobAlive(externalId: string, jobDir: string) {
    // The runner's own idea of its PID (status.json) is only valid outside a sandbox; Windows has none
    if (isWin) return pidAlive(Number(readRunnerStatus(jobDir)?.runnerPid || externalId));

    return isOurProcess(Number(externalId), jobDir);
  }

  async jobState(externalId: string, jobDir: string): Promise<JobState> {
    const state = runnerToState(readRunnerStatus(jobDir));

    if (state && state.status !== 'running') return state;

    if (this.jobAlive(externalId, jobDir)) return state || { status: 'queued' };

    // It may have written its final status just before it ended
    const last = runnerToState(readRunnerStatus(jobDir));

    if (last && last.status !== 'running') return last;

    // Process gone without a final status: crashed / killed / host rebooted
    return {
      status: 'failed',
      exitCode: state?.exitCode ?? null,
      message: 'Job process ended unexpectedly',
      finishedAt: new Date(),
    };
  }

  async cancelJob(externalId: string, jobDir: string) {
    if (isWin) {
      const s = readRunnerStatus(jobDir);

      if (!(await stopTree(Number(s?.runnerPid || externalId)))) throw new Error('The job did not end');

      fs.writeFileSync(
        path.join(jobDir, 'status.json'),
        JSON.stringify({ ...(s || {}), state: 'cancelled', finishedAt: new Date().toISOString() }),
      );
    } else if (this.jobAlive(externalId, jobDir) && !(await stopTree(Number(externalId), JOB_GRACE_MS))) {
      throw new Error('The job did not end');
    }
  }

  private usedPorts = new Set<number>();

  private async freePort(): Promise<number> {
    for (let p = config.compute.portMin; p <= config.compute.portMax; p++) {
      if (this.usedPorts.has(p)) continue;

      if (!(await portOpen('127.0.0.1', p, 150))) {
        this.usedPorts.add(p);
        setTimeout(() => this.usedPorts.delete(p), 60_000);

        return p;
      }
    }

    throw new Error('No free workspace port available');
  }

  async startWorkspace(spec: WorkspaceSpec) {
    const bin = resolveCommand(config.compute.jupyter);

    if (!bin) {
      throw new ServiceUnavailableException(
        `The notebook kernel server is not installed: '${config.compute.jupyter}' was not found. ` +
          'Install jupyter_server and ipykernel (Python 3.12) and set JUPYTER_BIN in backend/.env.',
      );
    }

    fs.mkdirSync(spec.workspaceDir, { recursive: true });

    const port = await this.freePort();
    const argv = this.limitArgv([bin, ...jupyterArgs(spec, '127.0.0.1', port)], spec, `labx-ws-${spec.workspaceId}`, {
      rw: [spec.workspaceDir],
      outlivesApi: true,
    });
    const logFd = fs.openSync(path.join(spec.workspaceDir, 'jupyter.log'), 'w');
    const child = spawn(argv[0], argv.slice(1), {
      cwd: spec.projectDir,
      env: userEnv(spec.env),
      detached: true,
      stdio: ['ignore', logFd, logFd],
      windowsHide: true,
    });

    child.on('error', (e) =>
      fs.appendFileSync(path.join(spec.workspaceDir, 'jupyter.log'), `\nspawn error: ${e.message}\n`),
    );
    child.unref();
    fs.closeSync(logFd);

    return { externalId: String(child.pid), host: '127.0.0.1', port };
  }

  async workspaceState(
    externalId: string,
    workspaceDir: string,
    host?: string | null,
    port?: number | null,
  ): Promise<WorkspaceState> {
    if (!isOurProcess(Number(externalId), path.basename(workspaceDir))) {
      let tail = '';

      try {
        tail = fs.readFileSync(path.join(workspaceDir, 'jupyter.log'), 'utf8').slice(-1500);
      } catch {}

      return { running: false, message: tail };
    }

    const up = !!port && (await portOpen(host || '127.0.0.1', port));

    return { running: up, pending: !up, host, port };
  }

  async stopWorkspace(externalId: string, workspaceDir: string) {
    const pid = Number(externalId);

    if (isOurProcess(pid, path.basename(workspaceDir)) && !(await stopTree(pid, WORKSPACE_GRACE_MS)))
      this.log.warn(`Kernel server process ${pid} did not end`);
  }

  async nodes(): Promise<NodeInfo[]> {
    const gpus = await localGpus();

    return [
      {
        name: os.hostname(),
        cpus: os.cpus().length,
        memoryMb: Math.round(os.totalmem() / 1048576),
        state: 'up',
        partitions: 'local',
        cpuLoad: os.loadavg()[0],
        gpus: gpus.length,
        gpuDevices: gpus.map(({ index, name, memoryMb, memoryUsedMb, utilization }) => ({
          index,
          name,
          memoryMb,
          memoryUsedMb,
          utilization,
        })),
      },
    ];
  }

  async partitions() {
    return ['local'];
  }
}
