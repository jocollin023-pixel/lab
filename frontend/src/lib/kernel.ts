/**
 * Minimal Jupyter kernel client (messaging protocol v5.3, JSON over WebSocket).
 * Talks to the bare Jupyter server of a workspace through the platform proxy at /jupyter/<workspaceId>/.
 */

export type KernelStatus = 'disconnected' | 'connecting' | 'starting' | 'idle' | 'busy' | 'restarting' | 'dead';

export interface ExecHandlers {
  /** iopub messages caused by this request (stream, display_data, execute_result, error, clear_output, ...) */
  onIOPub?: (msg: KernelMessage) => void;
  /** shell execute_reply */
  onReply?: (msg: KernelMessage) => void;
  /** stdin input_request (input() / getpass()) */
  onInput?: (prompt: string, password: boolean) => void;
  /** the kernel went idle after this request (or the request was dropped by a restart/disconnect) */
  onDone?: (aborted: boolean) => void;
}

export interface KernelMessage {
  header: { msg_id: string; msg_type: string; [k: string]: any };
  parent_header: { msg_id?: string; [k: string]: any };
  metadata: any;
  content: any;
  channel: string;
}

export interface KernelSpec {
  name: string;
  display_name: string;
  language: string;
}

const uuid = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;

        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
      });

export class KernelClient {
  readonly base: string;
  readonly clientSession = uuid();
  sessionId = '';
  kernelId = '';
  kernelName = '';
  status: KernelStatus = 'disconnected';
  private ws: WebSocket | null = null;
  private disposed = false;
  private reconnectTimer: any = null;
  private failures = 0;
  private pending = new Map<string, ExecHandlers>();
  private listeners = new Set<(s: KernelStatus) => void>();

  constructor(
    readonly workspaceId: string,
    readonly path: string,
  ) {
    this.base = `/jupyter/${workspaceId}`;
  }

  onStatus(fn: (s: KernelStatus) => void) {
    this.listeners.add(fn);

    return () => {
      this.listeners.delete(fn);
    };
  }

  private setStatus(s: KernelStatus) {
    if (this.status === s) return;

    this.status = s;
    this.listeners.forEach((listener) => listener(s));
  }

  private async rest<T = any>(p: string, init: RequestInit = {}): Promise<T> {
    const r = await fetch(this.base + p, {
      credentials: 'include',
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
    });

    if (!r.ok) {
      let msg = r.statusText;

      try {
        msg = (await r.json()).message || msg;
      } catch {
        try {
          msg = await r.text();
        } catch {}
      }

      throw new Error(msg || `HTTP ${r.status}`);
    }

    return (r.status === 204 ? null : r.json()) as T;
  }

  async kernelSpecs(): Promise<{ default: string; specs: KernelSpec[] }> {
    const r = await this.rest<any>('/api/kernelspecs');
    const specs = Object.values(r.kernelspecs || {}).map((k: any) => ({
      name: k.name,
      display_name: k.spec?.display_name || k.name,
      language: k.spec?.language || '',
    }));

    return { default: r.default, specs };
  }

  /** Attach to the running kernel of this notebook, or start one */
  async start(kernelName?: string) {
    this.disposed = false;
    this.setStatus('connecting');

    const sessions = await this.rest<any[]>('/api/sessions');
    let s = sessions.find((session) => session.path === this.path);

    if (s && kernelName && s.kernel?.name !== kernelName) {
      s = await this.rest('/api/sessions/' + s.id, {
        method: 'PATCH',
        body: JSON.stringify({ kernel: { name: kernelName } }),
      });
    }

    if (!s) {
      s = await this.rest('/api/sessions', {
        method: 'POST',
        body: JSON.stringify({
          path: this.path,
          name: this.path.split('/').pop(),
          type: 'notebook',
          kernel: { name: kernelName || 'python3' },
        }),
      });
    }

    this.sessionId = s.id;
    this.kernelId = s.kernel.id;
    this.kernelName = s.kernel.name;
    this.connect();
  }

  /** Connect to a kernel that is already running (the notebook's shared kernel) */
  attach(k: { sessionId: string; kernelId: string; kernelName: string }) {
    this.disposed = false;
    this.failures = 0;
    this.sessionId = k.sessionId;
    this.kernelId = k.kernelId;
    this.kernelName = k.kernelName;
    this.setStatus('connecting');
    this.connect();
  }

