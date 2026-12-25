import { Injectable } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { AuthUser } from '../common/auth';
import { config } from '../config';
import { Project } from '../entities';
import { RegistryService } from '../registry/registry.service';
import { LocalProvider } from './local.provider';
import { ComputeProvider } from './provider';
import { SlurmProvider } from './slurm.provider';

const isWin = process.platform === 'win32';

@Injectable()
export class ComputeService {
  readonly provider: ComputeProvider;
  /** Interactive script runs and terminals always execute on the control node */
  readonly local = new LocalProvider();

  constructor(private registry: RegistryService) {
    this.provider = config.compute.provider === 'slurm' ? new SlurmProvider() : this.local;
  }

  venvBin(projectDir: string) {
    return path.join(projectDir, '.venv', isWin ? 'Scripts' : 'bin');
  }

  hasVenv(projectDir: string) {
    return fs.existsSync(path.join(this.venvBin(projectDir), isWin ? 'python.exe' : 'python'));
  }

  pythonFor(projectDir: string) {
    return this.hasVenv(projectDir) ? path.join(this.venvBin(projectDir), isWin ? 'python.exe' : 'python') : config.compute.python;
  }

  /** Environment for every user process: project venv, pip → private registry, metadata */
  async env(user: AuthUser, project: Project, projectDir: string, extra: Record<string, string> = {}): Promise<Record<string, string>> {
    const env: Record<string, string> = {
      ...(await this.registry.pipEnv(user.id)),
      PYLAB: '1',
      PYLAB_USER: user.username,
      PYLAB_PROJECT_ID: project.id,
      PYLAB_PROJECT_NAME: project.name,
      PYTHONUNBUFFERED: '1',
      MPLBACKEND: 'Agg',
      ...extra,
    };
    if (this.hasVenv(projectDir)) {
      env.VIRTUAL_ENV = path.join(projectDir, '.venv');
      env.PATH = this.venvBin(projectDir) + path.delimiter + (process.env.PATH || '');
      // Kernels installed into the project venv (ipykernel install --prefix .venv) appear in the notebook kernel list
      env.JUPYTER_PATH = path.join(projectDir, '.venv', 'share', 'jupyter');
    }
    return env;
  }

  resources(project: Project, quota: { cpu: number; memoryMb: number; gpus?: number }, req?: { cpu?: number; memoryMb?: number; gpus?: number }) {
    const cpu = Math.min(quota.cpu, Number(req?.cpu) || project.resources?.cpu || Math.min(1, quota.cpu));
    const memoryMb = Math.min(quota.memoryMb, Number(req?.memoryMb) || project.resources?.memoryMb || Math.min(2048, quota.memoryMb));
    // GPUs only when asked for (the request, else the project's default); never more than the grade allows
    const wanted = req?.gpus !== undefined && req?.gpus !== null && String(req.gpus) !== '' ? Number(req.gpus) : Number(project.resources?.gpus) || 0;
    const gpus = Math.max(0, Math.min(quota.gpus ?? 0, Math.round(wanted) || 0));
    return { cpu: Math.max(0.25, cpu), memoryMb: Math.max(256, Math.round(memoryMb)), gpus };
  }
}
