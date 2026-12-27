import * as fs from 'fs';
import * as net from 'net';
import * as path from 'path';
import { config } from '../config';
import { JobStatus } from '../entities';

export const RUNNER = path.resolve(__dirname, '..', '..', 'assets', 'job_runner.py');

export interface ExecContext {
  userId: string;
  username: string;
  projectDir: string;
  cpu: number;
  memoryMb: number;
  env: Record<string, string>;
  /** number of GPUs (Slurm: --gres) */
  gpus?: number;
  /** GPU device indexes given on the local host */
  gpuIds?: number[];
}

export interface JobSpec extends ExecContext {
  jobId: string;
  jobDir: string;
  /** argv to run */
  argv: string[];
  timeLimitMin: number;
  partition?: string | null;
}

export interface WorkspaceSpec extends ExecContext {
  workspaceId: string;
  workspaceDir: string;
  token: string;
  baseUrl: string;
  timeLimitMin: number;
}

export interface JobState {
  status: JobStatus;
  exitCode?: number | null;
  node?: string | null;
  message?: string;
  startedAt?: Date | null;
  finishedAt?: Date | null;
}

export interface WorkspaceState {
  running: boolean;
  pending?: boolean;
  host?: string | null;
  port?: number | null;
  message?: string;
}

export interface NodeInfo {
  name: string;
  cpus: number;
  memoryMb: number;
  state: string;
  partitions: string;
  cpuLoad?: number;
  allocCpus?: number;
  /** GPUs: count (Slurm GRES) and, on the local host, the devices */
  gpus?: number;
  gpuDevices?: { index: number; name: string; memoryMb: number; memoryUsedMb: number; utilization: number }[];
}

/**
 * Common compute interface. The platform talks only to this interface, so the same
 * application runs on a single server (LocalProvider) or a Slurm cluster (SlurmProvider).
 */
export interface ComputeProvider {
  readonly name: 'local' | 'slurm';
  submitJob(spec: JobSpec): Promise<{ externalId: string; node?: string }>;
  jobState(externalId: string, jobDir: string): Promise<JobState>;
  cancelJob(externalId: string, jobDir: string): Promise<void>;
  startWorkspace(spec: WorkspaceSpec): Promise<{ externalId: string; host?: string; port?: number }>;
  workspaceState(
    externalId: string,
    workspaceDir: string,
    host?: string | null,
    port?: number | null,
  ): Promise<WorkspaceState>;
  stopWorkspace(externalId: string, workspaceDir: string): Promise<void>;
  nodes(): Promise<NodeInfo[]>;
  partitions(): Promise<string[]>;
}

/** Read the runner's status.json (shared between providers) */
export function readRunnerStatus(jobDir: string): any | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(jobDir, 'status.json'), 'utf8'));
  } catch {
    return null;
  }
}

export function runnerToState(s: any): JobState | null {
  if (!s) return null;

  return {
    status: s.state,
    exitCode: s.exitCode ?? null,
    node: s.host ?? null,
    startedAt: s.startedAt ? new Date(s.startedAt) : null,
    finishedAt: s.finishedAt ? new Date(s.finishedAt) : null,
  };
}

export function portOpen(host: string, port: number, timeout = 800): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });

    const done = (ok: boolean) => {
      s.destroy();
      resolve(ok);
    };

    s.setTimeout(timeout, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

export function jupyterArgs(spec: WorkspaceSpec, ip: string, port: number | string) {
  return [
    // Bare Jupyter server: kernels + REST only. The notebook UI is LabX's own (no JupyterLab).
    'server',
    '--no-browser',
    `--ServerApp.ip=${ip}`,
    `--ServerApp.port=${port}`,
    '--ServerApp.port_retries=0',
    `--ServerApp.base_url=${spec.baseUrl}`,
    `--ServerApp.root_dir=${spec.projectDir}`,
    `--IdentityProvider.token=${spec.token}`,
    '--ServerApp.allow_remote_access=True',
    '--ServerApp.trust_xheaders=True',
    '--ServerApp.disable_check_xsrf=False',
    `--ServerApp.tornado_settings={"headers":{"Content-Security-Policy":"frame-ancestors 'self'"}}`,
    // Shut the server down after it has been idle (no kernels, no connections)
    `--ServerApp.shutdown_no_activity_timeout=${config.compute.idleWorkspaceMinutes * 60}`,
    '--MappingKernelManager.cull_idle_timeout=3600',
  ];
}

/** Apply the optional EXEC_WRAPPER sandbox prefix */
export function wrapArgv(argv: string[], ctx: ExecContext): string[] {
  if (!config.compute.wrapper) return argv;

  const sub = (s: string) =>
    s
      .replace(/\{user\}/g, ctx.username)
      .replace(/\{userId\}/g, ctx.userId)
      .replace(/\{projectDir\}/g, ctx.projectDir)
      .replace(/\{cpu\}/g, String(ctx.cpu))
      .replace(/\{memMb\}/g, String(ctx.memoryMb));
  const prefix = config.compute.wrapper.split(/\s+/).filter(Boolean).map(sub);

  return [...prefix, ...argv];
}
