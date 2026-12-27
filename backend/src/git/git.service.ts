import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { Repository } from 'typeorm';
import { config } from '../config';
import { Project } from '../entities';
import { sandboxArgv, userEnv } from '../compute/sandbox';
import { nbstripGitEnv } from './nbstrip';

export interface GitResult {
  stdout: string;
  stderr: string;
  code: number;
}

const BRANCH_RE = /^(?!-)(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9._\/-]{1,100}$/;

export function assertBranch(name: string) {
  if (!BRANCH_RE.test(name || '') || name.endsWith('.lock') || name.endsWith('/')) {
    throw new BadRequestException('Invalid branch name');
  }
}

export function assertRef(ref: string) {
  if (!/^[A-Za-z0-9._\/~^-]{1,128}$/.test(ref || '') || ref.startsWith('-'))
    throw new BadRequestException('Invalid revision');
}

/**
 * Thin wrapper around the git CLI. Git stays the version-control engine: the platform only stores
 * metadata (pull requests, permissions) in PostgreSQL.
 */
@Injectable()
export class GitService {
  constructor(@Optional() @InjectRepository(Project) private projects?: Repository<Project>) {}

  /** Whether git strips notebook outputs in this directory: the project's setting, on for anything else */
  async stripsOutputs(cwd: string): Promise<boolean> {
    const id = path.relative(config.projectsDir, path.resolve(cwd));

    if (!this.projects || !/^[0-9a-f-]{36}$/i.test(id)) return true;

    const project = await this.projects.findOne({ where: { id }, select: ['id', 'stripNotebookOutputs'] });

    return project?.stripNotebookOutputs !== false;
  }

  /**
   * Run git in a project directory. Git runs in the user-code sandbox: a project's .git/config and hooks are
   * writable by its users (terminal, notebooks), so whatever they make git execute stays inside the project.
   * `read` lists other directories git may read (the source project of a pull request).
   */
  async run(
    cwd: string,
    args: string[],
    opts: {
      author?: { name: string; email: string };
      input?: string;
      allowFail?: boolean;
      read?: string[];
      write?: string[];
    } = {},
  ) {
    const strip = await this.stripsOutputs(cwd);
    const pre: string[] = [
      '-c',
      'core.quotepath=off',
      '-c',
      'safe.directory=*',
      '-c',
      'init.defaultBranch=main',
      '-c',
      'protocol.ext.allow=never',
    ];

    if (opts.author) pre.push('-c', `user.name=${opts.author.name}`, '-c', `user.email=${opts.author.email}`);
    else pre.push('-c', 'user.name=LabX', '-c', 'user.email=labx@localhost');

    return new Promise<GitResult>((resolve, reject) => {
      const argv = sandboxArgv(['git', ...pre, ...args], { projectDir: cwd, ro: opts.read, rw: opts.write });
      const child = execFile(
        argv[0],
        argv.slice(1),
        {
          cwd,
          maxBuffer: 64 * 1024 * 1024,
          env: userEnv({ ...nbstripGitEnv(strip), GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }),
          timeout: 120_000,
        },
        (err: any, stdout, stderr) => {
          const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;

          if (code !== 0 && !opts.allowFail) {
            return reject(new BadRequestException((stderr || stdout || String(err?.message)).trim().slice(0, 2000)));
          }

          resolve({ stdout, stderr, code });
        },
      );

      if (opts.input !== undefined) {
        child.stdin?.write(opts.input);
        child.stdin?.end();
      }
    });
  }

  async isRepo(cwd: string) {
    const r = await this.run(cwd, ['rev-parse', '--is-inside-work-tree'], { allowFail: true });

    return r.code === 0 && r.stdout.trim() === 'true';
  }

  async init(cwd: string, branch = 'main') {
    await this.run(cwd, ['init', '-q', '-b', branch]);
  }

  async currentBranch(cwd: string) {
    const r = await this.run(cwd, ['symbolic-ref', '--short', 'HEAD'], { allowFail: true });

    return r.stdout.trim() || 'HEAD';
  }

  async hasCommits(cwd: string) {
    return (await this.run(cwd, ['rev-parse', '--verify', 'HEAD'], { allowFail: true })).code === 0;
  }

  async status(cwd: string) {
    const r = await this.run(cwd, ['status', '--porcelain=v1', '-uall', '-z']);
    const parts = r.stdout.split('\0').filter(Boolean);
    const files: { path: string; index: string; worktree: string; from?: string }[] = [];

    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      const entry = { index: p[0], worktree: p[1], path: p.slice(3) } as any;

      if (p[0] === 'R' || p[0] === 'C') entry.from = parts[++i];

      files.push(entry);
    }

