import { BadRequestException, Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { AuthUser, CurrentUser } from '../common/auth';
import { config } from '../config';
import { ComputeService } from '../compute/compute.service';
import { JobsService } from '../jobs/jobs.service';
import { ProjectsService } from '../projects/projects.service';
import { RunsService } from './runs.service';

const isWin = process.platform === 'win32';
const PKG_RE = /^[A-Za-z0-9][A-Za-z0-9._\-\[\],<>=!~ ]*$/;

@Controller('projects/:id')
export class ExecutionController {
  constructor(
    private runs: RunsService,
    private projects: ProjectsService,
    private compute: ComputeService,
    private jobs: JobsService,
  ) {}

  /* ------------------------------------------------ interactive script runs */

  @Get('runs')
  listRuns(@CurrentUser() cu: AuthUser, @Param('id') id: string) {
    return this.runs.list(cu, id);
  }

  @Post('runs')
  startRun(@CurrentUser() cu: AuthUser, @Param('id') id: string, @Body() body: any) {
    return this.runs.start(cu, id, body);
  }

  @Get('runs/:runId')
  getRun(@CurrentUser() cu: AuthUser, @Param('runId') runId: string) {
    return this.runs.snapshot(cu, runId);
  }

  @Post('runs/:runId/stdin')
  stdin(@CurrentUser() cu: AuthUser, @Param('runId') runId: string, @Body() body: any) {
    return this.runs.input(cu, runId, String(body.data ?? ''));
  }

  @Delete('runs/:runId')
  stopRun(@CurrentUser() cu: AuthUser, @Param('runId') runId: string) {
    return this.runs.stop(cu, runId);
  }

  /* --------------------------------------------- python environment / deps */

  @Get('environment')
  async environment(@CurrentUser() cu: AuthUser, @Param('id') id: string) {
    await this.projects.require(cu, id, 'viewer');
    const dir = this.projects.dir(id);
    const files = ['requirements.txt', 'pyproject.toml', 'setup.cfg', 'setup.py', 'environment.yml'].filter((f) => fs.existsSync(path.join(dir, f)));
    const hasVenv = this.compute.hasVenv(dir);
    const python = this.compute.pythonFor(dir);
    const run = (args: string[]) => new Promise<string>((resolve) => {
      execFile(python, args, { cwd: dir, timeout: 20_000, maxBuffer: 8 * 1024 * 1024 }, (err, out) => resolve(err ? '' : out));
    });
    const [version, list] = await Promise.all([run(['--version']), run(['-m', 'pip', 'list', '--format=json', '--disable-pip-version-check'])]);
    let packages: { name: string; version: string }[] = [];
    try { packages = JSON.parse(list); } catch {}
    let requirements = '';
    if (files.includes('requirements.txt')) requirements = fs.readFileSync(path.join(dir, 'requirements.txt'), 'utf8');
    return { files, hasVenv, python: version.trim(), packages, requirements, scope: hasVenv ? 'project' : 'system' };
  }

  /** Create / synchronise the project's virtual environment from its dependency files (runs as a job) */
  @Post('environment/sync')
  async sync(@CurrentUser() cu: AuthUser, @Param('id') id: string, @Body() body: any) {
    await this.projects.requireExecute(cu, id);
    const dir = this.projects.dir(id);
    const pip = isWin ? '.venv\\Scripts\\python -m pip' : '.venv/bin/python -m pip';
    const py = isWin ? '.venv\\Scripts\\python' : '.venv/bin/python';
    const steps: string[] = [];
    if (body?.recreate && this.compute.hasVenv(dir)) steps.push(isWin ? 'rmdir /s /q .venv' : 'rm -rf .venv');
    if (body?.recreate || !this.compute.hasVenv(dir)) steps.push(`${config.compute.python} -m venv --system-site-packages .venv`);
    if (fs.existsSync(path.join(dir, 'requirements.txt'))) steps.push(`${pip} install -r requirements.txt`);
    if (fs.existsSync(path.join(dir, 'pyproject.toml')) || fs.existsSync(path.join(dir, 'setup.cfg')) || fs.existsSync(path.join(dir, 'setup.py'))) {
      if (body?.installProject !== false && (fs.existsSync(path.join(dir, 'setup.py')) || /\[project\]|\[build-system\]/.test(this.read(dir, 'pyproject.toml')) || fs.existsSync(path.join(dir, 'setup.cfg')))) {
        steps.push(`${pip} install -e .`);
      }
    }
    // Register the venv as a Jupyter kernel visible in this project's workspaces (best effort)
    const kernel = `${py} -m ipykernel install --prefix .venv --name pylab-project --display-name "Python (project .venv)"`;
    steps.push(isWin ? `(${kernel}) || echo ipykernel not available` : `(${kernel}) || echo "ipykernel not available in the registry - project kernel not registered"`);
    return this.jobs.submit(cu, { projectId: id, name: 'Environment sync', kind: 'shell', command: steps.join(' && '), timeLimitMin: 60 }, { forceLocal: true });
  }

  /** pip install packages into the project environment (and optionally record them in requirements.txt) */
  @Post('environment/install')
  async install(@CurrentUser() cu: AuthUser, @Param('id') id: string, @Body() body: any) {
    await this.projects.requireExecute(cu, id);
    const pkgs = String(body.packages || '').split(/[\s,]+/).filter(Boolean);
    if (!pkgs.length || pkgs.some((p) => !PKG_RE.test(p))) throw new BadRequestException('Invalid package specification');
    const dir = this.projects.dir(id);
    const steps: string[] = [];
    if (!this.compute.hasVenv(dir)) steps.push(`${config.compute.python} -m venv --system-site-packages .venv`);
    const quoted = pkgs.map((p) => (isWin ? `"${p}"` : `'${p}'`)).join(' ');
    const venvPy = isWin ? '.venv\\Scripts\\python' : '.venv/bin/python';
    steps.push(body.uninstall ? `${venvPy} -m pip uninstall -y ${quoted}` : `${venvPy} -m pip install ${quoted}`);
    if (body.save && !body.uninstall) {
      const reqFile = path.join(dir, 'requirements.txt');
      const cur = fs.existsSync(reqFile) ? fs.readFileSync(reqFile, 'utf8') : '';
      const have = new Set(cur.split(/\r?\n/).map((l) => l.trim().split(/[<>=!~\[ ]/)[0].toLowerCase()).filter(Boolean));
      const add = pkgs.filter((p) => !have.has(p.split(/[<>=!~\[ ]/)[0].toLowerCase()));
      if (add.length) fs.writeFileSync(reqFile, (cur && !cur.endsWith('\n') ? cur + '\n' : cur) + add.join('\n') + '\n');
    }
    return this.jobs.submit(cu, { projectId: id, name: `${body.uninstall ? 'pip uninstall' : 'pip install'} ${pkgs.join(' ')}`.slice(0, 128), kind: 'shell', command: steps.join(' && '), timeLimitMin: 30 }, { forceLocal: true });
  }

  private read(dir: string, f: string) {
    try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; }
  }
}
