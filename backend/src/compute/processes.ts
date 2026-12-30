import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Stopping user processes.
 *
 * Inside the sandbox a program has its own PID namespace and its own session:
 *
 *   [supervisor →] bwrap → bwrap (PID 1 of the sandbox) → the program → its children
 *
 * So a PID the program reports about itself means nothing here, and a signal to the process group we started reaches
 * only the outer processes, which would end the program without time to clean up. On Linux the processes are
 * therefore found through /proc, which shows the processes of every sandbox under their real PIDs.
 */

const isWin = process.platform === 'win32';
const isLinux = process.platform === 'linux';
const POLL_MS = 100;

interface Proc {
  pid: number;
  ppid: number;
  pgrp: number;
  name: string;
  state: string;
  /** start time in clock ticks: tells a process from a later one that got the same PID */
  started: string;
}

function readProc(pid: number | string): Proc | null {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const end = stat.lastIndexOf(')'); // the name may itself contain ") "
    const fields = stat.slice(end + 2).split(' ');

    return {
      pid: Number(pid),
      ppid: Number(fields[1]),
      pgrp: Number(fields[2]),
      name: stat.slice(stat.indexOf('(') + 1, end),
      state: fields[0],
      started: fields[19],
    };
  } catch {
    return null;
  }
}

const running = (p: Proc | null) => !!p && p.state !== 'Z' && p.state !== 'X';

/** The process and all its descendants, nearest first */
function processTree(root: number): Proc[] {
  const children = new Map<number, Proc[]>();
  const first = readProc(root);

  if (!running(first)) return [];

  for (const entry of fs.readdirSync('/proc')) {
    const p = /^\d+$/.test(entry) ? readProc(entry) : null;

    if (p) children.set(p.ppid, [...(children.get(p.ppid) || []), p]);
  }

  const tree = [first!];

  for (const p of tree) tree.push(...(children.get(p.pid) || [])); // grows while it is walked

  return tree;
}

function signal(pid: number, name: NodeJS.Signals) {
  try {
    process.kill(pid, name);
  } catch {}
}

const stillRunning = (tree: Proc[]) =>
  tree.filter((p) => {
    const now = readProc(p.pid);

    return running(now) && now!.started === p.started;
  });

async function waitForEnd(tree: Proc[], ms: number) {
  const deadline = Date.now() + ms;

  while (stillRunning(tree).length && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));

  return stillRunning(tree).length === 0;
}

export function pidAlive(pid: number) {
  if (!pid) return false;

  try {
    process.kill(pid, 0);

    return true;
  } catch (error: any) {
    return error.code === 'EPERM';
  }
}

/**
 * Whether `pid` is still the process we started. PIDs are reused, for example after a reboot, so on Linux its command
 * line must also contain `marker` (the job's directory, the kernel server's id).
 */
export function isOurProcess(pid: number, marker: string) {
  if (!pid || !isLinux) return pidAlive(pid);

  try {
    return running(readProc(pid)) && fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(marker);
  } catch {
    return false;
  }
}

/**
 * Stops a process we started, with everything below it: the program is asked to end (SIGTERM) and whatever is left
 * after `graceMs` is killed. Resolves to false if something survived.
 */
export async function stopTree(pid: number, graceMs = 3000): Promise<boolean> {
  if (!pid) return true;

  if (isWin) {
    await new Promise<void>((resolve) => {
      const child = spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true });

      child.once('error', () => resolve());
      child.once('close', () => resolve());
    });

    for (let waited = 0; pidAlive(pid) && waited < 2000; waited += POLL_MS)
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));

    return !pidAlive(pid);
  }

  if (!isLinux) {
    signal(-pid, 'SIGTERM'); // no sandbox here: the group we started holds the program
    signal(pid, 'SIGTERM');

    return true;
  }

  const tree = processTree(pid);
  const isBox = (p: Proc) => path.basename(p.name) === 'bwrap';
  const boxes = new Set(tree.filter(isBox).map((p) => p.pid));
  // the program itself: the first process inside the sandbox, or without one the process we started
  const program = tree.find((p) => !isBox(p) && (!boxes.size || boxes.has(p.ppid)));

  if (program) {
    // with its group, which is never ours: everything is started detached or in a session of its own
    if (program.pgrp > 1 && program.pgrp !== readProc(process.pid)?.pgrp) signal(-program.pgrp, 'SIGTERM');
    else signal(program.pid, 'SIGTERM');

    if (await waitForEnd(tree, graceMs)) return true;
  }

  // Children started meanwhile are found from the root; ones that lost their parent, from the first look
  const rest = [...stillRunning(tree), ...processTree(pid)];

  for (const p of rest) signal(p.pid, 'SIGKILL');

  return waitForEnd(rest, 2000);
}
