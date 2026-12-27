'use client';

import { useSyncExternalStore } from 'react';
import { io, Socket } from 'socket.io-client';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import * as Y from 'yjs';

/**
 * Client side of real-time collaboration (socket.io namespace /collab).
 * One shared connection carries every open document; each CollabDoc owns a Y.Doc and an Awareness (presence).
 * Edits made while offline are kept and merged when the connection comes back.
 */

let sock: Socket | null = null;

/** The shared /collab connection (live documents and project chat) */
export function collabSocket(): Socket {
  if (!sock) {
    const origin = process.env.NEXT_PUBLIC_WS_URL || window.location.origin;

    sock = io(origin + '/collab', { withCredentials: true, transports: ['websocket', 'polling'] });
  }

  return sock;
}

export type CollabStatus = 'connecting' | 'synced' | 'offline' | 'gone' | 'error';

export interface Peer {
  clientId: number;
  id: string;
  name: string;
  color: string;
  /** notebook: the cell this person is in */
  cell?: string | null;
  /** notebook: cells this person is running right now */
  running?: string[];
}

const toBytes = (v: any) => (v instanceof Uint8Array ? v : new Uint8Array(v));

export class CollabDoc {
  readonly doc = new Y.Doc();
  readonly awareness: Awareness;
  key = '';
  kind: 'text' | 'notebook' = 'text';
  readOnly = true;
  status: CollabStatus = 'connecting';
  saveState: 'saved' | 'saving' = 'saved';
  error = '';
  you: { id: string; name: string; color: string } | null = null;
  /** resolves after the first successful sync, rejects if the document cannot be opened */
  readonly ready: Promise<void>;

  private socket: Socket;
  private listeners = new Set<() => void>();
  private kernelListeners = new Set<(k: any) => void>();
  private cleanups: (() => void)[] = [];
  private joined = false;
  private destroyed = false;
  private resolveReady!: () => void;
  private rejectReady!: (e: Error) => void;
  private version = 0;
  /** the server's document history this Y.Doc belongs to (see join) */
  private epoch = '';

  constructor(
    readonly projectId: string,
    readonly path: string,
  ) {
    this.awareness = new Awareness(this.doc);
    this.ready = new Promise((res, rej) => {
      this.resolveReady = res;
      this.rejectReady = rej;
    });
    this.ready.catch(() => undefined);
    this.socket = collabSocket();

    const on = (ev: string, fn: (...a: any[]) => void) => {
      this.socket.on(ev, fn);
      this.cleanups.push(() => this.socket.off(ev, fn));
    };

    on('update', ({ key, update }) => {
      if (key === this.key) Y.applyUpdate(this.doc, toBytes(update), 'remote');
    });
    on('awareness', ({ key, update }) => {
      if (key === this.key) applyAwarenessUpdate(this.awareness, toBytes(update), 'remote');
    });
    on('saved', ({ key }) => {
      if (key === this.key && this.saveState !== 'saved') {
        this.saveState = 'saved';
        this.emit();
      }
    });
    on('gone', ({ key }) => {
      if (key === this.key) {
        this.joined = false;
        this.setStatus('gone');
      }
    });
    on('collab:error', (d) => {
      if (!d?.key || d.key === this.key) {
        this.error = d.message;
        this.emit();
      }
    });
    on('kernel', ({ key, kernel }) => {
      if (key === this.key) this.kernelListeners.forEach((kernelListener) => kernelListener(kernel));
    });
    on('connect', () => this.join());
    on('disconnect', () => {
      this.joined = false;

      if (this.status === 'synced') this.setStatus('offline');
    });

    const onDocUpdate = (update: Uint8Array, origin: any) => {
      if (origin === 'remote' || this.readOnly) return;

      if (this.joined && this.socket.connected) this.socket.emit('update', { key: this.key, update });

      if (this.saveState !== 'saving') {
        this.saveState = 'saving';
        this.emit();
      }
    };

    this.doc.on('update', onDocUpdate);
    this.cleanups.push(() => this.doc.off('update', onDocUpdate));

    const onAwareness = ({ added, updated, removed }: any, origin: any) => {
      if (origin === 'local' && this.joined && this.socket.connected) {
        this.socket.emit('awareness', {
          key: this.key,
          update: encodeAwarenessUpdate(this.awareness, [...added, ...updated, ...removed]),
        });
      }
    };

    this.awareness.on('update', onAwareness);

    const onChange = () => this.emit();

    this.awareness.on('change', onChange);
    this.cleanups.push(() => {
      this.awareness.off('update', onAwareness);
      this.awareness.off('change', onChange);
    });

    if (this.socket.connected) this.join();
  }

