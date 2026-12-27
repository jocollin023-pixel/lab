import { Logger } from '@nestjs/common';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { config } from '../config';
import { JobStatus } from '../entities';
import {
  ComputeProvider,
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
import { baseUserEnv, sandboxScript } from './sandbox';

function sh(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim()));
      else resolve(stdout);
    });
  });
}

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

function slurmTime(min: number) {
  const m = Math.max(1, Math.round(min));

  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:00`;
}

const SLURM_STATE: Record<string, JobStatus> = {
  PENDING: 'queued',
  CONFIGURING: 'queued',
  REQUEUED: 'queued',
  RESIZING: 'queued',
  SUSPENDED: 'queued',
  RUNNING: 'running',
  COMPLETING: 'running',
  COMPLETED: 'completed',
  FAILED: 'failed',
  NODE_FAIL: 'failed',
  BOOT_FAIL: 'failed',
  OUT_OF_MEMORY: 'failed',
  PREEMPTED: 'failed',
  CANCELLED: 'cancelled',
  TIMEOUT: 'timeout',
  DEADLINE: 'timeout',
};

/**
 * Slurm implementation. Requires sbatch/squeue/sacct/scancel/sinfo on the control node and a shared
 * filesystem (DATA_DIR) mounted at the same path on all compute nodes.
 */
export class SlurmProvider implements ComputeProvider {
  readonly name = 'slurm' as const;
  private log = new Logger('SlurmProvider');

  private header(
    name: string,
    spec: { cpu: number; memoryMb: number; projectDir: string; gpus?: number },
    timeMin: number,
    out: string,
    partition?: string | null,
  ) {
    const lines = [
      '#!/bin/bash',
      `#SBATCH --job-name=${name}`,
      `#SBATCH --cpus-per-task=${Math.max(1, Math.ceil(spec.cpu))}`,
      `#SBATCH --mem=${spec.memoryMb}M`,
      `#SBATCH --time=${slurmTime(timeMin)}`,
      `#SBATCH --output=${out}`,
      `#SBATCH --chdir=${spec.projectDir}`,
      // Do not copy the API's environment (database password, JWT secret…) into the job
      '#SBATCH --export=NONE',
    ];

    if (partition) lines.push(`#SBATCH --partition=${partition}`);

    if (spec.gpus && spec.gpus > 0)
      lines.push(`#SBATCH --gres=${config.compute.slurmGpuGres}:${Math.round(spec.gpus)}`);

    return lines;
  }

  /** The job's whole environment: the safe part of the API's (PATH, locale…) plus the platform's per-user variables */
  private envLines(env: Record<string, string>) {
    return Object.entries({ ...baseUserEnv(), ...env })
      .filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
      .map(([k, v]) => `export ${k}=${q(v)}`);
  }

  /** EXEC_WRAPPER words for this user, shell-quoted */
  private prefix(spec: JobSpec | WorkspaceSpec) {
    return wrapArgv([], spec).map(q).join(' ');
  }

  async submitJob(spec: JobSpec) {
    fs.mkdirSync(spec.jobDir, { recursive: true });

    const script = path.join(spec.jobDir, 'job.sbatch');
    const argv = [config.compute.python, RUNNER, '--dir', spec.jobDir, '--cwd', spec.projectDir, '--', ...spec.argv];
    const lines = [
      ...this.header(
        `labx-${spec.jobId.slice(0, 8)}`,
        spec,
        spec.timeLimitMin,
        path.join(spec.jobDir, 'slurm.log'),
        spec.partition || config.compute.slurmPartition,
      ),
      ...this.envLines(spec.env),
      ...sandboxScript(
        argv.map(q).join(' '),
        { projectDir: spec.projectDir, rw: [spec.jobDir], ro: [RUNNER], gpus: (spec.gpus || 0) > 0 },
        this.prefix(spec),
      ),
      '',
    ];

    fs.writeFileSync(script, lines.join('\n'), { mode: 0o700 });

    const out = await sh('sbatch', ['--parsable', script]);
    const id = out.trim().split(';')[0];

    this.log.log(`submitted job ${spec.jobId} as slurm ${id}`);

    return { externalId: id };
  }

  async jobState(externalId: string, jobDir: string): Promise<JobState> {
    const runner = runnerToState(readRunnerStatus(jobDir));
    let slurmState = '';
    let node = '';

    try {
      const out = await sh('squeue', ['-h', '-j', externalId, '-o', '%T|%N']);

      [slurmState, node] = out.trim().split('|');
    } catch {}

    if (!slurmState) {
      try {
        const out = await sh('sacct', ['-j', externalId, '-n', '-X', '-P', '-o', 'State,ExitCode,NodeList']);
        const [st, ec, nl] = out.trim().split('\n')[0]?.split('|') || [];

        slurmState = (st || '').split(' ')[0];
        node = nl || '';

        if (runner && runner.status !== 'running') return { ...runner, node: runner.node || node };

        if (slurmState) {
          // Ended before the job runner started (e.g. no sandbox on the node): show the end of the Slurm log
          let message: string | undefined;

          if (!runner) {
            try {
              message = fs.readFileSync(path.join(jobDir, 'slurm.log'), 'utf8').trim().slice(-1500) || undefined;
            } catch {}
          }

          return {
            status: SLURM_STATE[slurmState] || 'failed',
            exitCode: ec ? Number(ec.split(':')[0]) : null,
            node,
            finishedAt: new Date(),
            message,
          };
        }
      } catch {}
    }

    if (runner && runner.status !== 'running') return runner;

    if (!slurmState) return runner || { status: 'failed', message: 'Job not found in Slurm' };

    return {
      status: SLURM_STATE[slurmState] || 'queued',
      node: node || null,
      startedAt: runner?.startedAt,
      message: slurmState,
    };
  }

  async cancelJob(externalId: string) {
    await sh('scancel', [externalId]);
  }

  async startWorkspace(spec: WorkspaceSpec) {
    fs.mkdirSync(spec.workspaceDir, { recursive: true });

    const conn = path.join(spec.workspaceDir, 'connection.txt');

    try {
      fs.unlinkSync(conn);
    } catch {}

    const script = path.join(spec.workspaceDir, 'workspace.sbatch');
    const args = jupyterArgs(spec, '0.0.0.0', '$PORT').map((a) => (a.includes('$PORT') ? `"${a}"` : q(a)));
    const lines = [
      ...this.header(
        `labx-ws-${spec.workspaceId.slice(0, 8)}`,
        spec,
        spec.timeLimitMin,
        path.join(spec.workspaceDir, 'slurm.log'),
        config.compute.slurmWorkspacePartition || config.compute.slurmPartition,
      ),
      ...this.envLines(spec.env),
      `PORT=$(${config.compute.python} -c 'import socket;s=socket.socket();s.bind(("",0));print(s.getsockname()[1])')`,
      `echo "$(hostname):$PORT" > ${q(conn)}`,
      ...sandboxScript(
        [q(config.compute.jupyter), ...args].join(' '),
        { projectDir: spec.projectDir, rw: [spec.workspaceDir], gpus: (spec.gpus || 0) > 0 },
        this.prefix(spec),
      ),
      '',
    ];

    fs.writeFileSync(script, lines.join('\n'), { mode: 0o700 });

    const out = await sh('sbatch', ['--parsable', script]);

    return { externalId: out.trim().split(';')[0] };
  }

  async workspaceState(externalId: string, workspaceDir: string): Promise<WorkspaceState> {
    let state = '';

    try {
      state = (await sh('squeue', ['-h', '-j', externalId, '-o', '%T'])).trim();
    } catch {}

    if (!state) {
      let tail = '';

      try {
        tail = fs.readFileSync(path.join(workspaceDir, 'slurm.log'), 'utf8').slice(-1500);
      } catch {}

      return { running: false, message: tail || 'Workspace job ended' };
    }

    if (state !== 'RUNNING') return { running: false, pending: true, message: state };

    try {
      const [host, port] = fs.readFileSync(path.join(workspaceDir, 'connection.txt'), 'utf8').trim().split(':');
      const up = await portOpen(host, Number(port));

      return { running: up, pending: !up, host, port: Number(port) };
    } catch {
      return { running: false, pending: true, message: 'starting' };
    }
  }

  async stopWorkspace(externalId: string) {
    await sh('scancel', [externalId]).catch(() => undefined);
  }

  async nodes(): Promise<NodeInfo[]> {
    const out = await sh('sinfo', ['-N', '-h', '-o', '%N|%c|%m|%T|%P|%O|%C|%G']);
    const map = new Map<string, NodeInfo>();

    for (const line of out.split('\n').filter(Boolean)) {
      const [name, cpus, mem, state, part, load, cpuState, gres] = line.split('|');
      // GRES like gpu:4 or gpu:a100:2(S:0-1)
      const gpus = (gres || '')
        .split(',')
        .filter((g) => g.startsWith(config.compute.slurmGpuGres + ':'))
        .reduce(
          (n, g) =>
            n +
            (Number(
              g
                .replace(/\(.*\)/, '')
                .split(':')
                .pop(),
            ) || 0),
          0,
        );
      const alloc = Number((cpuState || '').split('/')[0]) || 0;
      const existing = map.get(name);

      if (existing) existing.partitions += ',' + part.replace('*', '');
      else
        map.set(name, {
          name,
          cpus: Number(cpus),
          memoryMb: Number(mem),
          state,
          partitions: part.replace('*', ''),
          cpuLoad: Number(load) || 0,
          allocCpus: alloc,
          gpus,
        });
    }

    return [...map.values()];
  }

  async partitions() {
    try {
      const out = await sh('sinfo', ['-h', '-o', '%P']);

      return [
        ...new Set(
          out
            .split('\n')
            .filter(Boolean)
            .map((p) => p.replace('*', '')),
        ),
      ];
    } catch {
      return [];
    }
  }
}
