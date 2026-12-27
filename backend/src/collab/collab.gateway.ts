import { Logger, OnModuleDestroy } from '@nestjs/common';
import { OnGatewayConnection, OnGatewayDisconnect, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { createHash, randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { Namespace, Socket } from 'socket.io';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as Y from 'yjs';
import { AuthService, AuthUser } from '../common/auth';
import { config } from '../config';
import { safeJoin } from '../common/util';
import { ProjectsService, RANK } from '../projects/projects.service';
import { ChatService } from './chat';
import { userColor } from './colors';
import { applyExternal, docContent, DocKind, kindOf, loadContent } from './ydoc';

export { userColor };

const chatRoom = (projectId: string) => 'chat:' + projectId;

const MAX_BYTES = 4 * 1024 * 1024;
const SAVE_DELAY_MS = 800;
const UNLOAD_DELAY_MS = 30_000;
const WATCH_INTERVAL_MS = 1500;
/** Yjs state of documents, kept across unloads and restarts (see load) */
const STATE_DIR = path.join(config.dataDir, 'collab');
const STATE_MAX_AGE_MS = 30 * 24 * 3600_000;

interface Entry {
  key: string;
  projectId: string;
  rel: string;
  file: string;
  kind: DocKind;
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  /** socket id → awareness client ids announced by that socket */
  sockets: Map<string, Set<number>>;
  /** awareness client id → owning socket id */
  owners: Map<number, string>;
  saveTimer: NodeJS.Timeout | null;
  unloadTimer: NodeJS.Timeout | null;
  written: string;
  mtime: number;
  /**
   * Identity of this document's history. Browsers keep their Y.Doc across reconnects; one whose epoch differs
   * from the server's has an unrelated history, and merging it would duplicate the whole text.
   */
  epoch: string;
}

interface Membership {
  key: string;
  canWrite: boolean;
}

const room = (key: string) => 'doc:' + key;

const bytes = (v: any): Uint8Array | null => {
  if (v instanceof Uint8Array) return v;

  if (Buffer.isBuffer(v)) return new Uint8Array(v);

  if (v instanceof ArrayBuffer) return new Uint8Array(v);

  return null;
};

/**
 * Real-time collaboration for project files (socket.io namespace /collab).
 * Each open file is a Yjs document kept in memory while anyone has it open. Edits from editors are merged
 * (CRDT) and relayed to everyone in the room; the server writes the file shortly after the last change.
 * Changes made outside the editor (git, terminal, uploads) are detected and merged into the open document.
 * Viewers receive updates but their edits are ignored. Presence (names, colours, cursors) uses Yjs awareness;
 * the server stamps each state with the real user name so nobody can pose as someone else.
 */
@WebSocketGateway({ namespace: '/collab', cors: { origin: true, credentials: true } })
export class CollabGateway implements OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy {
  @WebSocketServer() ns!: Namespace;
  private log = new Logger('Collab');
  private docs = new Map<string, Entry>();
  private watcher: NodeJS.Timeout;

  /** chat presence: project → user → open sockets */
  private online = new Map<string, Map<string, { count: number; username: string; color: string }>>();

  constructor(
    private auth: AuthService,
    private projects: ProjectsService,
    private chat: ChatService,
  ) {
    this.watcher = setInterval(() => this.watch(), WATCH_INTERVAL_MS);
    this.pruneStates();
  }

  onModuleDestroy() {
    clearInterval(this.watcher);

    for (const e of this.docs.values()) this.persist(e);
  }

  handleConnection(client: Socket) {
    // Handlers are registered right away: a browser sends 'join' as soon as it is connected, and an event that
    // arrives before its handler exists is dropped (the editor then waits forever). Each handler waits for the
    // authentication; events keep their order because they all chain on the same promise.
    client.data.docs = new Map<string, Membership>();
    client.data.chats = new Set<string>();

    const authed: Promise<AuthUser | null> = this.auth
      .resolve(client.handshake.headers as any)
      .catch(() => null)
      .then((user) => {
        if (!user) {
          client.emit('collab:error', { message: 'Login required' });
          client.disconnect(true);

          return null;
        }

        client.data.user = user;

        return user;
      });
    const on = (ev: string, fn: (...args: any[]) => void) =>
      client.on(ev, (...args: any[]) => {
        authed.then((user) => {
          if (user && client.connected) fn(...args);
          else {
            const ack = args[args.length - 1];

            if (typeof ack === 'function') ack({ error: 'Login required' });
          }
        });
      });

    on('join', (msg, ack) =>
      this.join(client, msg)
        .then((r) => ack?.(r))
        .catch((e) => ack?.({ error: String(e?.message || e) })),
    );
    on('leave', (msg) => this.leave(client, String(msg?.key || '')));
    on('update', (msg) => this.onUpdate(client, msg));
    on('awareness', (msg) => this.onAwareness(client, msg));
    on('flush', (msg, ack) => {
      const e = this.docs.get(String(msg?.key || ''));

      if (e && client.data.docs.has(e.key)) this.persist(e);

      ack?.({ ok: true });
    });

    // project chat
    const safe = (fn: (msg: any) => Promise<any>) => (msg: any, ack?: (r: any) => void) =>
      fn(msg)
        .then((r) => ack?.(r))
        .catch((e) => ack?.({ error: String(e?.message || e) }));

    on(
      'chat:join',
      safe((msg) => this.chatJoin(client, String(msg?.projectId || ''))),
    );
    on('chat:leave', (msg) => this.chatLeave(client, String(msg?.projectId || '')));
    on(
      'chat:send',
      safe(async (msg) => {
        const projectId = String(msg?.projectId || '');

        if (!client.data.chats.has(projectId)) throw new Error('Join the chat first');

        const message = await this.chat.send(client.data.user, projectId, msg?.body, msg?.file);

        this.ns.to(chatRoom(projectId)).emit('chat:message', { projectId, message });

        return { message };
      }),
    );
    on(
      'chat:delete',
      safe(async (msg) => {
        const projectId = String(msg?.projectId || '');

        if (!client.data.chats.has(projectId)) throw new Error('Join the chat first');

        const message = await this.chat.remove(client.data.user, projectId, String(msg?.id || ''));

        this.ns.to(chatRoom(projectId)).emit('chat:deleted', { projectId, id: message.id });

        return { ok: true };
      }),
    );
    on('chat:typing', (msg) => {
      const projectId = String(msg?.projectId || '');

      if (!client.data.chats.has(projectId)) return;

      const u: AuthUser = client.data.user;

      client
        .to(chatRoom(projectId))
        .emit('chat:typing', { projectId, user: { id: u.id, username: u.username, color: userColor(u.id) } });
    });
  }

  handleDisconnect(client: Socket) {
    for (const key of [...(client.data.docs?.keys() || [])]) this.leave(client, key);

    for (const projectId of [...(client.data.chats || [])]) this.chatLeave(client, projectId);
  }

  /* ---------------- chat ---------------- */

  private async chatJoin(client: Socket, projectId: string) {
    const user: AuthUser = client.data.user;

    await this.chat.requireChat(user, projectId);

    if (!client.data.chats.has(projectId)) {
      client.data.chats.add(projectId);
      client.join(chatRoom(projectId));

      const users = this.online.get(projectId) || new Map();
      const cur = users.get(user.id);

      users.set(user.id, { count: (cur?.count || 0) + 1, username: user.username, color: userColor(user.id) });
      this.online.set(projectId, users);
      this.chatPresence(projectId);
    }

    return {
      messages: await this.chat.history(projectId),
      online: this.onlineList(projectId),
      you: { id: user.id, username: user.username, color: userColor(user.id) },
    };
  }

  private chatLeave(client: Socket, projectId: string) {
    if (!client.data.chats?.has(projectId)) return;

    client.data.chats.delete(projectId);
    client.leave(chatRoom(projectId));

    const users = this.online.get(projectId);
    const u: AuthUser = client.data.user;
    const cur = users?.get(u.id);

    if (users && cur) {
      if (cur.count <= 1) users.delete(u.id);
      else cur.count--;

      if (!users.size) this.online.delete(projectId);
    }

    this.chatPresence(projectId);
  }

  private onlineList(projectId: string) {
    return [...(this.online.get(projectId)?.entries() || [])].map(([id, u]) => ({
      id,
      username: u.username,
      color: u.color,
    }));
  }

  private chatPresence(projectId: string) {
    this.ns?.to(chatRoom(projectId)).emit('chat:presence', { projectId, online: this.onlineList(projectId) });
  }

  /** Tell everyone with a document open about something (e.g. the notebook's shared kernel changed) */
  notify(projectId: string, rel: string, event: string, data: any) {
    const key = `${projectId}:${rel}`;

    this.ns?.to(room(key)).emit(event, { key, ...data });
  }

  /* ---------------- membership ---------------- */

  private async join(client: Socket, msg: any) {
    const user: AuthUser = client.data.user;
    const projectId = String(msg?.projectId || '');
    const rel = String(msg?.path || '')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '');
    const a = await this.projects.access(user, projectId);
    const key = `${projectId}:${rel}`;

    if (!a.role) throw new Error('Project not found');

    if (!client.connected) throw new Error('Disconnected');

    const canWrite = RANK[a.role] >= RANK.editor && !a.project.archived;
    const file = safeJoin(this.projects.dir(projectId), rel);
    const entry = this.docs.get(key) || this.load(key, projectId, rel, file);

    if (entry.unloadTimer) {
      clearTimeout(entry.unloadTimer);
      entry.unloadTimer = null;
    }

    entry.sockets.set(client.id, entry.sockets.get(client.id) || new Set());
    client.data.docs.set(key, { key, canWrite });
    client.join(room(key));

    const sv = bytes(msg?.sv);
    const states = [...entry.awareness.getStates().keys()];

    return {
      key,
      kind: entry.kind,
      epoch: entry.epoch,
      readOnly: !canWrite,
      update: Y.encodeStateAsUpdate(entry.doc, sv || undefined),
      sv: Y.encodeStateVector(entry.doc),
      awareness: states.length ? awarenessProtocol.encodeAwarenessUpdate(entry.awareness, states) : null,
      you: { id: user.id, name: user.username, color: userColor(user.id) },
    };
  }

  private load(key: string, projectId: string, rel: string, file: string): Entry {
    const st = fs.statSync(file); // throws ENOENT → "file not found" for the client

    if (!st.isFile()) throw new Error('Not a file');

    if (st.size > MAX_BYTES) throw new Error('File is too large for live editing');

    const buf = fs.readFileSync(file);

    if (buf.subarray(0, 8000).includes(0)) throw new Error('Binary files cannot be edited');

    const content = buf.toString('utf8');
    const kind = kindOf(rel);
    const { doc, epoch } = this.restore(key, kind, content);
    const awareness = new awarenessProtocol.Awareness(doc);

    awareness.setLocalState(null); // the server has no presence of its own

    const entry: Entry = {
      key,
      projectId,
      rel,
      file,
      kind,
      doc,
      awareness,
      sockets: new Map(),
      owners: new Map(),
      saveTimer: null,
      unloadTimer: null,
      written: content,
      mtime: st.mtimeMs,
      epoch,
    };

    doc.on('update', (update: Uint8Array, origin: any) => {
      // relay to everyone except the sender; 'reload' (external change) goes to all
      const target =
        typeof origin === 'string' && entry.sockets.has(origin)
          ? this.ns.to(room(key)).except(origin)
          : this.ns.to(room(key));

      target.emit('update', { key, update });

      if (origin !== 'reload' && origin !== 'load') this.scheduleSave(entry);
    });
    this.docs.set(key, entry);

    return entry;
  }

  private leave(client: Socket, key: string) {
    const e = this.docs.get(key);

    client.data.docs?.delete(key);
    client.leave(room(key));

    if (!e) return;

    const ids = [...(e.sockets.get(client.id) || [])];

    e.sockets.delete(client.id);
    ids.forEach((id) => e.owners.delete(id));

    if (ids.length) {
      awarenessProtocol.removeAwarenessStates(e.awareness, ids, 'server');
      this.ns
        .to(room(key))
        .emit('awareness', { key, update: awarenessProtocol.encodeAwarenessUpdate(e.awareness, ids) });
    }

    if (!e.sockets.size && !e.unloadTimer) {
      this.persist(e);
      e.unloadTimer = setTimeout(() => this.unload(e), UNLOAD_DELAY_MS);
    }
  }

  private unload(e: Entry) {
    if (e.sockets.size) return;

    this.persist(e);
    e.awareness.destroy();
    e.doc.destroy();
    this.docs.delete(e.key);
  }

  /* ---------------- sync ---------------- */

  private onUpdate(client: Socket, msg: any) {
    const key = String(msg?.key || '');
    const m: Membership | undefined = client.data.docs?.get(key);
    const e = this.docs.get(key);
    const update = bytes(msg?.update);

    if (!m || !e || !update) return;

    if (!m.canWrite) {
      client.emit('collab:readonly', { key });

      return;
    }

    try {
      Y.applyUpdate(e.doc, update, client.id);
    } catch (error: any) {
      this.log.warn(`bad update for ${key}: ${error.message}`);
    }
  }

  private onAwareness(client: Socket, msg: any) {
    const key = String(msg?.key || '');
    const e = this.docs.get(key);
    const update = bytes(msg?.update);

    if (!e || !update || !client.data.docs?.has(key)) return;

    const user: AuthUser = client.data.user;
    const mine = e.sockets.get(client.id)!;
    let changed: number[] = [];

    const listener = ({ added, updated, removed }: any) => {
      changed = [...added, ...updated, ...removed];
    };

    e.awareness.on('update', listener);

    try {
      // reject states for client ids owned by another socket
      const before = new Map([...e.owners]);

      awarenessProtocol.applyAwarenessUpdate(e.awareness, update, client.id);
      changed = changed.filter((id) => {
        const owner = before.get(id);

        if (owner && owner !== client.id) return false;

        e.owners.set(id, client.id);
        mine.add(id);

        return true;
      });
    } finally {
      e.awareness.off('update', listener);
    }

    if (!changed.length) return;

    // stamp the authenticated identity
    for (const id of changed) {
      const st = e.awareness.getStates().get(id);

      if (st)
        st.user = {
          ...(st.user || {}),
          id: user.id,
          name: user.username,
          color: userColor(user.id),
          colorLight: userColor(user.id) + '33',
        };
    }

    this.ns
      .to(room(key))
      .except(client.id)
      .emit('awareness', { key, update: awarenessProtocol.encodeAwarenessUpdate(e.awareness, changed) });
  }

  /* ---------------- persistence ---------------- */

  private scheduleSave(e: Entry) {
    if (e.saveTimer) clearTimeout(e.saveTimer);

    e.saveTimer = setTimeout(() => this.persist(e), SAVE_DELAY_MS);
  }

  private persist(e: Entry) {
    if (e.saveTimer) {
      clearTimeout(e.saveTimer);
      e.saveTimer = null;
    }

    this.saveState(e);

    let content: string;

    try {
      content = docContent(e.doc, e.kind);
    } catch (err: any) {
      this.log.error(`serialize ${e.key}: ${err.message}`);

      return;
    }

    if (content === e.written) return;

    try {
      fs.mkdirSync(path.dirname(e.file), { recursive: true });

      const tmp = `${e.file}.labx-${process.pid}.tmp`;

      fs.writeFileSync(tmp, content);
      fs.renameSync(tmp, e.file);
      e.written = content;
      e.mtime = fs.statSync(e.file).mtimeMs;
      this.ns.to(room(e.key)).emit('saved', { key: e.key, at: Date.now() });
    } catch (err: any) {
      this.log.error(`write ${e.key}: ${err.message}`);
      this.ns.to(room(e.key)).emit('collab:error', { key: e.key, message: 'Could not save: ' + err.message });
    }
  }

  /* ---------------- saved Yjs state ---------------- */

  private statePath(key: string) {
    return path.join(STATE_DIR, createHash('sha1').update(key).digest('hex') + '.json');
  }

  /**
   * Open a document with the same history as last time, so browsers that kept it open (through an unload,
   * a network drop or an API restart) merge cleanly instead of adding a second copy of the text.
   * Changes made to the file meanwhile are applied on top. Without saved state: a new history (new epoch).
   */
  private restore(key: string, kind: DocKind, content: string): { doc: Y.Doc; epoch: string } {
    try {
      const saved = JSON.parse(fs.readFileSync(this.statePath(key), 'utf8'));

      if (saved?.key === key && typeof saved.epoch === 'string' && typeof saved.state === 'string') {
        const doc = new Y.Doc({ gc: true });

        Y.applyUpdate(doc, Buffer.from(saved.state, 'base64'), 'load');

        if (doc.getMap('meta').get('kind') === kind) {
          if (docContent(doc, kind) !== content) applyExternal(doc, kind, content);

          return { doc, epoch: saved.epoch };
        }

        doc.destroy();
      }
    } catch {
      /* none, unreadable or from another format: start a new history */
    }

    const doc = new Y.Doc({ gc: true });

    loadContent(doc, kind, content);

    return { doc, epoch: randomUUID() };
  }

  private saveState(e: Entry) {
    try {
      fs.mkdirSync(STATE_DIR, { recursive: true });

      const file = this.statePath(e.key);
      const tmp = `${file}.${process.pid}.tmp`;

      fs.writeFileSync(
        tmp,
        JSON.stringify({
          key: e.key,
          epoch: e.epoch,
          state: Buffer.from(Y.encodeStateAsUpdate(e.doc)).toString('base64'),
        }),
      );
      fs.renameSync(tmp, file);
    } catch (error: any) {
      this.log.warn(`could not keep the editing state of ${e.key}: ${error.message}`);
    }
  }

  /** Forget the state of documents nobody opened for a month */
  private pruneStates() {
    try {
      const now = Date.now();

      for (const f of fs.readdirSync(STATE_DIR)) {
        const p = path.join(STATE_DIR, f);

        if (now - fs.statSync(p).mtimeMs > STATE_MAX_AGE_MS) fs.unlinkSync(p);
      }
    } catch {}
  }

  /** Pick up changes made outside the editor */
  private watch() {
    for (const e of this.docs.values()) {
      if (e.saveTimer) continue; // our own write is pending; check again afterwards

      let st: fs.Stats;

      try {
        st = fs.statSync(e.file);
      } catch {
        this.ns.to(room(e.key)).emit('gone', { key: e.key });

        try {
          fs.unlinkSync(this.statePath(e.key));
        } catch {}

        e.sockets.clear();
        this.unloadNow(e);
        continue;
      }

      if (st.mtimeMs === e.mtime) continue;

      e.mtime = st.mtimeMs;

      let content: string;

      try {
        content = fs.readFileSync(e.file, 'utf8');
      } catch {
        continue;
      }

      if (content === e.written) continue;

      try {
        applyExternal(e.doc, e.kind, content);
        e.written = content;
        this.ns.to(room(e.key)).emit('reloaded', { key: e.key });
      } catch (error: any) {
        this.log.warn(`external change to ${e.key} could not be merged: ${error.message}`);
      }
    }
  }

  private unloadNow(e: Entry) {
    if (e.saveTimer) clearTimeout(e.saveTimer);

    if (e.unloadTimer) clearTimeout(e.unloadTimer);

    e.awareness.destroy();
    e.doc.destroy();
    this.docs.delete(e.key);
  }
}
