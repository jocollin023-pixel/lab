'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { api } from './api';
import { collabSocket } from './collab';

/** Client of the project chat (events on the shared /collab socket; older pages over REST) */

export interface ChatUser {
  id: string;
  username: string;
  color: string;
}
export interface ChatMessage {
  id: string;
  projectId: string;
  user: ChatUser & { displayName?: string };
  body: string;
  file: string | null;
  deleted: boolean;
  createdAt: string;
}

const PAGE = 50;
const readKey = (projectId: string) => `pylab.chatRead.${projectId}`;

export class ProjectChat {
  messages: ChatMessage[] = [];
  online: ChatUser[] = [];
  typing: { user: ChatUser; until: number }[] = [];
  you: ChatUser | null = null;
  status: 'connecting' | 'ready' | 'offline' | 'error' = 'connecting';
  error = '';
  hasMore = false;
  unread = 0;
  private open = false;
  private version = 0;
  private listeners = new Set<() => void>();
  private cleanups: (() => void)[] = [];
  private lastTyping = 0;
  private typingTimer: any = null;
  private destroyed = false;

  constructor(readonly projectId: string) {
    const s = collabSocket();

    const on = (ev: string, fn: (d: any) => void) => {
      s.on(ev, fn);
      this.cleanups.push(() => s.off(ev, fn));
    };

    const mine = (d: any) => d?.projectId === this.projectId;

    on('chat:message', (d) => {
      if (!mine(d) || this.messages.some((m) => m.id === d.message.id)) return;

      this.messages = [...this.messages, d.message];
      this.typing = this.typing.filter((x) => x.user.id !== d.message.user.id);

      if (d.message.user.id !== this.you?.id) {
        if (this.open) this.markRead();
        else this.unread++;
      }

      this.emit();
    });
    on('chat:deleted', (d) => {
      if (mine(d)) {
        this.messages = this.messages.map((message) =>
          message.id === d.id ? { ...message, deleted: true, body: '' } : message,
        );
        this.emit();
      }
    });
    on('chat:presence', (d) => {
      if (mine(d)) {
        this.online = d.online;
        this.emit();
      }
    });
    on('chat:typing', (d) => {
      if (!mine(d)) return;

      this.typing = [...this.typing.filter((x) => x.user.id !== d.user.id), { user: d.user, until: Date.now() + 4000 }];
      this.emit();
      clearTimeout(this.typingTimer);
      this.typingTimer = setTimeout(() => {
        this.typing = this.typing.filter((x) => x.until > Date.now());
        this.emit();
      }, 4100);
    });
    on('connect', () => this.join());
    on('disconnect', () => {
      if (this.status === 'ready') {
        this.status = 'offline';
        this.emit();
      }
    });

    if (s.connected) this.join();
  }

  private join() {
    if (this.destroyed) return;

    collabSocket().emit('chat:join', { projectId: this.projectId }, (r: any) => {
      if (this.destroyed) return;

      if (!r || r.error) {
        this.status = 'error';
        this.error = r?.error || 'Chat unavailable';
        this.emit();

        return;
      }

      // merge: keep older pages already loaded, replace the latest page
      const latest: ChatMessage[] = r.messages;
      const firstLatest = latest[0]?.createdAt;
      const older = firstLatest ? this.messages.filter((message) => message.createdAt < firstLatest) : [];

      this.messages = [...older, ...latest];

      if (!older.length) this.hasMore = latest.length >= PAGE;

      this.online = r.online;
      this.you = r.you;
      this.status = 'ready';
      this.error = '';

      const lastRead = localStorage.getItem(readKey(this.projectId));

      this.unread =
        this.open || !lastRead
          ? 0
          : this.messages.filter((message) => message.user.id !== r.you.id && message.createdAt > lastRead).length;

      if (this.open || !lastRead) this.markRead();

      this.emit();
    });
  }

  send(body: string, file?: string | null): Promise<void> {
    return new Promise((resolve, reject) => {
      collabSocket().emit('chat:send', { projectId: this.projectId, body, file: file || null }, (r: any) => {
        if (!r || r.error) return reject(new Error(r?.error || 'Not sent'));

        if (!this.messages.some((m) => m.id === r.message.id)) {
          this.messages = [...this.messages, r.message];
          this.emit();
        }

        this.markRead();
        resolve();
      });
    });
  }

  remove(id: string): Promise<void> {
    return new Promise((resolve, reject) => {
      collabSocket().emit('chat:delete', { projectId: this.projectId, id }, (r: any) =>
        r?.error ? reject(new Error(r.error)) : resolve(),
      );
    });
  }

  /** tell the others "typing…" (at most every 2 s) */
  typingPing() {
    if (Date.now() - this.lastTyping < 2000 || this.status !== 'ready') return;

    this.lastTyping = Date.now();
    collabSocket().emit('chat:typing', { projectId: this.projectId });
  }

  async loadOlder() {
    const first = this.messages[0];

    if (!first) return;

    const older: ChatMessage[] = await api.get(
      `/projects/${this.projectId}/chat?before=${encodeURIComponent(first.createdAt)}`,
    );

    this.messages = [...older.filter((m) => !this.messages.some((message) => message.id === m.id)), ...this.messages];
    this.hasMore = older.length >= PAGE;
    this.emit();
  }

  setOpen(open: boolean) {
    this.open = open;

    if (open) {
      this.unread = 0;
      this.markRead();
    }

    this.emit();
  }

  private markRead() {
    const last = this.messages[this.messages.length - 1]?.createdAt || new Date().toISOString();

    localStorage.setItem(readKey(this.projectId), last);
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn);

    return () => {
      this.listeners.delete(fn);
    };
  }
  get snapshot() {
    return this.version;
  }
  private emit() {
    this.version++;
    this.listeners.forEach((listener) => listener());
  }

  destroy() {
    this.destroyed = true;
    clearTimeout(this.typingTimer);
    collabSocket().emit('chat:leave', { projectId: this.projectId });
    this.cleanups.forEach((cleanup) => cleanup());
    this.listeners.clear();
  }
}

/** The project's chat for as long as the component is mounted (null when the user may not use it) */
export function useProjectChat(projectId: string | null): ProjectChat | null {
  const [chat, setChat] = useState<ProjectChat | null>(null);

  useEffect(() => {
    if (!projectId) return;

    const c = new ProjectChat(projectId);

    setChat(c);

    return () => {
      c.destroy();
      setChat(null);
    };
  }, [projectId]);
  useSyncExternalStore(
    (fn) => (chat ? chat.subscribe(fn) : () => undefined),
    () => (chat ? chat.snapshot : 0),
    () => 0,
  );

  return chat;
}
