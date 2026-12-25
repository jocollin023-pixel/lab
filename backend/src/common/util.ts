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

const key = () => crypto.createHash('sha256').update('pylab-secret:' + config.jwtSecret).digest();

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
  try { realRoot = fs.realpathSync(rootResolved); } catch { return full; }
  let probe = full;
  while (probe !== rootResolved) {
    try { fs.lstatSync(probe); break; } catch { probe = path.dirname(probe); }
  }
  let real: string;
  try { real = fs.realpathSync(probe); } catch { throw new ForbiddenException('Invalid path'); } // dangling link
  if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw new ForbiddenException('Invalid path');
  return full;
}

export function assertName(name: string, what = 'name') {
  if (!name || name.length > 255 || /[\\/:*?"<>|\x00-\x1f]/.test(name) || name === '.' || name === '..') {
    throw new BadRequestException(`Invalid ${what}`);
  }
}

export function dirSizeBytes(dir: string, skip = new Set(['.git', '.venv', 'node_modules'])): number {
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!skip.has(e.name)) total += dirSizeBytes(p, skip);
    } else if (e.isFile()) {
      try {
        total += fs.statSync(p).size;
      } catch {}
    }
  }
  return total;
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
export function rateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || now - b.start > windowMs) {
    buckets.set(key, { start: now, count: 1 });
    return true;
  }
  b.count++;
  return b.count <= limit;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (now - b.start > 3600_000) buckets.delete(k);
}, 600_000).unref();

import { HttpException, HttpStatus } from '@nestjs/common';
export class TooManyRequestsException extends HttpException {
  constructor(message = 'Too many requests') {
    super(message, HttpStatus.TOO_MANY_REQUESTS);
  }
}