  private connect() {
    clearTimeout(this.reconnectTimer);
    this.ws?.close();

    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(
      `${proto}://${location.host}${this.base}/api/kernels/${this.kernelId}/channels?session_id=${this.clientSession}`,
    );

    this.ws = ws;

    ws.onopen = () => {
      this.failures = 0;
      // Ask for the current state; the reply's status message updates the indicator
      this.send('shell', 'kernel_info_request', {});
    };

    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;

      let msg: KernelMessage;

      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }

      this.handle(msg);
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;

      this.ws = null;
      this.dropPending();

      if (this.disposed) return;

      this.setStatus('disconnected');

      // The connection dropped (network, proxy restart): retry a few times, then give up
      // (the workspace was probably stopped; the editor offers to start it again)
      if (++this.failures <= 5)
        this.reconnectTimer = setTimeout(() => {
          if (!this.disposed) this.connect();
        }, 1000 * this.failures);
    };
  }

  private handle(msg: KernelMessage) {
    const parent = msg.parent_header?.msg_id;
    const h = parent ? this.pending.get(parent) : undefined;
    const type = msg.header.msg_type;

    if (msg.channel === 'iopub') {
      if (type === 'status') {
        const st = msg.content.execution_state as string;

        if (st === 'busy' || st === 'idle' || st === 'starting' || st === 'restarting' || st === 'dead')
          this.setStatus(st as KernelStatus);

        if (st === 'idle' && h && parent) {
          this.pending.delete(parent);
          h.onDone?.(false);
        }

        return;
      }

      h?.onIOPub?.(msg);
    } else if (msg.channel === 'shell') {
      if (type === 'kernel_info_reply' && ['connecting', 'starting', 'restarting'].includes(this.status))
        this.setStatus('idle');

      h?.onReply?.(msg);
    } else if (msg.channel === 'stdin' && type === 'input_request') {
      h?.onInput?.(msg.content.prompt || '', !!msg.content.password);
    }
  }

  private dropPending() {
    const handlers = [...this.pending.values()];

    this.pending.clear();
    handlers.forEach((handler) => handler.onDone?.(true));
  }

  private send(channel: string, msgType: string, content: any, handlers?: ExecHandlers) {
    const msgId = uuid();

    if (handlers) this.pending.set(msgId, handlers);

    const msg = {
      header: {
        msg_id: msgId,
        msg_type: msgType,
        username: 'labx',
        session: this.clientSession,
        date: new Date().toISOString(),
        version: '5.3',
      },
      parent_header: {},
      metadata: {},
      content,
      channel,
      buffers: [],
    };

    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
    else if (handlers) {
      this.pending.delete(msgId);
      handlers.onDone?.(true);
    }

    return msgId;
  }

  get connected() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  execute(code: string, handlers: ExecHandlers) {
    return this.send(
      'shell',
      'execute_request',
      {
        code,
        silent: false,
        store_history: true,
        user_expressions: {},
        allow_stdin: true,
        stop_on_error: true,
      },
      handlers,
    );
  }

  inputReply(value: string) {
    this.send('stdin', 'input_reply', { value });
  }

  async interrupt() {
    await this.rest(`/api/kernels/${this.kernelId}/interrupt`, { method: 'POST' });
  }

  async restart() {
    this.setStatus('restarting');
    this.dropPending();
    await this.rest(`/api/kernels/${this.kernelId}/restart`, { method: 'POST' });
    // The server does not always publish a final status after a restart: ask the kernel directly
    this.send('shell', 'kernel_info_request', {});
  }

  async changeKernel(name: string) {
    this.dropPending();
    await this.start(name);
  }

  /** Stop the kernel of this notebook */
  async shutdown() {
    this.dispose();

    if (this.sessionId) await this.rest('/api/sessions/' + this.sessionId, { method: 'DELETE' }).catch(() => undefined);

    this.setStatus('disconnected');
  }

  /** Close the connection; the kernel keeps running (state is kept for the next visit) */
  dispose() {
    this.disposed = true;
    clearTimeout(this.reconnectTimer);

    const ws = this.ws;

    this.ws = null;
    ws?.close();
    this.dropPending();
  }
}
