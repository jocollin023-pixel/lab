import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ChildProcess, spawn } from 'child_process';
import * as path from 'path';
import { config } from '../config';
import { sandboxArgv, userEnv } from './sandbox';

/** The jedi worker script (see assets/complete_server.py) */
export const COMPLETE_SCRIPT = path.resolve(__dirname, '..', '..', 'assets', 'complete_server.py');

export interface CompletionItem {
  name: string;
  type: string;
}
export interface Signature {
  name: string;
  params: string[];
  index: number | null;
  doc: string;
  more: number;
}
type CodeRequest = { source: string; line: number; column: number; path?: string };

interface Worker {
  key: string;
  child: ChildProcess;
  buf: string;
  pending: Map<number, (reply: any) => void>;
  lastUsed: number;
}

const IDLE_MS = 10 * 60_000;
const MAX_WORKERS = 40;
// the first request of a worker loads the libraries it completes (numpy takes seconds); later ones are fast
const TIMEOUT_MS = 20_000;
const MAX_SOURCE = 1024 * 1024;

/**
 * Code completion for the editor: one long-lived jedi process per project, so modules it has analysed stay
 * loaded. It runs in the platform Python (which has jedi), inside the sandbox like user code, and resolves
 * imports against the project's interpreter (`target`: its .venv, else its Python version). A worker is
 * replaced when the target changes (an environment was created) and stopped after 10 idle minutes.
 */
@Injectable()
export class CompletionService implements OnModuleDestroy {
  private log = new Logger('Completion');
  private workers = new Map<string, Worker>();
  private seq = 0;
  private reaper = setInterval(() => this.reap(), 60_000);

  constructor() {
    this.reaper.unref?.();
  }

  onModuleDestroy() {
    clearInterval(this.reaper);

    for (const id of [...this.workers.keys()]) this.stop(id);
  }

  /** Names that can follow the cursor */
  async complete(projectId: string, projectDir: string, target: string, req: CodeRequest): Promise<CompletionItem[]> {
    const r = await this.ask(projectId, projectDir, target, 'complete', req);

    return Array.isArray(r?.items) ? r.items : [];
  }

  /** The signature of the call the cursor is in, or null */
  async signature(projectId: string, projectDir: string, target: string, req: CodeRequest): Promise<Signature | null> {
    const r = await this.ask(projectId, projectDir, target, 'signatures', req);

    return r?.signature ?? null;
  }

  /** One request to the project's worker; null when it does not answer in time or has died */
  private ask(projectId: string, projectDir: string, target: string, op: string, req: CodeRequest): Promise<any> {
    if (req.source.length > MAX_SOURCE) return Promise.resolve(null);

    const w = this.worker(projectId, projectDir, target);

    w.lastUsed = Date.now();

    const id = ++this.seq;

    return new Promise<any>((resolve) => {
      const timer = setTimeout(() => {
        w.pending.delete(id);
        resolve(null);
      }, TIMEOUT_MS);

      w.pending.set(id, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
      w.child.stdin!.write(
        JSON.stringify({ id, op, source: req.source, line: req.line, column: req.column, path: req.path }) + '\n',
      );
    });
  }

  private worker(projectId: string, projectDir: string, target: string): Worker {
    const key = `${projectDir}|${target}`;
    const have = this.workers.get(projectId);

    if (have && have.key === key && have.child.exitCode === null && !have.child.killed) return have;

    if (have) this.stop(projectId);

    if (this.workers.size >= MAX_WORKERS) {
      const oldest = [...this.workers.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];

      if (oldest) this.stop(oldest[0]);
    }

    const argv = sandboxArgv([config.compute.python, '-I', COMPLETE_SCRIPT, projectDir, target], {
      projectDir,
      ro: [COMPLETE_SCRIPT],
    });
    const child = spawn(argv[0], argv.slice(1), {
      cwd: projectDir,
      env: userEnv({ PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' }),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const w: Worker = { key, child, buf: '', pending: new Map(), lastUsed: Date.now() };

    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => {
      w.buf += chunk;

      let nl: number;

      while ((nl = w.buf.indexOf('\n')) >= 0) {
        const line = w.buf.slice(0, nl);

        w.buf = w.buf.slice(nl + 1);

        try {
          const msg = JSON.parse(line);
          const done = w.pending.get(msg.id);

          if (done) {
            w.pending.delete(msg.id);
            done(msg);
          }
        } catch {
          /* not a reply */
        }
      }
    });

    let err = '';

    child.stderr!.on('data', (d) => {
      err = (err + d).slice(-2000);
    });
    child.stdin!.on('error', () => undefined);

    const finish = () => {
      for (const done of w.pending.values()) done(null);

      w.pending.clear();

      if (this.workers.get(projectId) === w) this.workers.delete(projectId);
    };

    child.on('error', (e) => {
      this.log.warn(`completion worker failed to start: ${e.message}`);
      finish();
    });
    child.on('exit', (code) => {
      if (code) this.log.warn(`completion worker exited (${code}): ${err.trim().split('\n').pop() || ''}`);

      finish();
    });
    this.workers.set(projectId, w);

    return w;
  }

  private stop(projectId: string) {
    const w = this.workers.get(projectId);

    if (!w) return;

    this.workers.delete(projectId);

    try {
      w.child.stdin!.end();
    } catch {}

    try {
      w.child.kill();
    } catch {}
  }

  private reap() {
    const now = Date.now();

    for (const [id, w] of this.workers) if (now - w.lastUsed > IDLE_MS) this.stop(id);
  }
}