  private async join() {
    if (this.destroyed || this.status === 'gone') return;

    const r: any = await new Promise((res) =>
      this.socket.emit('join', { projectId: this.projectId, path: this.path, sv: Y.encodeStateVector(this.doc) }, res),
    );

    if (this.destroyed) {
      if (r?.key) this.socket.emit('leave', { key: r.key });

      return;
    }

    if (!r || r.error) {
      this.error = r?.error || 'Could not open the document';
      this.setStatus('error');
      this.rejectReady(new Error(this.error));

      return;
    }

    const first = !this.key;

    this.key = r.key;
    this.kind = r.kind;
    this.readOnly = r.readOnly;
    this.you = r.you;

    if (this.epoch && r.epoch && r.epoch !== this.epoch) {
      // The server's copy has a different history (it was reloaded from the file without its saved editing
      // state). Merging would add a second copy of the whole text, so take the server's version instead.
      this.resetContent();
      Y.applyUpdate(this.doc, toBytes(r.update), 'remote');
      this.epoch = r.epoch;
      this.joined = true;
      console.warn(
        `[collab] ${this.path}: reloaded from the server; changes not yet saved before the reconnect were dropped`,
      );
    } else {
      Y.applyUpdate(this.doc, toBytes(r.update), 'remote');
      this.epoch = r.epoch || this.epoch;
      this.joined = true;
    }

    // send what the server is missing: edits made while offline (after a reset: our old items, all deleted now,
    // which the server needs before it can accept our next edits)
    if (!this.readOnly) {
      const missing = Y.encodeStateAsUpdate(this.doc, toBytes(r.sv));

      if (missing.length > 2) this.socket.emit('update', { key: this.key, update: missing });
    }

    if (r.awareness) applyAwarenessUpdate(this.awareness, toBytes(r.awareness), 'remote');

    if (first) {
      this.awareness.setLocalStateField('user', {
        name: r.you.name,
        color: r.you.color,
        colorLight: r.you.color + '33',
      });
    } else {
      this.socket.emit('awareness', {
        key: this.key,
        update: encodeAwarenessUpdate(this.awareness, [this.doc.clientID]),
      });
    }

    this.error = '';
    this.setStatus('synced');
    this.resolveReady();
  }

  /** Write the file now (Ctrl+S, before running a script) */
  flush(): Promise<void> {
    if (!this.joined || this.readOnly) return Promise.resolve();

    return new Promise((res) => {
      const t = setTimeout(res, 3000);

      this.socket.emit('flush', { key: this.key }, () => {
        clearTimeout(t);
        res();
      });
    });
  }

  /** Other people with this document open (one entry per person) */
  peers(): Peer[] {
    const byUser = new Map<string, Peer>();

    this.awareness.getStates().forEach((st: any, clientId) => {
      if (clientId === this.doc.clientID || !st?.user?.id) return;

      if (this.you && st.user.id === this.you.id) return;

      const prev = byUser.get(st.user.id);
      const peer: Peer = {
        clientId,
        id: st.user.id,
        name: st.user.name,
        color: st.user.color,
        cell: st.cell ?? prev?.cell ?? null,
        running: [...(prev?.running || []), ...(st.running || [])],
      };

      byUser.set(st.user.id, peer);
    });

    return [...byUser.values()];
  }

  setPresence(field: string, value: any) {
    this.awareness.setLocalStateField(field, value);
  }

  /** subscribe to status / save state / presence changes */
  subscribe(fn: () => void) {
    this.listeners.add(fn);

    return () => {
      this.listeners.delete(fn);
    };
  }

  /** notebook: the shared kernel was started, switched or stopped (null) by someone */
  onKernel(fn: (kernel: any) => void) {
    this.kernelListeners.add(fn);

    return () => {
      this.kernelListeners.delete(fn);
    };
  }

  /** changes whenever anything observable changed (for React) */
  get snapshotVersion() {
    return this.version;
  }

  private setStatus(s: CollabStatus) {
    this.status = s;
    this.emit();
  }

  /** Delete every item of the local document (as a remote change, so editors follow and nothing is sent yet) */
  private resetContent() {
    this.doc.transact(() => {
      const text = this.doc.getText('source');

      if (text.length) text.delete(0, text.length);

      const cells = this.doc.getArray('cells');

      if (cells.length) cells.delete(0, cells.length);
      // 'meta' (kind, notebook metadata) is left: concurrent values of a key resolve to one of them, never two
    }, 'remote');
  }

  private emit() {
    this.version++;
    this.listeners.forEach((listener) => listener());
  }

  destroy() {
    if (this.destroyed) return;

    this.destroyed = true;

    if (this.key) this.socket.emit('leave', { key: this.key });

    this.cleanups.forEach((cleanup) => cleanup());
    this.awareness.destroy();
    this.doc.destroy();
    this.listeners.clear();
    this.kernelListeners.clear();
  }
}

/** React hook: re-render when the document's status, save state or presence changes */
export function useCollab(doc: CollabDoc | null | undefined) {
  useSyncExternalStore(
    (fn) => (doc ? doc.subscribe(fn) : () => undefined),
    () => (doc ? doc.snapshotVersion : 0),
    () => 0,
  );

  return doc;
}
