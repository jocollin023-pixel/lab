import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { config } from '../config';
import { NBSTRIP_FILES } from '../git/nbstrip';
import { interpreters } from './pythons';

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
  /** interactive terminal: the shell keeps its terminal for job control */
  interactive?: boolean;
  /** batch jobs and kernel servers: they go on when the API restarts. Anything else ends with the API */
  outlivesApi?: boolean;
  /** device files to expose (the GPUs given to this process) */
  devices?: string[];
}

let detected: SandboxMode | null = null;
let bwrapPath = '';

function which(cmd: string): string {
  try {
    return (
      execFileSync('which', [cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
        .trim()
        .split('\n')[0] || ''
    );
  } catch {
    return '';
  }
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
    else if (want === 'bwrap')
      throw new Error(
        'SANDBOX=bwrap but bubblewrap is not installed or cannot create namespaces (install the "bubblewrap" package)',
      );
    else detected = 'none';
  }

  return detected;
}

function worksBwrap(): boolean {
  try {
    execFileSync(bwrapPath, [...systemBinds(), '--proc', '/proc', '--dev', '/dev', '--unshare-pid', '--', 'true'], {
      stdio: 'ignore',
      timeout: 10_000,
    });

    return true;
  } catch {
    return false;
  }
}

/**
 * The operating system, read-only. Merged-/usr symlinks (/bin → usr/bin) are recreated as symlinks.
 * `remote`: the command runs on another machine (a Slurm node) whose layout this host cannot inspect, so
 * every directory is bound "if present" (a symlinked /bin is then bound as a directory, which works the same).
 */
function systemBinds(remote = false): string[] {
  const out: string[] = ['--ro-bind', '/usr', '/usr'];

  for (const d of ['/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32']) {
    if (remote) {
      out.push('--ro-bind-try', d, d);
      continue;
    }

    let st: fs.Stats;

    try {
      st = fs.lstatSync(d);
    } catch {
      continue;
    }

    if (st.isSymbolicLink()) out.push('--symlink', fs.readlinkSync(d), d);
    else out.push('--ro-bind', d, d);
  }

  // Only what programs need from /etc (no platform configuration, no secrets)
  for (const f of [
    'passwd',
    'group',
    'hosts',
    'host.conf',
    'resolv.conf',
    'nsswitch.conf',
    'gai.conf',
    'localtime',
    'timezone',
    'ssl',
    'ca-certificates',
    'pki',
    'crypto-policies',
    'alternatives',
    'ld.so.cache',
    'ld.so.conf',
    'ld.so.conf.d',
    'fonts',
    'mime.types',
    'os-release',
    'lsb-release',
    'debian_version',
    'bash.bashrc',
    'profile',
    'profile.d',
    'inputrc',
    'terminfo',
    'locale.alias',
    'locale.gen',
    'matplotlibrc',
    'pip.conf',
    'gitconfig',
    'magic',
    'magic.mime',
  ])
    out.push('--ro-bind-try', '/etc/' + f, '/etc/' + f);

  return out;
}

/** Directory trees of the interpreters user code needs (when they live outside /usr) */
function runtimeDirs(): string[] {
  const dirs = new Set<string>();

  // every Python version projects can use (PYTHON_BIN and PYTHON_VERSIONS), and the kernel server
  for (const bin of [
    config.compute.python,
    ...interpreters()
      .filter((p) => p.available)
      .map((p) => p.path),
    config.compute.jupyter,
  ]) {
    const abs = path.isAbsolute(bin) ? bin : process.platform === 'linux' ? which(bin) : '';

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

/** bubblewrap options (without the bwrap command itself and without device files) */
function boxArgs(o: SandboxOptions, remote = false): string[] {
  const box: string[] = [...systemBinds(remote)];

  for (const d of runtimeDirs()) box.push('--ro-bind-try', d, d);

  // the git filter that strips notebook outputs (see git/nbstrip.ts)
  for (const p of [...NBSTRIP_FILES, ...(o.ro || [])]) box.push('--ro-bind-try', p, p);

  box.push('--proc', '/proc', '--dev', '/dev');

  // GPUs: only the devices given to this process (plus the driver's control nodes); CUDA also reads /sys
  for (const d of o.devices || []) box.push('--dev-bind-try', d, d);

  if (o.devices?.length) box.push('--ro-bind-try', '/sys', '/sys');

  box.push(
    '--tmpfs',
    '/tmp',
    '--tmpfs',
    '/var/tmp',
    '--tmpfs',
    '/run',
    '--tmpfs',
    '/home',
    '--dir',
    '/home/labx',
    '--bind',
    o.projectDir,
    o.projectDir,
  );

  for (const p of o.rw || []) box.push('--bind', p, p);

  box.push(
    '--chdir',
    o.projectDir,
    '--setenv',
    'HOME',
    '/home/labx',
    '--setenv',
    'TMPDIR',
    '/tmp',
    '--unshare-pid',
    '--unshare-ipc',
    '--unshare-uts',
    '--hostname',
    'labx',
  );

  // An interactive shell keeps its (dedicated) terminal for job control; anything else gets a new session, so it
  // cannot inject input into a terminal it inherited (TIOCSTI)
  if (!o.interactive) box.push('--new-session');

  // When the program ends, bwrap ends too, but the sandbox would live on while anything in it runs, unseen and
  // without a time limit. This option ends the sandbox with bwrap, and bwrap with the process that started it.
  // On a Slurm node, Slurm cleans up after the job.
  if (!remote) box.push('--die-with-parent');

  return box;
}

/** Runs a command and waits for it. As bwrap's parent it keeps the sandbox alive when the API ends */
const SUPERVISOR = ['/bin/sh', '-c', '"$@"; exit $?', 'labx-supervisor'];

/** Prefix argv so it runs isolated. Without a sandbox it is returned unchanged. */
export function sandboxArgv(argv: string[], o: SandboxOptions): string[] {
  if (sandboxMode() !== 'bwrap') return argv;

  return [...(o.outlivesApi ? SUPERVISOR : []), bwrapPath, ...boxArgs(o), '--', ...argv];
}

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * Shell lines for a Slurm batch script that run `command` (shell words, already quoted) inside bubblewrap on
 * the compute node. The sandbox is checked on the node itself, at run time:
 *  - SANDBOX=bwrap: without a working bubblewrap the job stops with exit code 98 and a message in its log;
 *  - SANDBOX=auto: it runs without isolation and says so in its log;
 *  - SANDBOX=none: no sandbox.
 * `prefix` (EXEC_WRAPPER words, already quoted) goes in front of bwrap, like sandboxArgv's caller does locally.
 * `gpus`: expose the node's NVIDIA device files; Slurm's cgroup device limits decide which of them are usable.
 */
export function sandboxScript(command: string, o: SandboxOptions & { gpus?: boolean }, prefix = ''): string[] {
  const want = (config.compute.sandbox || 'auto').toLowerCase();
  const pre = prefix ? prefix + ' ' : '';

  if (want === 'none') return [`exec ${pre}${command}`];

  const lines = [
    '# LabX sandbox (bubblewrap), checked on this node',
    'if command -v bwrap >/dev/null 2>&1 && bwrap --ro-bind / / --unshare-pid --proc /proc --dev /dev true >/dev/null 2>&1; then',
    `  LABX_BOX=(bwrap ${boxArgs(o, true).map(shq).join(' ')})`,
  ];

  if (o.gpus) {
    lines.push(
      '  for d in /dev/nvidia*; do [ -e "$d" ] && LABX_BOX+=(--dev-bind "$d" "$d"); done',
      '  [ -e /dev/nvidia-caps ] && LABX_BOX+=(--dev-bind /dev/nvidia-caps /dev/nvidia-caps)',
      '  LABX_BOX+=(--ro-bind /sys /sys)',
    );
  }

  lines.push(`  exec ${pre}"\${LABX_BOX[@]}" -- ${command}`);

  if (want === 'bwrap') {
    lines.push(
      'else',
      '  echo "LabX: bubblewrap is not installed or cannot create namespaces on $(hostname); not running user code without isolation (SANDBOX=bwrap)" >&2',
      '  exit 98',
      'fi',
    );
  } else {
    lines.push(
      'else',
      '  echo "LabX: warning: bubblewrap is not available on $(hostname); running WITHOUT isolation" >&2',
      `  exec ${pre}${command}`,
      'fi',
    );
  }

  return lines;
}

/** Variables user processes may inherit from the API's environment (see userEnv) */
export function baseUserEnv(): Record<string, string> {
  const env: Record<string, string> = {};

  for (const k of KEEP_ENV) if (process.env[k] !== undefined) env[k] = process.env[k]!;

  return env;
}

const KEEP_ENV =
  process.platform === 'win32'
    ? [
        'PATH',
        'PATHEXT',
        'SystemRoot',
        'SystemDrive',
        'windir',
        'COMSPEC',
        'TEMP',
        'TMP',
        'USERPROFILE',
        'HOMEDRIVE',
        'HOMEPATH',
        'APPDATA',
        'LOCALAPPDATA',
        'ProgramData',
        'ProgramFiles',
        'ProgramFiles(x86)',
        'CommonProgramFiles',
        'PROCESSOR_ARCHITECTURE',
        'NUMBER_OF_PROCESSORS',
        'OS',
        'PSModulePath',
      ]
    : ['PATH', 'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'TZ', 'HOME', 'USER', 'LOGNAME', 'SHELL'];

/**
 * Environment for user processes: only what programs need from the API's environment (never its database
 * password, JWT secret, API keys…), then the platform's per-user variables.
 */
export function userEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env = baseUserEnv();

  if (sandboxMode() === 'bwrap') {
    env.HOME = '/home/labx';
    env.TMPDIR = '/tmp';
  }

  return { ...env, ...extra };
}
