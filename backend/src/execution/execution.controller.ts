import { BadRequestException, Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { AuthUser, CurrentUser } from '../common/auth';
import { CompletionService } from '../compute/completion.service';
import { ComputeService, PLATFORM_PTH } from '../compute/compute.service';
import { interpreterFor, interpreters, minorOf, venvVersion } from '../compute/pythons';
import { Project } from '../entities';
import { JobsService } from '../jobs/jobs.service';
import { ProjectsService } from '../projects/projects.service';
import { RunsService } from './runs.service';

const isWin = process.platform === 'win32';
/** A path as one shell word (cmd on Windows, sh elsewhere) */
const shWord = (s: string) => (isWin ? `"${s}"` : `'${s.replace(/'/g, `'\\''`)}'`);

/** Writes installed packages into requirements.txt with their versions (see the script) */
const PIN_SCRIPT = fs.readFileSync(path.resolve(__dirname, '..', '..', 'assets', 'pin_requirements.py'), 'utf8');

const PKG_RE = /^[A-Za-z0-9][A-Za-z0-9._\-\[\],<>=!~ ]*$/;

@Controller('projects/:id')
export class ExecutionController {
  constructor(
    private runs: RunsService,
    private projects: ProjectsService,
    private compute: ComputeService,
    private jobs: JobsService,
    private completion: CompletionService,
  ) {}

  /* ------------------------------------------------------ code completion */

  /**
   * Names that can follow the cursor in a Python file ("numpy.arr" → array, array_equal…), from jedi resolved
   * against the project's environment. `source` is the editor's current text (it may not be saved yet); line
   * counts from 1, column from 0. Static analysis only: the code is not run.
   */
  @Post('complete')
  async complete(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    const q = await this.codeRequest(currentUser, id, body);

    return { items: await this.completion.complete(id, q.dir, q.target, q.req) };
  }

  /** The signature of the call the cursor is in (same body as complete): parameters, the one being typed, a summary */
  @Post('signature')
  async signature(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    const q = await this.codeRequest(currentUser, id, body);

    return { signature: await this.completion.signature(id, q.dir, q.target, q.req) };
  }

  private async codeRequest(currentUser: AuthUser, id: string, body: any) {
    const access = await this.projects.require(currentUser, id, 'editor');
    const source = typeof body?.source === 'string' ? body.source : '';
    const line = Math.floor(Number(body?.line));
    const column = Math.floor(Number(body?.column));

    if (!(line >= 1) || !(column >= 0)) throw new BadRequestException('line and column are required');

    const dir = this.projects.dir(id);
    // the file's place in the project, so jedi finds its sibling modules (never a path outside the project)
    let file: string | undefined;

    if (typeof body?.path === 'string' && body.path) {
      const abs = path.resolve(dir, body.path.replace(/^\/+/, ''));

      if (abs === dir || abs.startsWith(dir + path.sep)) file = abs;
    }

    this.compute.linkPlatform(dir, access.project);

    return { dir, target: this.compute.pythonFor(dir, access.project), req: { source, line, column, path: file } };
  }

  /* ------------------------------------------------ interactive script runs */

  @Get('runs')
  listRuns(@CurrentUser() currentUser: AuthUser, @Param('id') id: string) {
    return this.runs.list(currentUser, id);
  }

  @Post('runs')
  startRun(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    return this.runs.start(currentUser, id, body);
  }

  @Get('runs/:runId')
  getRun(@CurrentUser() currentUser: AuthUser, @Param('runId') runId: string) {
    return this.runs.snapshot(currentUser, runId);
  }

  @Post('runs/:runId/stdin')
  stdin(@CurrentUser() currentUser: AuthUser, @Param('runId') runId: string, @Body() body: any) {
    return this.runs.input(currentUser, runId, String(body.data ?? ''));
  }

  @Delete('runs/:runId')
  stopRun(@CurrentUser() currentUser: AuthUser, @Param('runId') runId: string) {
    return this.runs.stop(currentUser, runId);
  }

  /* --------------------------------------------- python environment / deps */

  @Get('environment')
  async environment(@CurrentUser() currentUser: AuthUser, @Param('id') id: string) {
    const access = await this.projects.require(currentUser, id, 'viewer');
    const dir = this.projects.dir(id);
    const files = ['requirements.txt', 'pyproject.toml', 'setup.cfg', 'setup.py', 'environment.yml'].filter((f) =>
      fs.existsSync(path.join(dir, f)),
    );
    const hasVenv = this.compute.hasVenv(dir);

    this.compute.linkPlatform(dir, access.project);

    const python = this.compute.pythonFor(dir, access.project);
    const run = (args: string[]) =>
      new Promise<string>((resolve) => {
        execFile(python, args, { cwd: dir, timeout: 20_000, maxBuffer: 8 * 1024 * 1024 }, (err, out) =>
          resolve(err ? '' : out),
        );
      });
    // --local: only what is installed in the project's .venv (the rest comes from the platform Python and cannot be
    // uninstalled from the project)
    const pipList = (local: boolean) =>
      run(['-m', 'pip', 'list', '--format=json', '--disable-pip-version-check', ...(local ? ['--local'] : [])]);
    const [version, list, localList] = await Promise.all([
      run(['--version']),
      pipList(false),
      hasVenv ? pipList(true) : Promise.resolve('[]'),
    ]);
    let packages: { name: string; version: string; scope?: 'project' | 'platform' }[] = [];

    try {
      packages = JSON.parse(list);
    } catch {}

    let local = new Set<string>();

    try {
      local = new Set((JSON.parse(localList) as { name: string }[]).map((p) => p.name.toLowerCase()));
    } catch {}

    packages = packages.map((p) => ({ ...p, scope: local.has(p.name.toLowerCase()) ? 'project' : 'platform' }));

    let requirements = '';

    if (files.includes('requirements.txt')) requirements = fs.readFileSync(path.join(dir, 'requirements.txt'), 'utf8');

    const v = this.versionState(dir, access.project);

    return {
      files,
      hasVenv,
      python: version.trim(),
      packages,
      requirements,
      scope: hasVenv ? 'project' : 'system',
      // Python versions: the project's choice, the version its .venv was made with, and what the server offers
      pythonVersion: v.selected,
      requestedVersion: access.project.pythonVersion || null,
      venvVersion: v.venv,
      versionMismatch: v.mismatch,
      versions: interpreters()
        .filter((p) => p.available)
        .map((p) => ({ id: p.id, version: p.version, default: p.default })),
    };
  }

  /** Create / synchronise the project's virtual environment from its dependency files (runs as a job) */
  @Post('environment/sync')
  async sync(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    const access = await this.projects.requireExecute(currentUser, id);
    const dir = this.projects.dir(id);
    const interp = interpreterFor(access.project);
    // a .venv made with another Python version than the project's is rebuilt
    const recreate = !!body?.recreate || this.versionState(dir, access.project).mismatch;
    const pip = isWin ? '.venv\\Scripts\\python -m pip' : '.venv/bin/python -m pip';
    const py = isWin ? '.venv\\Scripts\\python' : '.venv/bin/python';
    const kernel = `${py} -m ipykernel install --prefix .venv --name labx-project --display-name "Python (project .venv)"`;
    const steps: string[] = [];

    if (recreate && this.compute.hasVenv(dir)) steps.push(isWin ? 'rmdir /s /q .venv' : 'rm -rf .venv');

    const link = this.venvCreate(interp.path);

    if (recreate || !this.compute.hasVenv(dir)) steps.push(...link.steps);

    if (fs.existsSync(path.join(dir, 'requirements.txt'))) steps.push(`${pip} install -r requirements.txt`);

    if (
      fs.existsSync(path.join(dir, 'pyproject.toml')) ||
      fs.existsSync(path.join(dir, 'setup.cfg')) ||
      fs.existsSync(path.join(dir, 'setup.py'))
    ) {
      if (
        body?.installProject !== false &&
        (fs.existsSync(path.join(dir, 'setup.py')) ||
          /\[project\]|\[build-system\]/.test(this.read(dir, 'pyproject.toml')) ||
          fs.existsSync(path.join(dir, 'setup.cfg')))
      ) {
        steps.push(`${pip} install -e .`);
      }
    }

    // Register the venv as a Jupyter kernel visible in this project's workspaces (best effort). Another Python
    // version than the kernel server's needs its own ipykernel, from the registry.
    steps.push(`(${py} -c "import ipykernel" || ${pip} install ipykernel || echo ipykernel not available)`);
    // grouped, so the fallback only covers this step: a failure earlier in the chain still fails the job
    steps.push(
      isWin
        ? `((${kernel}) || echo ipykernel not available)`
        : `((${kernel}) || echo "ipykernel not available in the registry - project kernel not registered")`,
    );

    return this.jobs.submit(
      currentUser,
      {
        projectId: id,
        name: interp.id ? `Environment sync (Python ${interp.id})` : 'Environment sync',
        kind: 'shell',
        command: steps.join(' && '),
        timeLimitMin: 60,
      },
      { forceLocal: true, env: link.env },
    );
  }

  /** pip install packages into the project environment (and optionally record them in requirements.txt) */
  @Post('environment/install')
  async install(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    const access = await this.projects.requireExecute(currentUser, id);
    const pkgs = String(body.packages || '')
      .split(/[\s,]+/)
      .filter(Boolean);
    const steps: string[] = [];
    const venvPy = isWin ? '.venv\\Scripts\\python' : '.venv/bin/python';

    if (!pkgs.length || pkgs.some((pkg) => !PKG_RE.test(pkg)))
      throw new BadRequestException('Invalid package specification');

    // without pip the environment could not install (or uninstall) anything any more
    if (body.uninstall && pkgs.some((pkg) => pkg.toLowerCase() === 'pip'))
      throw new BadRequestException('pip cannot be uninstalled: the environment needs it');

    const dir = this.projects.dir(id);
    const link = this.venvCreate(interpreterFor(access.project).path);

    if (!this.compute.hasVenv(dir)) steps.push(...link.steps);

    const quoted = pkgs.map((pkg) => (isWin ? `"${pkg}"` : `'${pkg}'`)).join(' ');

    steps.push(body.uninstall ? `${venvPy} -m pip uninstall -y ${quoted}` : `${venvPy} -m pip install ${quoted}`);

    // "Update requirements.txt": after a successful install each package is written with the version pip installed
    // (numpy==2.5.5; a version the user typed, scipy>=1.13, is kept); after an uninstall its lines are removed
    const save = !!body.save;

    if (save)
      steps.push(
        `${venvPy} -c "import os;exec(os.environ['LABX_PIN_REQUIREMENTS'])" ${body.uninstall ? '--remove ' : ''}requirements.txt ${quoted}`,
      );

    return this.jobs.submit(
      currentUser,
      {
        projectId: id,
        name: `${body.uninstall ? 'pip uninstall' : 'pip install'} ${pkgs.join(' ')}`.slice(0, 128),
        kind: 'shell',
        command: steps.join(' && '),
        timeLimitMin: 30,
      },
      { forceLocal: true, env: { ...link.env, ...(save ? { LABX_PIN_REQUIREMENTS: PIN_SCRIPT } : {}) } },
    );
  }

  /**
   * Job steps that create the project's .venv and, right away, make the platform's packages visible in it (a .pth
   * listing the platform Python's package folders, passed in LABX_PLATFORM_SITES; see ComputeService.linkPlatform),
   * so pip does not install again what the platform already has.
   */
  private venvCreate(interpreter: string): { steps: string[]; env: Record<string, string> } {
    const venvPy = isWin ? '.venv\\Scripts\\python' : '.venv/bin/python';
    const steps = [`${shWord(interpreter)} -m venv --system-site-packages .venv`];
    const sites = this.compute.platformSites(interpreter);

    if (!sites.length) return { steps, env: {} };

    steps.push(
      `${venvPy} -c "import os,site;d=[p for p in site.getsitepackages() if p.endswith('-packages')][0];open(os.path.join(d,'${PLATFORM_PTH}'),'w').write(os.environ['LABX_PLATFORM_SITES'])"`,
    );

    return { steps, env: { LABX_PLATFORM_SITES: sites.join('\n') + '\n' } };
  }

  /** The project's Python version, its .venv's version, and whether they differ */
  private versionState(dir: string, project: Project) {
    const selected = interpreterFor(project).id;
    const venv = this.compute.hasVenv(dir) ? venvVersion(path.join(dir, '.venv')) : '';

    return { selected, venv, mismatch: !!(venv && selected && minorOf(venv) !== selected) };
  }

  private read(dir: string, f: string) {
    try {
      return fs.readFileSync(path.join(dir, f), 'utf8');
    } catch {
      return '';
    }
  }
}
