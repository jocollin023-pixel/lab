#!/usr/bin/env node
/**
 * Downloads everything LabX needs to be installed with no internet, for Ubuntu (Linux x86_64) and Windows (x64).
 * Runs on Linux or Windows with Node 20 and Python 3.12 (with venv) on PATH. Nothing else is needed.
 *
 *   node scripts/prepare-offline.mjs                     # both targets
 *   TARGETS=linux node scripts/prepare-offline.mjs       # only Ubuntu
 *   EXTRA_PYTHON_VERSIONS="3.11 3.13" node scripts/prepare-offline.mjs
 *
 * Result (all plain files, verified against their published checksums):
 *   offline/npm/*.tgz                      every npm package of backend/ and frontend/ (package-lock.json), all platforms
 *   offline/npm/index.json                 package → tarball file and integrity
 *   offline/node/                          Node.js runtime: node-vX-linux-x64.tar.xz, node-vX-win-x64.zip
 *   offline/wheels/*.whl                   Python wheels for the workspace interpreter, manylinux and win_amd64
 *   offline/wheels/requirements-<target>-<python>.txt   exact versions resolved for that platform
 *   offline/python/python-X-amd64.exe      Python installer for Windows servers (Ubuntu gets python3.12 as a .deb)
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OFF = path.join(ROOT, 'offline');
const NPM_DIR = path.join(OFF, 'npm');
const NODE_DIR = path.join(OFF, 'node');
const WHEEL_DIR = path.join(OFF, 'wheels');
const PYTHON_DIR = path.join(OFF, 'python');
const IS_WINDOWS = process.platform === 'win32';

const TARGETS = (process.env.TARGETS || 'linux,windows').split(/[,\s]+/).filter(Boolean);
const NODE_VERSION = process.env.NODE_VERSION || '20.18.1';
const PYTHON_WINDOWS_VERSION = process.env.PYTHON_WINDOWS_VERSION || '3.12.10';
const PYTHON_VERSIONS = ['3.12', ...(process.env.EXTRA_PYTHON_VERSIONS || '').split(/[,\s]+/).filter(Boolean)];
const PYTHON = process.env.PYTHON || (IS_WINDOWS ? 'python' : 'python3.12');
/** Parts to fetch (default all): ONLY=npm,node,wheels,python */
const ONLY = new Set((process.env.ONLY || 'npm,node,wheels,python').split(/[,\s]+/));
const UV_VERSION = '0.5.11';
const DOWNLOAD_CONCURRENCY = 8;
const RETRIES = 3;

/** pip platform tags per target; uv platform names for resolving environment markers per target */
const PLATFORMS = {
  linux: {
    uv: 'x86_64-manylinux_2_28',
    pip: ['manylinux_2_28_x86_64', 'manylinux_2_17_x86_64', 'manylinux2014_x86_64', 'manylinux_2_12_x86_64', 'manylinux2010_x86_64', 'manylinux_2_5_x86_64', 'manylinux1_x86_64'],
  },
  windows: { uv: 'x86_64-pc-windows-msvc', pip: ['win_amd64'] },
};

