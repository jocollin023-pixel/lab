import { Injectable, Logger } from '@nestjs/common';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { AuthUser } from '../common/auth';
import { config } from '../config';
import { Project } from '../entities';
import { RegistryService } from '../registry/registry.service';
import { LocalProvider } from './local.provider';
import { ComputeProvider } from './provider';
import { interpreterFor, minorOf, venvVersion } from './pythons';
import { SlurmProvider } from './slurm.provider';

const isWin = process.platform === 'win32';

/** The file in a project .venv's site-packages that lists the platform Python's package folders */
export const PLATFORM_PTH = '_labx_platform.pth';

@Injectable()
export class ComputeService {
  readonly provider: ComputeProvider;
  /** Interactive script runs and terminals always execute on the control node */
  readonly local = new LocalProvider();

  private log = new Logger('Compute');
  private sites = new Map<string, string[]>();

  constructor(private registry: RegistryService) {
    this.provider = config.compute.provider === 'slurm' ? new SlurmProvider() : this.local;
  }

  venvBin(projectDir: string) {
    return path.join(projectDir, '.venv', isWin ? 'Scripts' : 'bin');
  }

  hasVenv(projectDir: string) {
    return fs.existsSync(path.join(this.venvBin(projectDir), isWin ? 'python.exe' : 'python'));
  }

  /** The Python that runs the project's code: its .venv, else the interpreter of the project's Python version */
  pythonFor(projectDir: string, project?: Project | null) {
    return this.hasVenv(projectDir)
      ? path.join(this.venvBin(projectDir), isWin ? 'python.exe' : 'python')
      : interpreterFor(project).path;
  }

  /**
   * The package folders of an interpreter (cached). The platform Python is itself a virtual environment, and a .venv
   * made from it with --system-site-packages only sees the *base* installation's packages, not the platform's
   * numpy, pandas, ipykernel… A project .venv therefore lists these folders in a .pth file (see linkPlatform).
   */
  platformSites(interpreter: string): string[] {
    const hit = this.sites.get(interpreter);

    if (hit) return hit;

    let found: string[] = [];

    try {
      const out = execFileSync(
        interpreter,
        [
          '-I',
          '-c',
          'import json,site;print(json.dumps([p for p in site.getsitepackages() if p.endswith(("site-packages","dist-packages"))]))',
        ],
        { encoding: 'utf8', timeout: 20_000, windowsHide: true },
      );

      found = (JSON.parse(out.trim()) as string[]).filter((p) => fs.existsSync(p));
    } catch (error) {
      this.log.warn(`Cannot read the package folders of ${interpreter}: ${error.message}`);
    }

    this.sites.set(interpreter, found);

    return found;
  }

  /** site-packages of a project's .venv, or '' */
  private venvSitePackages(projectDir: string): string {
    const venv = path.join(projectDir, '.venv');

    if (isWin) return path.join(venv, 'Lib', 'site-packages');

    try {
      const py = fs.readdirSync(path.join(venv, 'lib')).find((d) => /^python\d+\.\d+$/.test(d));

      return py ? path.join(venv, 'lib', py, 'site-packages') : '';
    } catch {
      return '';
    }
  }

  /**
   * Makes the platform Python's packages visible in the project's .venv (after the project's own, which win), by
   * writing PLATFORM_PTH. Only for a .venv made with system packages and the project's Python version; kept up to
   * date when the platform moves. Venvs made before this existed are fixed the next time anything runs.
   */
  linkPlatform(projectDir: string, project?: Project | null) {
    if (!this.hasVenv(projectDir)) return;

    const venv = path.join(projectDir, '.venv');

    try {
      if (!/^\s*include-system-site-packages\s*=\s*true/im.test(fs.readFileSync(path.join(venv, 'pyvenv.cfg'), 'utf8')))
        return;
    } catch {
      return;
    }

    const interp = interpreterFor(project);

    if (interp.id && minorOf(venvVersion(venv)) !== interp.id) return;

    const sites = this.platformSites(interp.path);
    const dir = this.venvSitePackages(projectDir);

    if (!sites.length || !dir || !fs.existsSync(dir)) return;

    const file = path.join(dir, PLATFORM_PTH);
    const want = sites.join('\n') + '\n';

    try {
      if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== want) fs.writeFileSync(file, want);
    } catch (error) {
      this.log.warn(`Cannot write ${file}: ${error.message}`);
    }
  }

  /** Environment for every user process: project venv, pip → private registry, metadata */
  async env(
    user: AuthUser,
    project: Project,
    projectDir: string,
    extra: Record<string, string> = {},
  ): Promise<Record<string, string>> {
    const env: Record<string, string> = {
      ...(await this.registry.pipEnv(user.id)),
      LABX: '1',
      LABX_USER: user.username,
      LABX_PROJECT_ID: project.id,
      LABX_PROJECT_NAME: project.name,
      PYTHONUNBUFFERED: '1',
      MPLBACKEND: 'Agg',
      LABX_PYTHON_VERSION: interpreterFor(project).id,
      ...extra,
    };

    if (this.hasVenv(projectDir)) {
      this.linkPlatform(projectDir, project);
      env.VIRTUAL_ENV = path.join(projectDir, '.venv');
      env.PATH = this.venvBin(projectDir) + path.delimiter + (process.env.PATH || '');
      // Kernels installed into the project venv (ipykernel install --prefix .venv) appear in the notebook kernel list
      env.JUPYTER_PATH = path.join(projectDir, '.venv', 'share', 'jupyter');
    } else {
      // no environment yet: `python` is the project's Python version
      const interp = interpreterFor(project).path;

      if (path.isAbsolute(interp)) env.PATH = path.dirname(interp) + path.delimiter + (process.env.PATH || '');
    }

    return env;
  }

  resources(
    project: Project,
    quota: { cpu: number; memoryMb: number; gpus?: number },
    req?: { cpu?: number; memoryMb?: number; gpus?: number },
  ) {
    const cpu = Math.min(quota.cpu, Number(req?.cpu) || project.resources?.cpu || Math.min(1, quota.cpu));
    const memoryMb = Math.min(
      quota.memoryMb,
      Number(req?.memoryMb) || project.resources?.memoryMb || Math.min(2048, quota.memoryMb),
    );
    // GPUs only when asked for (the request, else the project's default); never more than the grade allows
    const wanted =
      req?.gpus !== undefined && req?.gpus !== null && String(req.gpus) !== ''
        ? Number(req.gpus)
        : Number(project.resources?.gpus) || 0;
    const gpus = Math.max(0, Math.min(quota.gpus ?? 0, Math.round(wanted) || 0));

    return { cpu: Math.max(0.25, cpu), memoryMb: Math.max(256, Math.round(memoryMb)), gpus };
  }
}
