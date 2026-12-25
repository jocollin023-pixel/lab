import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { config } from '../config';

/**
 * Isolation of user code (terminal, script runs, jobs, notebook kernel servers).
 *
 * Linux: every user process runs inside bubblewrap (`bwrap`, unprivileged user namespaces):
 *  - the project directory is the only writable place that persists (plus the process's own job or kernel-server dir);
 *  - the operating system (/usr, /bin, /lib…) and the Python installation are visible read-only;
 *  - everything else is absent: other projects, the platform data directory (database files, uploads, other users'
 *    workspaces), the platform's source and configuration (.env with secrets), /home, /root, /srv, /opt…;
 *  - a private /tmp and home; a separate PID namespace, so the API's and other users' processes (and their
 *    command lines and environment) cannot be seen or signalled.
 *
 * Elsewhere (Windows, macOS, Linux without bubblewrap) there is no isolation: user code runs with the API's
 * operating-system permissions. The terminal is then disabled unless an administrator allows it.
 */

export type SandboxMode = 'bwrap' | 'none';

export interface SandboxOptions {
  projectDir: string;
  /** extra writable directories (the job dir, the kernel server's runtime dir) */
  rw?: string[];
  /** extra read-only files or directories (the job runner script) */
  ro?: string[];
  /** interactive terminal: the shell dies with its connection */
  interactive?: boolean;
  /** device files to expose (the GPUs given to this process) */
  devices?: string[];
}

let detected: SandboxMode | null = null;
let bwrapPath = '';

function which(cmd: string): string {
  try {
    return execFileSync('which', [cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n')[0] || '';
  } catch { return ''; }
}

/** Whether user code is isolated, and how. SANDBOX=auto (default) | bwrap | none */
export function sandboxMode(): SandboxMode {
  if (detected) return detected;
  const want = (config.compute.sandbox || 'auto').toLowerCase();
  if (want === 'none' || process.platform !== 'linux') {
    detected = 'none';
  } else {
    bwrapPath = which('bwrap');
    if (bwrapPath && worksBwrap()) detected = 'bwrap';
    else if (want === 'bwrap') throw new Error('SANDBOX=bwrap but bubblewrap is not installed or cannot create namespaces (install the "bubblewrap" package)');
    else detected = 'none';
  }
  return detected;
}

function worksBwrap(): boolean {
  try {
    execFileSync(bwrapPath, [...systemBinds(), '--proc', '/proc', '--dev', '/dev', '--unshare-pid', '--', 'true'], { stdio: 'ignore', timeout: 10_000 });
    return true;
  } catch { return false; }
}

/** The operating system, read-only. Merged-/usr symlinks (/bin → usr/bin) are recreated as symlinks. */
function systemBinds(): string[] {
  const out: string[] = ['--ro-bind', '/usr', '/usr'];
  for (const d of ['/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32']) {
    let st: fs.Stats;
    try { st = fs.lstatSync(d); } catch { continue; }
    if (st.isSymbolicLink()) out.push('--symlink', fs.readlinkSync(d), d);
    else out.push('--ro-bind', d, d);
  }
  // Only what programs need from /etc (no platform configuration, no secrets)
  for (const f of [
    'passwd', 'group', 'hosts', 'host.conf', 'resolv.conf', 'nsswitch.conf', 'gai.conf', 'localtime', 'timezone',
    'ssl', 'ca-certificates', 'pki', 'crypto-policies', 'alternatives', 'ld.so.cache', 'ld.so.conf', 'ld.so.conf.d',
    'fonts', 'mime.types', 'os-release', 'lsb-release', 'debian_version', 'bash.bashrc', 'profile', 'profile.d',
    'inputrc', 'terminfo', 'locale.alias', 'locale.gen', 'matplotlibrc', 'pip.conf', 'gitconfig', 'magic', 'magic.mime',
  ]) out.push('--ro-bind-try', '/etc/' + f, '/etc/' + f);
  return out;
}

/** Directory trees of the interpreters user code needs (when they live outside /usr) */
function runtimeDirs(): string[] {
  const dirs = new Set<string>();
  for (const bin of [config.compute.python, config.compute.jupyter]) {
    const abs = path.isAbsolute(bin) ? bin : which(bin);
    if (!abs || abs.startsWith('/usr/')) continue;
    // <prefix>/bin/python → <prefix> (a venv or a standalone Python installation)
    const prefix = path.dirname(path.dirname(abs));
    if (prefix !== '/') dirs.add(prefix);
    // a venv's interpreter is a symlink to the base installation
    try {
      const real = fs.realpathSync(abs);
      if (!real.startsWith('/usr/')) dirs.add(path.dirname(path.dirname(real)));
    } catch {}
  }
  return [...dirs];
}

/** Prefix argv so it runs isolated. Without a sandbox it is returned unchanged. */
export function sandboxArgv(argv: string[], o: SandboxOptions): string[] {
  if (sandboxMode() !== 'bwrap') return argv;
  const box: string[] = [bwrapPath, ...systemBinds()];
  for (const d of runtimeDirs()) box.push('--ro-bind-try', d, d);
  for (const p of o.ro || []) box.push('--ro-bind-try', p, p);
  box.push(
    '--proc', '/proc', '--dev', '/dev',
  );
  // GPUs: only the devices given to this process (plus the driver's control nodes); CUDA also reads /sys
  for (const d of o.devices || []) box.push('--dev-bind-try', d, d);
  if (o.devices?.length) box.push('--ro-bind-try', '/sys', '/sys');
  box.push(
    '--tmpfs', '/tmp', '--tmpfs', '/var/tmp', '--tmpfs', '/run',
    '--tmpfs', '/home', '--dir', '/home/pylab',
    '--bind', o.projectDir, o.projectDir,
  );
  for (const p of o.rw || []) box.push('--bind', p, p);
  box.push(
    '--chdir', o.projectDir,
    '--setenv', 'HOME', '/home/pylab',
    '--setenv', 'TMPDIR', '/tmp',
    '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--hostname', 'pylab',
  );
  // An interactive shell keeps its (dedicated) terminal for job control and dies with its connection;
  // anything else gets a new session, so it cannot inject input into a terminal it inherited (TIOCSTI)
  box.push(o.interactive ? '--die-with-parent' : '--new-session');
  return [...box, '--', ...argv];
}

const KEEP_ENV = process.platform === 'win32'
  ? ['PATH', 'PATHEXT', 'SystemRoot', 'SystemDrive', 'windir', 'COMSPEC', 'TEMP', 'TMP', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
    'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'CommonProgramFiles', 'PROCESSOR_ARCHITECTURE',
    'NUMBER_OF_PROCESSORS', 'OS', 'PSModulePath']
  : ['PATH', 'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'TZ', 'HOME', 'USER', 'LOGNAME', 'SHELL'];

/**
 * Environment for user processes: only what programs need from the API's environment (never its database
 * password, JWT secret, API keys…), then the platform's per-user variables.
 */
export function userEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of KEEP_ENV) if (process.env[k] !== undefined) env[k] = process.env[k]!;
  if (sandboxMode() === 'bwrap') { env.HOME = '/home/pylab'; env.TMPDIR = '/tmp'; }
  return { ...env, ...extra };
}