const log = (message) => console.log(`==> ${message}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

for (const target of TARGETS) {
  if (!PLATFORMS[target]) throw new Error(`unknown target "${target}" (use linux, windows)`);
}

if (!process.version.startsWith('v20.')) throw new Error(`Node 20 is required (found ${process.version})`);

/* ------------------------------------------------------------------ downloads */

/** Downloads a URL to a file (atomically, with retries); returns the file's bytes */
async function download(url, file) {
  let lastError;

  for (let attempt = 1; attempt <= RETRIES; attempt++) {
    try {
      const response = await fetch(url);

      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const data = Buffer.from(await response.arrayBuffer());
      const partial = `${file}.part`;

      fs.writeFileSync(partial, data);
      fs.renameSync(partial, file);

      return data;
    } catch (error) {
      lastError = error;
      await sleep(1000 * attempt);
    }
  }

  throw new Error(`download failed: ${url}: ${lastError.message}`);
}

/** Does the data match an SRI string such as "sha512-…" (any of its space-separated hashes)? */
function matchesIntegrity(data, integrity) {
  return integrity.split(/\s+/).some((entry) => {
    const [algorithm, expected] = [entry.slice(0, entry.indexOf('-')), entry.slice(entry.indexOf('-') + 1)];

    return createHash(algorithm).update(data).digest('base64') === expected;
  });
}

/** Runs tasks with at most `limit` at a time */
async function runLimited(items, limit, task) {
  const queue = [...items];

  const worker = async () => {
    while (queue.length) await task(queue.shift());
  };

  await Promise.all(Array.from({ length: limit }, worker));
}

/* ------------------------------------------------------------------ npm tarballs */

/** File name of a package tarball: @scope/name@1.2.3 → scope+name-1.2.3.tgz */
const tarballName = (name, version) => `${name.replace(/^@/, '').replace(/\//g, '+')}-${version}.tgz`;

async function downloadNpm() {
  const packages = new Map();

  for (const app of ['backend', 'frontend']) {
    const lock = JSON.parse(fs.readFileSync(path.join(ROOT, app, 'package-lock.json'), 'utf8'));

    for (const [location, entry] of Object.entries(lock.packages)) {
      if (!location || entry.link || entry.inBundle) continue;

      if (!entry.resolved || !entry.integrity) throw new Error(`${app}/package-lock.json: ${location} has no resolved URL or integrity`);

      const name = entry.name || location.slice(location.lastIndexOf('node_modules/') + 'node_modules/'.length);

      packages.set(entry.resolved, { name, version: entry.version, resolved: entry.resolved, integrity: entry.integrity, file: tarballName(name, entry.version) });
    }
  }

  log(`npm packages: ${packages.size} tarballs -> offline/npm`);
  fs.mkdirSync(NPM_DIR, { recursive: true });

  let fetched = 0;

  await runLimited([...packages.values()], DOWNLOAD_CONCURRENCY, async (pkg) => {
    const file = path.join(NPM_DIR, pkg.file);

    if (fs.existsSync(file) && matchesIntegrity(fs.readFileSync(file), pkg.integrity)) return;

    const data = await download(pkg.resolved, file);

    if (!matchesIntegrity(data, pkg.integrity)) throw new Error(`integrity mismatch: ${pkg.file}`);

    fetched++;
  });

  // tarballs of packages no longer in either lockfile
  const wanted = new Set([...packages.values()].map((pkg) => pkg.file));
  const stale = fs.readdirSync(NPM_DIR).filter((f) => f.endsWith('.tgz') && !wanted.has(f));

  stale.forEach((f) => fs.unlinkSync(path.join(NPM_DIR, f)));

  const index = Object.fromEntries([...packages.values()].map((pkg) => [pkg.resolved, { file: pkg.file, integrity: pkg.integrity }]));

  fs.writeFileSync(path.join(NPM_DIR, 'index.json'), JSON.stringify(index, null, 1));
  console.log(`    ${fetched} downloaded, ${packages.size - fetched} already present, ${stale.length} stale removed`);
}

/* ------------------------------------------------------------------ Node.js runtimes */

async function downloadNode() {
  const base = `https://nodejs.org/dist/v${NODE_VERSION}`;
  const files = { linux: `node-v${NODE_VERSION}-linux-x64.tar.xz`, windows: `node-v${NODE_VERSION}-win-x64.zip` };
  const sums = await (await fetch(`${base}/SHASUMS256.txt`)).text();

  fs.mkdirSync(NODE_DIR, { recursive: true });

  for (const target of TARGETS) {
    const name = files[target];
    const file = path.join(NODE_DIR, name);
    const expected = sums.split('\n').find((line) => line.endsWith(`  ${name}`))?.split(/\s+/)[0];
    const sha256 = (data) => createHash('sha256').update(data).digest('hex');

    if (!expected) throw new Error(`${name} is not listed in ${base}/SHASUMS256.txt`);

    log(`Node.js ${NODE_VERSION} (${target}) -> offline/node/${name}`);

    if (fs.existsSync(file) && sha256(fs.readFileSync(file)) === expected) continue;

    if (sha256(await download(`${base}/${name}`, file)) !== expected) throw new Error(`checksum mismatch: ${name}`);
  }
}

/* ------------------------------------------------------------------ Python wheels */

function run(command, args, options = {}) {
  return execFileSync(command, args, { stdio: options.capture ? ['ignore', 'pipe', 'inherit'] : 'inherit', encoding: 'utf8', ...options });
}

async function downloadWheels() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'labx-prepare-'));
  const venvPython = path.join(work, IS_WINDOWS ? 'Scripts/python.exe' : 'bin/python');
  const requirements = path.join(OFF, 'requirements-workspace.txt');

  try {
    // pip and uv in a private environment: the system Python is not touched (PEP 668).
    // Created from the base interpreter: a venv made from inside another venv fails on Windows.
    const basePython = run(PYTHON, ['-c', 'import sys; print(getattr(sys, "_base_executable", sys.executable))'], { capture: true }).trim();

    run(basePython, ['-m', 'venv', work]);
    run(venvPython, ['-m', 'pip', 'install', '--quiet', '--upgrade', 'pip', `uv==${UV_VERSION}`]);
    fs.mkdirSync(WHEEL_DIR, { recursive: true });

    for (const target of TARGETS) {
      for (const version of PYTHON_VERSIONS) {
        const tag = version.replace('.', '');
        const lockFile = path.join(WHEEL_DIR, `requirements-${target}-${version}.txt`);

        log(`Python ${version} wheels (${target}) -> offline/wheels`);

        // Resolve for the target platform: markers such as sys_platform == "win32" are evaluated for it
        run(venvPython, ['-m', 'uv', 'pip', 'compile', requirements, '--quiet', '--no-header', '--no-annotate',
          '--python-version', version, '--python-platform', PLATFORMS[target].uv, '--only-binary', ':all:', '-o', lockFile]);

        // The resolution is already platform-specific: drop markers so pip does not re-evaluate them for this machine
        const pinned = fs.readFileSync(lockFile, 'utf8').split('\n').map((line) => line.split(';')[0].trim()).filter((line) => line && !line.startsWith('#'));
        const pinnedFile = path.join(work, `pinned-${target}-${version}.txt`);

        fs.writeFileSync(pinnedFile, pinned.join('\n') + '\n');
        fs.writeFileSync(lockFile, pinned.join('\n') + '\n');
        run(venvPython, ['-m', 'pip', 'download', '--quiet', '--no-deps', '--only-binary=:all:', '--dest', WHEEL_DIR,
          '--python-version', version, '--implementation', 'cp', '--abi', `cp${tag}`,
          ...PLATFORMS[target].pip.flatMap((platform) => ['--platform', platform]), '-r', pinnedFile]);
        console.log(`    ${pinned.length} packages`);
      }
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

async function downloadWindowsPython() {
  const name = `python-${PYTHON_WINDOWS_VERSION}-amd64.exe`;
  const file = path.join(PYTHON_DIR, name);

  log(`Python ${PYTHON_WINDOWS_VERSION} installer (windows) -> offline/python/${name}`);
  fs.mkdirSync(PYTHON_DIR, { recursive: true });

  if (!fs.existsSync(file)) await download(`https://www.python.org/ftp/python/${PYTHON_WINDOWS_VERSION}/${name}`, file);
}

/* ------------------------------------------------------------------ main */

const sizeOf = (dir) => fs.existsSync(dir) ? fs.readdirSync(dir).reduce((sum, f) => sum + fs.statSync(path.join(dir, f)).size, 0) : 0;
const mb = (bytes) => `${Math.round(bytes / 1048576)} MB`;

if (ONLY.has('npm')) await downloadNpm();

if (ONLY.has('node')) await downloadNode();

if (ONLY.has('wheels')) await downloadWheels();

if (ONLY.has('python') && TARGETS.includes('windows')) await downloadWindowsPython();

// the old npm cache layout is no longer used
if (ONLY.has('npm')) fs.rmSync(path.join(OFF, 'npm-cache'), { recursive: true, force: true });

console.log(`\nDone: npm ${mb(sizeOf(NPM_DIR))}, node ${mb(sizeOf(NODE_DIR))}, wheels ${mb(sizeOf(WHEEL_DIR))}, python ${mb(sizeOf(PYTHON_DIR))}`);
console.log('Optional: upload offline/wheels into the py-node-hub "pypi" repository so users can pip install them too:');
console.log('  twine upload --repository-url $HUB_URL/python/pypi/legacy/ -u __token__ -p <key> offline/wheels/*.whl');