    // A notebook whose only change is its outputs: git marks it modified as soon as its size changes, before the
    // output-stripping filter is consulted (git/nbstrip.ts). If the filtered content equals the index, re-adding it
    // stages nothing and only refreshes git's cached file info, so it no longer shows as modified.
    const strip = await this.stripsOutputs(cwd);

    for (const f of strip ? [...files] : []) {
      if (f.worktree !== 'M' || !f.path.toLowerCase().endsWith('.ipynb')) continue;

      const same = await this.run(cwd, ['diff', '--quiet', '--', f.path], { allowFail: true });

      if (same.code !== 0) continue;

      await this.run(cwd, ['add', '--', f.path], { allowFail: true });

      if (f.index === ' ') files.splice(files.indexOf(f), 1);
      else f.worktree = ' ';
    }

    const ab = await this.run(cwd, ['rev-list', '--left-right', '--count', '@{upstream}...HEAD'], { allowFail: true });
    const [behind, ahead] = ab.code === 0 ? ab.stdout.trim().split(/\s+/).map(Number) : [0, 0];

    return { branch: await this.currentBranch(cwd), files, ahead, behind };
  }

  async commitAll(cwd: string, message: string, author: { name: string; email: string }, paths?: string[]) {
    if (!message.trim()) throw new BadRequestException('Commit message is required');

    if (paths?.length) await this.run(cwd, ['add', '-A', '--', ...paths]);
    else await this.run(cwd, ['add', '-A']);

    const staged = await this.run(cwd, ['diff', '--cached', '--quiet'], { allowFail: true });

    if (staged.code === 0) throw new BadRequestException('Nothing to commit');

    await this.run(cwd, ['commit', '-q', '-m', message], { author });

    return this.log(cwd, { limit: 1 }).then((l) => l[0]);
  }

  async log(cwd: string, o: { limit?: number; path?: string; ref?: string; skip?: number } = {}) {
    if (!(await this.hasCommits(cwd))) return [];

    const args = [
      'log',
      `--max-count=${o.limit ?? 50}`,
      `--skip=${o.skip ?? 0}`,
      '--date=iso-strict',
      '--pretty=format:%H%x1f%h%x1f%an%x1f%ae%x1f%ad%x1f%P%x1f%s%x1e',
    ];

    if (o.ref) {
      assertRef(o.ref);
      args.push(o.ref);
    }

    if (o.path) args.push('--follow', '--', o.path);

    const r = await this.run(cwd, args, { allowFail: true });

    return r.stdout
      .split('\x1e')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((line) => {
        const [hash, short, author, email, date, parents, subject] = line.split('\x1f');

        return { hash, short, author, email, date, parents: parents ? parents.split(' ') : [], subject };
      });
  }

  async show(cwd: string, hash: string) {
    assertRef(hash);

    const meta = await this.run(cwd, [
      'show',
      '-s',
      '--date=iso-strict',
      '--pretty=format:%H%x1f%an%x1f%ae%x1f%ad%x1f%B',
      hash,
    ]);
    const [h, author, email, date, body] = meta.stdout.split('\x1f');
    const parent = await this.run(cwd, ['rev-parse', '--verify', '--quiet', `${hash}^`], { allowFail: true });
    const diff =
      parent.code === 0
        ? await this.run(cwd, ['diff', '--no-color', `${hash}^`, hash])
        : await this.run(cwd, ['show', '--no-color', '--pretty=format:', hash]);

    return { hash: h, author, email, date, message: body?.trim(), diff: diff.stdout };
  }

  async diffWorking(cwd: string, path?: string) {
    const args = ['diff', '--no-color', 'HEAD'];

    if (!(await this.hasCommits(cwd))) return '';

    if (path) args.push('--', path);

    const r = await this.run(cwd, args, { allowFail: true });
    // also show untracked files as additions
    const un = await this.run(cwd, ['ls-files', '--others', '--exclude-standard'], { allowFail: true });
    let extra = '';

    for (const f of un.stdout.split('\n').filter(Boolean)) {
      if (path && f !== path) continue;

      const d = await this.run(cwd, ['diff', '--no-color', '--no-index', '--', '/dev/null', f], { allowFail: true });

      extra += d.stdout;
    }

    return r.stdout + extra;
  }

  async diffRefs(cwd: string, base: string, head: string) {
    assertRef(base);
    assertRef(head);

    const r = await this.run(cwd, ['diff', '--no-color', `${base}...${head}`]);

    return r.stdout;
  }

  async fileAt(cwd: string, ref: string, path: string) {
    assertRef(ref);

    const r = await this.run(cwd, ['show', `${ref}:${path.replace(/\\/g, '/')}`]);

    return r.stdout;
  }

  async restore(cwd: string, ref: string, path: string) {
    assertRef(ref);
    await this.run(cwd, ['checkout', ref, '--', path]);
  }

  async discard(cwd: string, path: string) {
    const tracked = await this.run(cwd, ['ls-files', '--error-unmatch', '--', path], { allowFail: true });

    if (tracked.code === 0) await this.run(cwd, ['checkout', 'HEAD', '--', path]);
    else await this.run(cwd, ['clean', '-f', '--', path]);
  }

  async branches(cwd: string) {
    const r = await this.run(
      cwd,
      [
        'for-each-ref',
        '--format=%(refname:short)%1f%(objectname:short)%1f%(committerdate:iso-strict)%1f%(subject)',
        'refs/heads',
      ],
      { allowFail: true },
    );
    const current = await this.currentBranch(cwd);

    return r.stdout
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [name, hash, date, subject] = l.split('\x1f');

        return { name, hash, date, subject, current: name === current };
      });
  }

  async createBranch(cwd: string, name: string, from?: string) {
    assertBranch(name);

    if (from) assertRef(from);

    await this.run(cwd, from ? ['branch', name, from] : ['branch', name]);
  }

  async checkout(cwd: string, name: string) {
    assertBranch(name);
    await this.run(cwd, ['checkout', '-q', name]);
  }

  async deleteBranch(cwd: string, name: string) {
    assertBranch(name);
    await this.run(cwd, ['branch', '-D', name]);
  }

  async merge(cwd: string, source: string, author: { name: string; email: string }, message?: string) {
    assertRef(source);

    const r = await this.run(cwd, ['merge', '--no-ff', '-m', message || `Merge ${source}`, source], {
      author,
      allowFail: true,
    });

    if (r.code !== 0) {
      await this.run(cwd, ['merge', '--abort'], { allowFail: true });

      throw new BadRequestException('Merge failed (conflicts?): ' + (r.stdout + r.stderr).trim().slice(0, 1500));
    }

    return r.stdout;
  }

  async remotes(cwd: string) {
    const r = await this.run(cwd, ['remote', '-v'], { allowFail: true });
    const map = new Map<string, string>();

    for (const l of r.stdout.split('\n').filter(Boolean)) {
      const [name, url] = l.split(/\s+/);

      map.set(name, url.replace(/\/\/[^@/]+@/, '//***@'));
    }

    return [...map.entries()].map(([name, url]) => ({ name, url }));
  }

  async setRemote(cwd: string, name: string, url: string) {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(name)) throw new BadRequestException('Invalid remote name');

    if (!/^(https?:\/\/|ssh:\/\/|git@|\/|file:\/\/)/.test(url)) throw new BadRequestException('Invalid remote URL');

    const exists = (await this.run(cwd, ['remote'], { allowFail: true })).stdout.split('\n').includes(name);

    await this.run(cwd, exists ? ['remote', 'set-url', name, url] : ['remote', 'add', name, url]);
  }

  async removeRemote(cwd: string, name: string) {
    await this.run(cwd, ['remote', 'remove', name]);
  }

  /** The URL of a remote, or null */
  async remoteUrl(cwd: string, remote: string): Promise<string | null> {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(remote) || remote.startsWith('-'))
      throw new BadRequestException('Invalid remote');

    const r = await this.run(cwd, ['remote', 'get-url', remote], { allowFail: true });

    return r.code === 0 ? r.stdout.trim() : null;
  }

  async push(cwd: string, remote: string, branch: string, write: string[] = []) {
    assertBranch(branch);

    return (await this.run(cwd, ['push', '-u', remote, branch], { write })).stderr;
  }

  async pull(
    cwd: string,
    remote: string,
    branch: string,
    author: { name: string; email: string },
    read: string[] = [],
  ) {
    assertBranch(branch);

    const r = await this.run(cwd, ['pull', '--no-rebase', remote, branch], { author, read });

    return r.stdout + r.stderr;
  }

  async fetchFrom(cwd: string, sourcePath: string, branch: string, localRef: string) {
    assertBranch(branch);
    await this.run(cwd, ['fetch', '-q', sourcePath, `+refs/heads/${branch}:${localRef}`], { read: [sourcePath] });
  }

  /** Clone into a new project directory. `localSource`: the source is another project's directory (a fork). */
  async clone(source: string, dest: string, localSource = false) {
    // clone into the (new, empty) project directory itself, so the sandbox only exposes that directory
    fs.mkdirSync(dest, { recursive: true });

    const args = localSource
      ? ['clone', '-q', '--no-hardlinks', '--', source, '.']
      : ['clone', '-q', '--', source, '.'];

    await this.run(dest, args, { read: localSource ? [source] : [] });
  }
}
