#!/usr/bin/env node
/**
 * Installs an app's npm dependencies from the tarballs in offline/npm (made by prepare-offline.mjs), with no network.
 *
 *   node scripts/npm-install-offline.mjs backend
 *   node scripts/npm-install-offline.mjs frontend [offline/npm]
 *
 * For the duration of `npm ci --offline`, every lockfile entry points at its local .tgz (file: URL), so npm still
 * checks each package's integrity and never contacts a registry. The original package-lock.json is put back after.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [appArg, tarballArg] = process.argv.slice(2);

if (!appArg) {
  console.error('usage: node scripts/npm-install-offline.mjs <app dir> [tarball dir]');
  process.exit(2);
}

const appDir = path.resolve(appArg);
const tarballDir = path.resolve(tarballArg || path.join(ROOT, 'offline', 'npm'));
const lockFile = path.join(appDir, 'package-lock.json');
const indexFile = path.join(tarballDir, 'index.json');

/** npm's CLI: next to this Node first (Linux: lib/node_modules/npm, Windows: node_modules/npm), then on PATH */
function npmCli() {
  const dirs = [path.dirname(process.execPath), ...(process.env.PATH || '').split(path.delimiter).filter(Boolean)];
  const candidates = dirs.flatMap((dir) => [path.join(dir, 'node_modules/npm/bin/npm-cli.js'), path.join(dir, '../lib/node_modules/npm/bin/npm-cli.js')]);
  const found = process.env.NPM_CLI || candidates.find((candidate) => fs.existsSync(candidate));

  if (!found) throw new Error(`npm not found next to ${process.execPath} or on PATH (set NPM_CLI=/path/to/npm-cli.js)`);

  return found;
}

if (!fs.existsSync(indexFile)) throw new Error(`${indexFile} is missing: run scripts/prepare-offline.mjs first`);

const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
const original = fs.readFileSync(lockFile, 'utf8');
const lock = JSON.parse(original);
const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'labx-npm-'));
const missing = [];

for (const [location, entry] of Object.entries(lock.packages)) {
  if (!location || entry.link || entry.inBundle) continue;

  const local = index[entry.resolved];

  if (!local || !fs.existsSync(path.join(tarballDir, local.file))) {
    missing.push(location);
    continue;
  }

  entry.resolved = pathToFileURL(path.join(tarballDir, local.file)).href;
}

if (missing.length) throw new Error(`${missing.length} package(s) have no tarball in ${tarballDir}, e.g. ${missing.slice(0, 3).join(', ')}`);

try {
  fs.writeFileSync(lockFile, JSON.stringify(lock, null, 2) + '\n');
  execFileSync(process.execPath, [npmCli(), 'ci', '--offline', '--no-audit', '--no-fund', '--cache', cache], { cwd: appDir, stdio: 'inherit' });
} finally {
  fs.writeFileSync(lockFile, original);
  fs.rmSync(cache, { recursive: true, force: true });
}
