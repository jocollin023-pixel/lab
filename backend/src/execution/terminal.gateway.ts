import { OnGatewayConnection, OnGatewayDisconnect, WebSocketGateway } from '@nestjs/websockets';
import { ChildProcess, spawn } from 'child_process';
import type { Socket } from 'socket.io';
import { AuthService } from '../common/auth';
import { ComputeService } from '../compute/compute.service';
import { killTree } from '../compute/local.provider';
import { AuditService, SettingsService } from '../core/core.services';
import { ProjectsService } from '../projects/projects.service';
import { gpuEnv } from '../compute/gpus';
import { sandboxMode, userEnv } from '../compute/sandbox';
import { nbstripGitEnv } from '../git/nbstrip';

let pty: any = null;

try {
  // Optional native module: gives full PTY support (resize, job control). Not required.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  pty = require('node-pty');
} catch {}

interface Term {
  write(d: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

/**
 * Browser terminal (xterm.js ⇄ socket.io namespace /terminal). Uses node-pty when installed;
 * otherwise on Linux it gets a real PTY through util-linux `script`, so no native build is needed.
 *
 * The shell runs in the user-code sandbox (see compute/sandbox.ts): only the project directory is visible and writable.
 * Without a sandbox the terminal is refused unless an administrator allows it (allowUnsandboxedTerminal).
 */
@WebSocketGateway({ namespace: '/terminal', cors: { origin: true, credentials: true } })
export class TerminalGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private terms = new Map<string, Term>();

  constructor(
    private auth: AuthService,
    private projects: ProjectsService,
    private compute: ComputeService,
    private settings: SettingsService,
    private audit: AuditService,
  ) {}

  async handleConnection(client: Socket) {
    try {
      const user = await this.auth.resolve(client.handshake.headers as any);

      if (!user) throw new Error('Login required');

      const projectId = String(client.handshake.query.projectId || '');
      const access = await this.projects.requireExecute(user, projectId);
      const sandboxed = sandboxMode() !== 'none';

      if (!sandboxed && !(await this.settings.get('allowUnsandboxedTerminal'))) {
        client.emit('blocked', { reason: 'no-sandbox' });
        client.disconnect(true);

        return;
      }

      const cols = Math.min(400, Number(client.handshake.query.cols) || 100);
      const rows = Math.min(200, Number(client.handshake.query.rows) || 30);
      const projectDir = this.projects.dir(projectId);
      const quota = await this.settings.quotaFor(user.id);
      const res = this.compute.resources(access.project, quota);
      const env = userEnv({
        ...(await this.compute.env(user, access.project, projectDir)),
        ...gpuEnv([]),
        ...nbstripGitEnv(access.project.stripNotebookOutputs !== false),
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
        PS1: `\\[\\e[32m\\]${user.username}@labx\\[\\e[0m\\]:\\[\\e[34m\\]\\w\\[\\e[0m\\]$ `,
      });
      const term = this.spawnTerm(
        projectDir,
        env,
        cols,
        rows,
        { userId: user.id, username: user.username, projectDir, ...res, env: {} },
        (d) => client.emit('output', d),
        (code) => {
          client.emit('exit', code);
          client.disconnect(true);
        },
      );

      this.terms.set(client.id, term);
      client.emit('ready', {
        pty: !!pty || process.platform === 'linux',
        localEcho: !pty && process.platform === 'win32',
        sandboxed,
      });
      client.on('input', (d: string) => term.write(String(d)));
      client.on('resize', (s: { cols: number; rows: number }) =>
        term.resize(Number(s.cols) || cols, Number(s.rows) || rows),
      );
      this.audit.record(user, 'terminal.open', projectId, { sandboxed });
      // Idle/max lifetime protection
      setTimeout(() => client.disconnect(true), quota.workspaceTimeLimitMin * 60_000).unref();
    } catch (error) {
      client.emit('output', `\r\n\x1b[31m${error.message}\x1b[0m\r\n`);
      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket) {
    this.terms.get(client.id)?.kill();
    this.terms.delete(client.id);
  }

  private spawnTerm(
    cwd: string,
    env: Record<string, string>,
    cols: number,
    rows: number,
    ctx: any,
    onData: (d: string) => void,
    onExit: (c: number) => void,
  ): Term {
    const isWin = process.platform === 'win32';

    if (pty) {
      const shell = isWin ? 'powershell.exe' : 'bash';
      const argv = this.compute.local.limitArgv([shell], ctx, undefined, { interactive: true });
      const p = pty.spawn(argv[0], argv.slice(1), { name: 'xterm-256color', cols, rows, cwd, env });

      p.onData(onData);
      p.onExit(({ exitCode }: any) => onExit(exitCode));

      return { write: (d) => p.write(d), resize: (c, r) => p.resize(c, r), kill: () => p.kill() };
    }

    let child: ChildProcess;

    if (process.platform === 'linux') {
      const inner = `stty cols ${cols} rows ${rows} 2>/dev/null; exec bash -l`;
      const argv = this.compute.local.limitArgv(['script', '-qfec', inner, '/dev/null'], ctx, undefined, {
        interactive: true,
      });

      child = spawn(argv[0], argv.slice(1), { cwd, env, detached: true });
    } else if (isWin) {
      child = spawn('cmd.exe', ['/Q', '/K', 'prompt $P$G'], { cwd, env, windowsHide: true });
    } else {
      const argv = this.compute.local.limitArgv(['bash', '-i'], ctx, undefined, { interactive: true });

      child = spawn(argv[0], argv.slice(1), { cwd, env, detached: true });
    }

    const conv = (b: Buffer) => (isWin ? b.toString('utf8').replace(/\r?\n/g, '\r\n') : b.toString('utf8'));

    child.stdout?.on('data', (b) => onData(conv(b)));
    child.stderr?.on('data', (b) => onData(conv(b)));
    child.on('close', (code) => onExit(code ?? 0));
    child.on('error', (e) => onData(`\r\nFailed to start shell: ${e.message}\r\n`));

    return {
      write: (d) => child.stdin?.write(isWin ? d.replace(/\r/g, '\r\n') : d),
      resize: (c, r) => {
        if (process.platform === 'linux') child.stdin?.write(''); // size is fixed at start without node-pty
      },
      kill: () => killTree(child.pid!),
    };
  }
}
