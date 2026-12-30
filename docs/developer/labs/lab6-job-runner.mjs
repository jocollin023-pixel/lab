// Lab 6: jobs that outlive the program that started them (chapter 14).
// Uses LabX's real runner, backend/assets/job_runner.py, without starting LabX.
// Run: node docs/developer/labs/lab6-job-runner.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPython, repoFile } from './python.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const python = findPython();
const runner = repoFile('backend/assets/job_runner.py');

function submit(dir, code, timeout = 0) {
  fs.mkdirSync(dir, { recursive: true });

  const args = [runner, '--dir', dir, '--cwd', dir, '--timeout', String(timeout), '--', python, '-c', code];
  const child = spawn(python, args, { detached: true, stdio: 'ignore', windowsHide: true });

  child.unref(); // do not wait for it when this program ends
}

const readStatus = (dir) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8'));
  } catch {
    return { state: 'queued' }; // the runner has not written anything yet
  }
};

async function follow(name, dir) {
  let last = '';
  let offset = 0;

  for (let i = 0; i < 150; i++) {
    const status = readStatus(dir);
    const log = path.join(dir, 'stdout.log');

    if (fs.existsSync(log)) {
      const fresh = fs.readFileSync(log).subarray(offset); // only what is new, as the job page does

      offset += fresh.length;
      if (fresh.length) console.log(`   ${name} log: ${fresh.toString().trim().replace(/\s+/g, ' | ')}`);
    }

    if (status.state !== last) console.log(`   ${name}: ${(last = status.state)}`, status.exitCode ?? '');
    if (!['queued', 'running'].includes(status.state)) return;

    await sleep(200);
  }

  throw new Error(`${name} did not finish`);
}

if (process.argv[2] === 'submit-and-exit') {
  submit(process.argv[3], 'import time\nfor i in range(3):\n    print("step", i)\n    time.sleep(1)');
  process.exit(0);
}

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'labx-lab6-'));

try {
  console.log('1. A separate program submits a job and ends at once');
  const survivor = path.join(base, 'survivor');
  const submitter = spawn(process.execPath, [fileURLToPath(import.meta.url), 'submit-and-exit', survivor], { stdio: 'inherit' });

  await new Promise((resolve) => submitter.on('exit', resolve));
  console.log('   the submitter is gone; this program finds the job by its folder');
  await follow('job', survivor);

  console.log('\n2. A program that fails');
  submit(path.join(base, 'fails'), 'raise SystemExit(3)');
  await follow('job', path.join(base, 'fails'));

  console.log('\n3. A program that exceeds its time limit of one second');
  submit(path.join(base, 'slow'), 'import time; time.sleep(60)', 1);
  await follow('job', path.join(base, 'slow'));

  console.log('\nThe status file of job 1:\n  ', readStatus(survivor));
} finally {
  await sleep(300); // let the runners close their log files
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}
