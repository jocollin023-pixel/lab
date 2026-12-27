import { BadRequestException, ForbiddenException } from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { config } from '../config';

export function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('hex');
}

// the 'pylab-secret:' salt predates the rename to LabX; changing it would make stored tokens unreadable
/** Page number and size from query parameters: page ≥ 1, 1 ≤ size ≤ max */
export function pageParams(page: any, size: any, def = 20, max = 100) {
  const take = Math.min(max, Math.max(1, Math.floor(Number(size)) || def));
  const p = Math.max(1, Math.floor(Number(page)) || 1);

  return { page: p, take, skip: (p - 1) * take };
}

const key = () =>
  crypto
    .createHash('sha256')
    .update('pylab-secret:' + config.jwtSecret)
    .digest();

/** Encrypt small secrets (e.g. registry API keys) at rest with AES-256-GCM */
export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);

  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}

export function decryptSecret(blob: string | null | undefined): string | null {
  if (!blob) return null;

  try {
    const [iv, tag, enc] = blob.split('.').map((s) => Buffer.from(s, 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', key(), iv);

    d.setAuthTag(tag);

    return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** Join a user-supplied relative path to a root, refusing anything that escapes it */
export function safeJoin(root: string, rel: string): string {
  const cleaned = (rel || '').replace(/\\/g, '/').replace(/^\/+/, '');

  if (cleaned.split('/').some((seg) => seg === '..')) throw new ForbiddenException('Invalid path');

  const full = path.resolve(root, cleaned);
  const rootResolved = path.resolve(root);

  if (full !== rootResolved && !full.startsWith(rootResolved + path.sep)) {
    throw new ForbiddenException('Invalid path');
  }

  // Symbolic links (made in the terminal or by code) must not lead outside the project:
  // resolve the deepest part of the path that exists and check it is still inside
  let realRoot = rootResolved;

  try {
    realRoot = fs.realpathSync(rootResolved);
  } catch {
    return full;
  }

  let probe = full;

  while (probe !== rootResolved) {
    try {
      fs.lstatSync(probe);
      break;
    } catch {
      probe = path.dirname(probe);
    }
  }

  let real: string;

  try {
    real = fs.realpathSync(probe);
  } catch {
    throw new ForbiddenException('Invalid path');
  } // dangling link

  if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw new ForbiddenException('Invalid path');

  return full;
}

export function assertName(name: string, what = 'name') {
  if (!name || name.length > 255 || /[\\/:*?"<>|\x00-\x1f]/.test(name) || name === '.' || name === '..') {
    throw new BadRequestException(`Invalid ${what}`);
  }
}

/** Folders left out of storage totals: version history, environments and installed packages */
export const STORAGE_SKIP = new Set(['.git', '.venv', 'node_modules']);

/**
 * Total size of the files under a directory, without blocking the event loop.
 * Directories are read a few at a time, so a large project does not exhaust file handles.
 */
export async function dirSizeBytes(dir: string, skip: Set<string> = STORAGE_SKIP): Promise<number> {
  const limit = pLimit(16);

  const walk = async (current: string): Promise<number> => {
    let entries: fs.Dirent[];

    try {
      entries = await limit(() => fs.promises.readdir(current, { withFileTypes: true }));
    } catch {
      return 0;
    }

    const sizes = await Promise.all(
      entries.map(async (entry) => {
        const full = path.join(current, entry.name);

        if (entry.isDirectory()) return skip.has(entry.name) ? 0 : walk(full);

        if (!entry.isFile()) return 0;

        try {
          return (await limit(() => fs.promises.stat(full))).size;
        } catch {
          return 0;
        }
      }),
    );

    return sizes.reduce((sum, size) => sum + size, 0);
  };

  return walk(dir);
}

/**
 * Calls `task` every `ms` milliseconds without overlapping: a tick is skipped while the previous call still runs,
 * so a slow round (many jobs, a slow scheduler) cannot pile up concurrent ones. The timer does not keep the process alive.
 */
export function repeatEvery(ms: number, task: () => Promise<unknown>, onError: (e: Error) => void) {
  let busy = false;

  const timer = setInterval(async () => {
    if (busy) return;

    busy = true;

    try {
      await task();
    } catch (error: any) {
      onError(error);
    } finally {
      busy = false;
    }
  }, ms);

  timer.unref();

  return timer;
}

/** Folders never listed when walking a project: version history, environments, caches */
export const WALK_SKIP = new Set(['.git', '.venv', '__pycache__', 'node_modules', '.ipynb_checkpoints']);

/**
 * Every file under `root` (asynchronously, depth first), as a path relative to root with "/" separators,
 * plus its stats. Stops after `max` files. Unreadable folders are skipped.
 */
export async function* walkFiles(root: string, opts: { skip?: Set<string>; max?: number } = {}) {
  const skip = opts.skip ?? WALK_SKIP;
  const max = opts.max ?? Infinity;
  const pending = [root];
  let count = 0;

  while (pending.length) {
    const dir = pending.pop()!;
    let entries: fs.Dirent[];

    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (skip.has(entry.name)) continue;

      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        pending.push(full);

        continue;
      }

      if (!entry.isFile()) continue;

      const stat = await fs.promises.stat(full).catch(() => null);

      if (!stat) continue;

      yield { path: path.relative(root, full).split(path.sep).join('/'), stat };

      if (++count >= max) return;
    }
  }
}

/** Runs at most `concurrency` of the given tasks at the same time */
export function pLimit(concurrency: number) {
  const queue: (() => void)[] = [];
  let active = 0;

  const next = () => {
    active--;
    queue.shift()?.();
  };

  return <T>(task: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const run = () => {
        active++;
        task().then(resolve, reject).finally(next);
      };

      if (active < concurrency) run();
      else queue.push(run);
    });
}

/** Maps every item with an async function, at most `concurrency` at a time, keeping the order */
export function mapLimit<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const limit = pLimit(concurrency);

  return Promise.all(items.map((item) => limit(() => fn(item))));
}

export function clampInt(v: any, min: number, max: number, dflt: number) {
  const n = Number(v);

  if (!Number.isFinite(n)) return dflt;

  return Math.min(max, Math.max(min, Math.round(n)));
}

export function pick<T extends object, K extends keyof T>(obj: T, keys: K[]): Pick<T, K> {
  const out = {} as Pick<T, K>;

  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];

  return out;
}

/** Fixed-window in-memory rate limiter */
const buckets = new Map<string, { start: number; count: number }>();
const MAX_BUCKETS = 100_000;

export function rateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const b = buckets.get(key);

  // A flood of distinct keys (e.g. many client addresses) must not grow memory without bound
  if (!b && buckets.size >= MAX_BUCKETS) sweepBuckets(now, windowMs);

  if (!b || now - b.start > windowMs) {
    buckets.set(key, { start: now, count: 1 });

    return true;
  }

  b.count++;

  return b.count <= limit;
}

function sweepBuckets(now: number, maxAgeMs = 3600_000) {
  for (const [k, b] of buckets) if (now - b.start > maxAgeMs) buckets.delete(k);

  if (buckets.size >= MAX_BUCKETS) buckets.clear();
}

setInterval(() => sweepBuckets(Date.now()), 600_000).unref();

import { HttpException, HttpStatus } from '@nestjs/common';

export class TooManyRequestsException extends HttpException {
  constructor(message = 'Too many requests') {
    super(message, HttpStatus.TOO_MANY_REQUESTS);
  }
}
