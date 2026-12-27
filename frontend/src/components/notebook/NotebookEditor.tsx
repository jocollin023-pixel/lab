'use client';

import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { Prec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { oneDark } from '@codemirror/theme-one-dark';
import CodeMirror, { ReactCodeMirrorRef } from '@uiw/react-codemirror';
import {
  ArrowDown,
  ArrowUp,
  ChevronsRight,
  Code2,
  Eraser,
  Play,
  Plus,
  Power,
  RotateCcw,
  Square,
  Trash2,
  Type,
  Undo2,
  Users,
} from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import type { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-context';
import { sharedTextExtensions } from '@/lib/cm-collab';
import { CollabDoc, Peer, useCollab } from '@/lib/collab';
import { KernelClient, KernelSpec, KernelStatus } from '@/lib/kernel';

interface SharedKernel {
  workspaceId: string;
  sessionId: string;
  kernelId: string;
  kernelName: string;
  hostId: string;
  hostName: string;
}
import { applyOutput, CellType, newCellId } from '@/lib/notebook';
import { pythonCompletion } from '@/lib/py-complete';
import { Markdown } from '../Markdown';
import { applyToView, MarkdownToolbar, shortcut } from '../MarkdownToolbar';
import { Outputs } from './Outputs';
import { Alert } from '@/components/ui';

type RunState = 'queued' | 'running';
type Advance = 'stay' | 'next' | 'insert';

/** What React needs to know about a cell; the source text itself lives in a Y.Text bound to CodeMirror */
interface CellSnap {
  ymap: Y.Map<any>;
  uid: number;
  id: string;
  type: CellType;
  ytext: Y.Text;
  outputs: any[];
  count: number | null;
}

interface PlainCell {
  id: string;
  cell_type: CellType;
  source: string;
  outputs: any[];
  execution_count: number | null;
  metadata: any;
}

const uids = new WeakMap<Y.Map<any>, number>();
let nextUid = 1;

const uidOf = (m: Y.Map<any>) => {
  let u = uids.get(m);

  if (!u) {
    u = nextUid++;
    uids.set(m, u);
  }

  return u;
};

function makeCell(c: Partial<PlainCell> & { cell_type: CellType }): Y.Map<any> {
  const m = new Y.Map<any>();
  const t = new Y.Text();

  if (c.source) t.insert(0, c.source);

  m.set('id', c.id || newCellId());
  m.set('cell_type', c.cell_type);
  m.set('source', t);
  m.set('outputs', c.outputs || []);
  m.set('execution_count', c.execution_count ?? null);
  m.set('metadata', c.metadata || {});

  return m;
}

const plain = (m: Y.Map<any>): PlainCell => ({
  id: m.get('id'),
  cell_type: m.get('cell_type'),
  source: String(m.get('source')?.toString() ?? ''),
  outputs: m.get('outputs') || [],
  execution_count: m.get('execution_count') ?? null,
  metadata: m.get('metadata') || {},
});

/** Live view of the cells array; snapshot objects keep their identity while unchanged (memoized cells skip re-rendering) */
function useCells(arr: Y.Array<Y.Map<any>>): CellSnap[] {
  const cache = useRef(new Map<Y.Map<any>, CellSnap>());
  const snap = useRef<CellSnap[] | null>(null);
  const build = useCallback(() => {
    snap.current = arr.toArray().map((m) => {
      const prev = cache.current.get(m);
      const s: CellSnap = {
        ymap: m,
        uid: uidOf(m),
        id: m.get('id'),
        type: m.get('cell_type') || 'code',
        ytext: m.get('source'),
        outputs: m.get('outputs') || [],
        count: m.get('execution_count') ?? null,
      };

      if (
        prev &&
        prev.id === s.id &&
        prev.type === s.type &&
        prev.ytext === s.ytext &&
        prev.outputs === s.outputs &&
        prev.count === s.count
      )
        return prev;

      cache.current.set(m, s);

      return s;
    });
  }, [arr]);
  const subscribe = useCallback(
    (fn: () => void) => {
      // structure, type, outputs and counts — not keystrokes inside a cell's text
      const handler = (events: Y.YEvent<any>[]) => {
        if (events.some((event) => !(event.target instanceof Y.Text))) {
          build();
          fn();
        }
      };

      arr.observeDeep(handler);

      return () => arr.unobserveDeep(handler);
    },
    [arr, build],
  );

  if (!snap.current) build();

  return useSyncExternalStore(
    subscribe,
    () => snap.current!,
    () => snap.current!,
  );
}

/** Re-render on every change of a Y.Text (rendered markdown follows collaborators' typing) */
function useYText(t: Y.Text, active: boolean) {
  const subscribe = useCallback(
    (fn: () => void) => {
      if (!active) return () => undefined;

      t.observe(fn);

      return () => t.unobserve(fn);
    },
    [t, active],
  );

  return useSyncExternalStore(
    subscribe,
    () => t.toString(),
    () => t.toString(),
  );
}

interface Props {
  project: any;
  path: string;
  collab: CollabDoc;
  canRun: boolean;
}

export function NotebookEditor({ project, path, collab, canRun }: Props) {
  const { t, theme } = useApp();

  useCollab(collab);

  const doc = collab.doc;
  const arr = useMemo(() => doc.getArray<Y.Map<any>>('cells'), [doc]);
  const meta = useMemo(() => doc.getMap<any>('meta'), [doc]);
  const cells = useCells(arr);
  const canEdit = !collab.readOnly && collab.status !== 'gone';
  const peers = collab.peers();

  const [activeId, setActiveId] = useState<string | null>(() => arr.get(0)?.get('id') ?? null);
  const [editingMd, setEditingMd] = useState<Set<string>>(() => new Set());
  const [running, setRunning] = useState<Record<string, RunState>>({});
  const [inputReq, setInputReq] = useState<{ cellId: string; prompt: string; password: boolean } | null>(null);
  const [focusReq, setFocusReq] = useState<{ id: string; n: number } | null>(null);
  const [deleted, setDeleted] = useState<{ cell: PlainCell; index: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const lastKey = useRef('');

  const indexOf = useCallback((id: string) => arr.toArray().findIndex((m) => m.get('id') === id), [arr]);
  const cellById = useCallback((id: string) => arr.toArray().find((m) => m.get('id') === id), [arr]);

  const focusCell = (id: string) => {
    setActiveId(id);
    setFocusReq((f) => ({ id, n: (f?.n || 0) + 1 }));
  };

  // presence: which cell I am in, which cells I am running
  useEffect(() => {
    collab.setPresence('cell', activeId);
  }, [collab, activeId]);
  useEffect(() => {
    collab.setPresence('running', Object.keys(running));
  }, [collab, running]);

  // ---------- kernel ----------
  // One kernel per notebook, shared by everyone: it runs in the kernel server of whoever started it first
  // and everybody connects to it, so variables, imports and execution counts are common to all.
  const [kernel, setKernel] = useState<KernelClient | null>(null);
  const [shared, setShared] = useState<SharedKernel | null>(null);
  const [status, setStatus] = useState<KernelStatus>('disconnected');
  const [specs, setSpecs] = useState<KernelSpec[]>([]);
  const [kernelError, setKernelError] = useState('');
  const kernelRef = useRef<KernelClient | null>(null);
  const startPromise = useRef<Promise<KernelClient | null> | null>(null);
  const kernelApi = `/projects/${project.id}/notebook-kernel`;

  const loadWs = useCallback(async () => {
    const r = await api.get(`/workspaces?projectId=${project.id}`).catch(() => null);

    return r?.mine || null;
  }, [project.id]);

  /** Connect to the notebook's shared kernel (null: there is none any more) */
  const attach = useCallback(
    (info: SharedKernel | null): KernelClient | null => {
      const cur = kernelRef.current;

      if (!info) {
        cur?.dispose();
        kernelRef.current = null;
        setKernel(null);
        setShared(null);
        setStatus('disconnected');
        setRunning({});
        setInputReq(null);

        return null;
      }

      setShared(info);

      if (cur && cur.workspaceId === info.workspaceId && cur.kernelId === info.kernelId) {
        cur.kernelName = info.kernelName;

        if (!cur.connected && cur.status === 'disconnected') cur.attach(info); // the connection had given up

        return cur;
      }

      cur?.dispose();

      const k = new KernelClient(info.workspaceId, path);

      kernelRef.current = k;
      setKernel(k);
      setRunning({});
      setInputReq(null);
      k.onStatus(setStatus);
      k.attach(info);
      k.kernelSpecs()
        .then((sp) => {
          if (kernelRef.current === k) setSpecs(sp.specs);
        })
        .catch(() => undefined);
      setKernelError('');

      return k;
    },
    [path],
  );

  const findShared = useCallback(async (): Promise<SharedKernel | null> => {
    const r = await api.get(`${kernelApi}?path=${encodeURIComponent(path)}`);

    return r?.kernel || null;
  }, [kernelApi, path]);

  useEffect(() => {
    if (!canRun) return;

    let alive = true;

    findShared()
      .then((info) => {
        if (alive && info) attach(info);
      })
      .catch(() => undefined);

    // someone started, switched or stopped the kernel (or its server went away)
    const off = collab.onKernel((info) => {
      if (alive) attach(info);
    });

    return () => {
      alive = false;
      off();
      kernelRef.current?.dispose();
      kernelRef.current = null;
    };
  }, [canRun, findShared, attach, collab]);

  const waitConnected = async (c: KernelClient | null) => {
    for (let i = 0; c && i < 50 && !c.connected; i++) await new Promise((r) => setTimeout(r, 100));

    return c?.connected ? c : null;
  };

  const ensureKernel = useCallback(async (): Promise<KernelClient | null> => {
    const k = kernelRef.current;

    if (k?.connected) return k;

    if (startPromise.current) return startPromise.current;

    const p = (async () => {
      setKernelError('');
      setStatus('starting');

      try {
        // somebody already runs this notebook: join their kernel
        const existing = await findShared();

        if (existing) return await waitConnected(attach(existing));

        // otherwise start it in my own kernel server
        let w = await loadWs();

        if (!w || !['running', 'starting'].includes(w.status)) {
          w = await api.post('/workspaces', {
            projectId: project.id,
            cpu: project.resources?.cpu,
            memoryMb: project.resources?.memoryMb,
            gpus: project.resources?.gpus,
          });
        }

        const deadline = Date.now() + 180_000;

        while (w && w.status !== 'running' && Date.now() < deadline) {
          if (w.status === 'error' || w.status === 'stopped')
            throw new Error(w.message || t('The kernel server failed to start.'));

          await new Promise((r) => setTimeout(r, 1500));
          w = await loadWs();
        }

        if (!w || w.status !== 'running') throw new Error(t('The kernel server did not start in time.'));

        // the server answers with the kernel to use: mine, or one a collaborator started meanwhile
        const r = await api.post(kernelApi, {
          path,
          workspaceId: w.id,
          kernelName: meta.get('metadata')?.kernelspec?.name,
        });

        return await waitConnected(attach(r.kernel));
      } catch (error: any) {
        setKernelError(String(error.message || error));

        if (!kernelRef.current) setStatus('disconnected');

        return null;
      }
    })();

    startPromise.current = p;

    try {
      return await p;
    } finally {
      startPromise.current = null;
    }
  }, [loadWs, findShared, attach, kernelApi, path, meta, project, t]);

  // ---------- execution ----------
  const execute = useCallback(
    async (ids: string[]) => {
      const targets = ids
        .map(cellById)
        .filter((m): m is Y.Map<any> => !!m && m.get('cell_type') === 'code' && !!String(m.get('source')).trim());

      if (!targets.length || !canRun) return;

      const idsOf = targets.map((target) => target.get('id') as string);

      setRunning((r) => {
        const n = { ...r };

        idsOf.forEach((id) => {
          n[id] = 'queued';
        });

        return n;
      });

      const k = await ensureKernel();

      if (!k) {
        setRunning((r) => {
          const n = { ...r };

          idsOf.forEach((id) => delete n[id]);

          return n;
        });

        return;
      }

      for (const m of targets) {
        const id = m.get('id') as string;
        // outputs go into the shared document (throttled) so collaborators see them live
        let outputs: any[] = [];
        let timer: any = null;

        const flush = () => {
          timer = null;

          if (m.doc) m.set('outputs', outputs);
        };

        const schedule = () => {
          if (!timer) timer = setTimeout(flush, 120);
        };

        if (m.doc)
          doc.transact(() => {
            m.set('outputs', []);
            m.set('execution_count', null);
          });

        const outState = { clearPending: false };

        const finish = () => {
          if (timer) {
            clearTimeout(timer);
            flush();
          }

          setRunning((r) => {
            const n = { ...r };

            delete n[id];

            return n;
          });
          setInputReq((q) => (q?.cellId === id ? null : q));
        };

        k.execute(String(m.get('source')), {
          onIOPub: (msg) => {
            if (msg.header.msg_type === 'execute_input') {
              setRunning((r) => ({ ...r, [id]: 'running' }));

              if (m.doc && msg.content.execution_count != null) m.set('execution_count', msg.content.execution_count);

              return;
            }

            const next = applyOutput(outputs, msg, outState);

            if (next !== outputs) {
              outputs = next;
              schedule();
            }
          },
          onReply: (msg) => {
            if (m.doc && msg.content.execution_count != null) m.set('execution_count', msg.content.execution_count);

            if (msg.content.status === 'aborted') finish();
          },
          onInput: (prompt, password) => setInputReq({ cellId: id, prompt, password }),
          onDone: finish,
        });
      }
    },
    [canRun, ensureKernel, doc, cellById],
  );

  const insertCell = useCallback(
    (index: number, type: CellType = 'code') => {
      if (!canEdit) return;

      const m = makeCell({ cell_type: type });
      const id = m.get('id');

      arr.insert(Math.min(Math.max(index, 0), arr.length), [m]);

      if (type === 'markdown') setEditingMd((s) => new Set(s).add(id));

      focusCell(id);
    },
    [canEdit, arr],
  );

  const runCell = useCallback(
    (id: string, advance: Advance) => {
      const i = indexOf(id);

      if (i < 0) return;

      const m = arr.get(i);

      if (m.get('cell_type') === 'markdown')
        setEditingMd((s) => {
          const n = new Set(s);

          n.delete(id);

          return n;
        });
      else if (m.get('cell_type') === 'code') execute([id]);

      if (advance === 'insert') insertCell(i + 1);
      else if (advance === 'next') {
        if (i + 1 < arr.length) focusCell(arr.get(i + 1).get('id'));
        else if (canEdit) insertCell(i + 1);
      }
    },
    [execute, insertCell, canEdit, arr, indexOf],
  );

  const runAll = () => execute(arr.toArray().map((m) => m.get('id')));

  const deleteCell = (id: string) => {
    if (!canEdit) return;

    const index = indexOf(id);

    if (index < 0) return;

    setDeleted({ cell: plain(arr.get(index)), index });
    arr.delete(index, 1);

    const next = arr.get(Math.min(index, arr.length - 1));

    setActiveId(next?.get('id') ?? null);
  };

  const undoDelete = () => {
    if (!deleted || !canEdit) return;

    const id = cellById(deleted.cell.id) ? newCellId() : deleted.cell.id;

    arr.insert(Math.min(deleted.index, arr.length), [makeCell({ ...deleted.cell, id })]);
    focusCell(id);
    setDeleted(null);
  };

  const moveCell = (id: string, dir: -1 | 1) => {
    if (!canEdit) return;

    const i = indexOf(id);
    const j = i + dir;

    if (i < 0 || j < 0 || j >= arr.length) return;

    // Y.Array has no move: re-create the cell at its new place in one transaction
    const copy = plain(arr.get(i));

    doc.transact(() => {
      arr.delete(i, 1);
      arr.insert(j, [makeCell(copy)]);
    });
    focusCell(id);
  };

  const setType = (id: string, type: CellType) => {
    const m = cellById(id);

    if (!canEdit || !m || m.get('cell_type') === type) return;

    doc.transact(() => {
      m.set('cell_type', type);

      if (type !== 'code') {
        m.set('outputs', []);
        m.set('execution_count', null);
      }
    });

    if (type === 'markdown') setEditingMd((s) => new Set(s).add(id));
  };

  const clearOutputs = () => {
    if (!canEdit) return;

    doc.transact(() =>
      arr.forEach((m) => {
        if (m.get('cell_type') === 'code' && ((m.get('outputs') || []).length || m.get('execution_count') != null)) {
          m.set('outputs', []);
          m.set('execution_count', null);
        }
      }),
    );
  };

  const interrupt = () => kernel?.interrupt().catch((e) => setKernelError(e.message));

  const restart = async () => {
    if (
      !kernel ||
      !confirm(t('Restart the kernel? All variables in memory will be lost, for everyone working on this notebook.'))
    )
      return;

    setRunning({});
    setInputReq(null);
    await kernel.restart().catch((e) => setKernelError(e.message));
  };

  const stopKernel = async () => {
    if (!kernel || !confirm(t('Stop the kernel? It is shared: everyone working on this notebook loses its variables.')))
      return;

    await api.del(`${kernelApi}?path=${encodeURIComponent(path)}`).catch((e) => setKernelError(e.message));
    attach(null);
  };

  const changeKernel = async (name: string) => {
    if (!kernel) return;

    setRunning({});

    try {
      const r = await api.put(kernelApi, { path, kernelName: name });

      attach(r.kernel);
    } catch (error: any) {
      setKernelError(error.message);
    }

    const s = specs.find((spec) => spec.name === name);

    if (s && canEdit)
      meta.set('metadata', {
        ...(meta.get('metadata') || {}),
        kernelspec: { name: s.name, display_name: s.display_name, language: s.language },
      });
  };

  // ---------- stable callbacks for memoized cells ----------
  const handlers = useRef<CellHandlers>(null as any);

  handlers.current = {
    select: (id) => setActiveId(id),
    run: runCell,
    save: () => {
      collab.flush();
    },
    editMarkdown: (id) => {
      if (!canEdit) return;

      setEditingMd((s) => new Set(s).add(id));
      focusCell(id);
    },
    navigate: (id, dir) => {
      const i = indexOf(id) + dir;

      if (i >= 0 && i < arr.length) focusCell(arr.get(i).get('id'));
    },
    escape: () => containerRef.current?.focus(),
    move: moveCell,
    remove: deleteCell,
    inputReply: (v) => {
      kernelRef.current?.inputReply(v);
      setInputReq(null);
    },
    codeBefore: (id) => {
      const out: string[] = [];

      for (let i = 0; i < arr.length; i++) {
        const c = arr.get(i);

        if (c.get('id') === id) break;

        if (c.get('cell_type') === 'code') out.push((c.get('source') as Y.Text).toString());
      }

      return out.join('\n');
    },
    projectId: project.id,
    path,
  };

  const h = useMemo<CellHandlers>(
    () => ({
      select: (...a) => handlers.current.select(...a),
      run: (...a) => handlers.current.run(...a),
      save: () => handlers.current.save(),
      editMarkdown: (...a) => handlers.current.editMarkdown(...a),
      navigate: (...a) => handlers.current.navigate(...a),
      escape: () => handlers.current.escape(),
      move: (...a) => handlers.current.move(...a),
      remove: (...a) => handlers.current.remove(...a),
      inputReply: (...a) => handlers.current.inputReply(...a),
      codeBefore: (...a) => handlers.current.codeBefore(...a),
      projectId: project.id,
      path,
    }),
    [project.id, path],
  );

  // ---------- command-mode keys ----------
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target !== containerRef.current) return;

    const i = cells.findIndex((cell) => cell.id === activeId);
    const id = cells[i]?.id;
    const key = e.key.toLowerCase();
    const double = lastKey.current === key;

    lastKey.current = key;

    if ((e.ctrlKey || e.metaKey) && key === 's') {
      e.preventDefault();
      collab.flush();

      return;
    }

    if (e.key === 'Enter' && e.shiftKey && id) {
      e.preventDefault();
      runCell(id, 'next');

      return;
    }

    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && id) {
      e.preventDefault();
      runCell(id, 'stay');

      return;
    }

    if (e.ctrlKey || e.metaKey || e.altKey) return;

    if (e.key === 'Enter' && id) {
      e.preventDefault();

      if (cells[i].type === 'markdown') h.editMarkdown(id);
      else focusCell(id);
    } else if ((e.key === 'ArrowUp' || key === 'k') && i > 0) {
      e.preventDefault();
      setActiveId(cells[i - 1].id);
    } else if ((e.key === 'ArrowDown' || key === 'j') && i < cells.length - 1) {
      e.preventDefault();
      setActiveId(cells[i + 1].id);
    } else if (key === 'a') {
      e.preventDefault();
      insertCell(Math.max(i, 0));
    } else if (key === 'b') {
      e.preventDefault();
      insertCell(i + 1);
    } else if (key === 'm' && id) setType(id, 'markdown');
    else if (key === 'y' && id) setType(id, 'code');
    else if (key === 'd' && double && id) {
      deleteCell(id);
      lastKey.current = '';
    } else if (key === 'z' && deleted) undoDelete();
    else if (key === 'i' && double) {
      interrupt();
      lastKey.current = '';
    }
  };

  // peers by cell (name tags) and cells somebody else is running ([*] in their colour)
  const peersKey = JSON.stringify(peers.map((peer) => [peer.id, peer.cell, peer.running]));
  const peersIn = useMemo(() => {
    const m = new Map<string, Peer[]>();

    peers.forEach((peer) => {
      if (peer.cell) m.set(peer.cell, [...(m.get(peer.cell) || []), peer]);
    });

    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peersKey]);
  const runningBy = useMemo(() => {
    const m = new Map<string, Peer>();

    peers.forEach((peer) => (peer.running || []).forEach((id) => m.set(id, peer)));

    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peersKey]);

  const active = cells.find((cell) => cell.id === activeId) || null;
  const statusLabel: Record<KernelStatus, string> = {
    disconnected: t('No kernel'),
    connecting: t('Connecting…'),
    starting: t('Starting kernel…'),
    idle: t('Idle'),
    busy: t('Busy'),
    restarting: t('Restarting…'),
    dead: t('Kernel died'),
  };
  const statusCls =
    status === 'idle'
      ? 'ok'
      : status === 'busy'
        ? 'warn'
        : status === 'dead'
          ? 'err'
          : status === 'disconnected'
            ? ''
            : 'info';

  return (
    <div className="nbe">
      <div className="nbe-toolbar">
        {canEdit && (
          <button
            className="btn sm ghost"
            title={t('Insert code cell below (B)')}
            onClick={() => insertCell(active ? indexOf(active.id) + 1 : arr.length)}
          >
            <Plus size={14} /> {t('Code')}
          </button>
        )}
        {canEdit && (
          <button
            className="btn sm ghost"
            title={t('Insert text cell below')}
            onClick={() => insertCell(active ? indexOf(active.id) + 1 : arr.length, 'markdown')}
          >
            <Plus size={14} /> {t('Text')}
          </button>
        )}
        {canRun && (
          <>
            {canEdit && <span className="nbe-sep" />}
            <button
              className="btn sm ghost icon"
              title={`${t('Run cell')} (Shift+Enter)`}
              disabled={!active}
              onClick={() => active && runCell(active.id, 'next')}
            >
              <Play size={14} />
            </button>
            <button className="btn sm ghost" title={t('Run all cells')} onClick={runAll}>
              <ChevronsRight size={15} /> {t('Run all')}
            </button>
            <button
              className="btn sm ghost icon"
              title={`${t('Interrupt')} (I, I)`}
              disabled={!kernel || status !== 'busy'}
              onClick={interrupt}
            >
              <Square size={13} />
            </button>
            <button className="btn sm ghost icon" title={t('Restart kernel')} disabled={!kernel} onClick={restart}>
              <RotateCcw size={14} />
            </button>
          </>
        )}
        {canEdit && (
          <button className="btn sm ghost icon" title={t('Clear all outputs')} onClick={clearOutputs}>
            <Eraser size={14} />
          </button>
        )}
        {canEdit && active && (
          <select
            className="nbe-type"
            value={active.type}
            onChange={(e) => setType(active.id, e.target.value as CellType)}
            title={t('Cell type (M / Y)')}
          >
            <option value="code">{t('Code')}</option>
            <option value="markdown">{t('Markdown')}</option>
            <option value="raw">{t('Raw')}</option>
          </select>
        )}
        {deleted && canEdit && (
          <button className="btn sm ghost" onClick={undoDelete} title="Z">
            <Undo2 size={14} /> {t('Undo delete')}
          </button>
        )}
        <span className="grow" />
        {canRun && (
          <>
            {kernel && specs.length > 1 && (
              <select
                className="nbe-type"
                value={kernel.kernelName}
                onChange={(e) => changeKernel(e.target.value)}
                title={t('Kernel')}
              >
                {specs.map((spec) => (
                  <option key={spec.name} value={spec.name}>
                    {spec.display_name}
                  </option>
                ))}
              </select>
            )}
            {kernel && specs.length <= 1 && (
              <span className="small muted">{specs[0]?.display_name || kernel.kernelName}</span>
            )}
            {shared && (
              <span
                className="nbe-host small muted"
                title={t('Everyone working on this notebook uses this kernel: variables and outputs are shared.')}
              >
                <Users size={13} />{' '}
                {shared.hostId === collab.you?.id
                  ? t('Shared kernel · yours')
                  : t('Shared kernel · {name}', { name: shared.hostName })}
              </span>
            )}
            <span className={`nbe-status ${statusCls}`} title={kernelError || undefined}>
              <span className={`dot ${statusCls} ${status === 'busy' || status === 'starting' ? 'pulse' : ''}`} />
              {statusLabel[status]}
            </span>
            {kernel && status !== 'disconnected' ? (
              <button className="btn sm ghost icon" title={t('Stop kernel')} onClick={stopKernel}>
                <Power size={14} />
              </button>
            ) : (
              <button className="btn sm" onClick={() => ensureKernel()} disabled={status === 'starting'}>
                <Power size={13} /> {t('Start kernel')}
              </button>
            )}
          </>
        )}
      </div>
      {kernelError && (
        <Alert kind="err" className="nbe-alert">
          {kernelError}
        </Alert>
      )}

      <div className="nbe-cells" ref={containerRef} tabIndex={0} onKeyDown={onKeyDown}>
        {cells.map((c, i) => (
          <CellView
            key={c.uid}
            cell={c}
            index={i}
            count={cells.length}
            active={c.id === activeId}
            editing={c.type !== 'markdown' || editingMd.has(c.id)}
            run={running[c.id]}
            remoteRun={runningBy.get(c.id) || null}
            here={peersIn.get(c.id) || null}
            readOnly={!canEdit}
            canRun={canRun}
            dark={theme === 'dark'}
            focusN={focusReq?.id === c.id ? focusReq.n : 0}
            h={h}
            awareness={collab.awareness}
            input={inputReq?.cellId === c.id ? inputReq : null}
          />
        ))}
        {canEdit && (
          <div className="nbe-add">
            <button className="btn sm ghost" onClick={() => insertCell(arr.length)}>
              <Code2 size={13} /> {t('Code')}
            </button>
            <button className="btn sm ghost" onClick={() => insertCell(arr.length, 'markdown')}>
              <Type size={13} /> {t('Text')}
            </button>
          </div>
        )}
        {!cells.length && !canEdit && (
          <div className="muted" style={{ padding: 24 }}>
            {t('Empty notebook')}
          </div>
        )}
        {Object.keys(running).length > 0 && <div className="nbe-spacer" />}
      </div>
    </div>
  );
}

interface CellHandlers {
  select: (id: string) => void;
  run: (id: string, advance: Advance) => void;
  save: () => void;
  editMarkdown: (id: string) => void;
  navigate: (id: string, dir: -1 | 1) => void;
  escape: () => void;
  move: (id: string, d: -1 | 1) => void;
  remove: (id: string) => void;
  inputReply: (v: string) => void;
  /** the code of the code cells above this one (for completion) */
  codeBefore: (id: string) => string;
  projectId: string;
  path: string;
}

const CellView = memo(function CellView({
  cell,
  index,
  count,
  active,
  editing,
  run,
  remoteRun,
  here,
  readOnly,
  canRun,
  dark,
  focusN,
  h,
  awareness,
  input,
}: {
  cell: CellSnap;
  index: number;
  count: number;
  active: boolean;
  editing: boolean;
  run?: RunState;
  remoteRun: Peer | null;
  here: Peer[] | null;
  readOnly: boolean;
  canRun: boolean;
  dark: boolean;
  focusN: number;
  h: CellHandlers;
  awareness: Awareness;
  input: { prompt: string; password: boolean } | null;
}) {
  const { t } = useApp();
  const cm = useRef<ReactCodeMirrorRef>(null);
  const [answer, setAnswer] = useState('');
  // a text cell's preview follows the typing while it is edited, and collaborators' typing while it is rendered
  const mdText = useYText(cell.ytext, !editing || cell.type === 'markdown');
  const [mdPreview, setMdPreview] = useState(true);
  const mdEditing = editing && cell.type === 'markdown' && !readOnly;

  useEffect(() => {
    if (!focusN) return;

    let tries = 0;
    let raf = 0;

    const attempt = () => {
      const view = cm.current?.view;

      if (view) {
        view.focus();
        view.dom.scrollIntoView({ block: 'nearest' });
      } else if (!editing) {
        h.escape();
      } else if (tries++ < 20) {
        raf = requestAnimationFrame(attempt);
      }
    };

    attempt();

    return () => cancelAnimationFrame(raf);
  }, [focusN, editing, h]);

  const extensions = useMemo(() => {
    const id = cell.id;
    const atTop = (v: EditorView) => v.state.doc.lineAt(v.state.selection.main.head).number === 1;
    const atBottom = (v: EditorView) => v.state.doc.lineAt(v.state.selection.main.head).number === v.state.doc.lines;

    return [
      cell.type === 'code' ? python() : cell.type === 'markdown' ? markdown() : [],
      // Ctrl+B / I / K / E in text cells, like the toolbar
      cell.type === 'markdown'
        ? keymap.of([
            {
              any: (v, e) => {
                const cmd = shortcut(e);

                if (!cmd) return false;

                applyToView(v, cmd);
                e.preventDefault();

                return true;
              },
            },
          ])
        : [],
      // suggestions from the project's environment, knowing the imports and names of the cells above
      cell.type === 'code' && !readOnly
        ? pythonCompletion({ projectId: h.projectId, path: h.path, before: () => h.codeBefore(id) })
        : [],
      EditorView.lineWrapping,
      // shared text, collaborators' cursors, undo of your own changes only
      sharedTextExtensions,
      yCollab(cell.ytext, awareness, { undoManager: new Y.UndoManager(cell.ytext) }),
      keymap.of(yUndoManagerKeymap),
      Prec.highest(
        keymap.of([
          {
            key: 'Shift-Enter',
            run: () => {
              h.run(id, 'next');

              return true;
            },
          },
          {
            key: 'Mod-Enter',
            run: () => {
              h.run(id, 'stay');

              return true;
            },
          },
          {
            key: 'Alt-Enter',
            run: () => {
              h.run(id, 'insert');

              return true;
            },
          },
          {
            key: 'Mod-s',
            preventDefault: true,
            run: () => {
              h.save();

              return true;
            },
          },
        ]),
      ),
      Prec.high(
        keymap.of([
          {
            key: 'Escape',
            run: (v) => {
              v.contentDOM.blur();
              h.escape();

              return true;
            },
          },
          {
            key: 'ArrowUp',
            run: (v) => {
              if (!atTop(v) || !v.state.selection.main.empty) return false;

              h.navigate(id, -1);

              return true;
            },
          },
          {
            key: 'ArrowDown',
            run: (v) => {
              if (!atBottom(v) || !v.state.selection.main.empty) return false;

              h.navigate(id, 1);

              return true;
            },
          },
        ]),
      ),
    ];
  }, [cell.id, cell.type, cell.ytext, awareness, h, readOnly]);

  // CodeMirror's starting text, taken when the editor is created; afterwards the binding keeps it in step.
  // (A value that changes on every render makes CodeMirror replace its whole text, as a user edit.)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const initialText = useMemo(() => cell.ytext.toString(), [cell.ytext, editing]);

  const busy = run || (remoteRun ? 'running' : undefined);
  const prompt =
    cell.type !== 'code' ? '' : busy === 'running' ? '[*]' : busy === 'queued' ? '[ ]' : `[${cell.count ?? ' '}]`;
  const peerColor = !active && here?.[0] ? here[0].color : undefined;

  return (
    <div
      className={`nbe-cell ${active ? 'active' : ''} ${busy ? 'running' : ''} ${peerColor ? 'peer' : ''} ${cell.type}`}
      onMouseDown={() => h.select(cell.id)}
      style={peerColor ? ({ '--peer': peerColor } as React.CSSProperties) : undefined}
    >
      <div className="nbe-gutter">
        {cell.type === 'code' && canRun ? (
          <button className="nbe-run" title={t('Run cell')} onClick={() => h.run(cell.id, 'stay')}>
            {run === 'running' ? <span className="spinner" /> : <Play size={12} />}
          </button>
        ) : null}
        <span
          className={`nbe-prompt ${busy ? 'busy' : ''}`}
          title={remoteRun && !run ? t('{name} is running this cell', { name: remoteRun.name }) : undefined}
          style={remoteRun && !run ? { color: remoteRun.color } : undefined}
        >
          {prompt}
        </span>
      </div>
      <div className="nbe-body">
        {here && (
          <div className="nbe-peers">
            {here.map((p) => (
              <span key={p.id} className="nbe-peer" style={{ background: p.color }}>
                {p.name}
              </span>
            ))}
          </div>
        )}
        {mdEditing && (
          <MarkdownToolbar
            run={(cmd) => {
              const v = cm.current?.view;

              if (v) applyToView(v, cmd);
            }}
            preview={mdPreview}
            onPreview={() => setMdPreview((p) => !p)}
            onClose={() => h.run(cell.id, 'stay')}
          />
        )}
        {editing ? (
          <div className={mdEditing ? `md-split nb ${mdPreview ? 'with-preview' : ''}` : undefined}>
            <div className="nbe-src">
              <CodeMirror
                ref={cm}
                value={initialText}
                theme={dark ? oneDark : 'light'}
                extensions={extensions}
                readOnly={readOnly}
                editable={!readOnly}
                placeholder={cell.type === 'markdown' ? t('Markdown text… (Shift+Enter to render)') : ''}
                basicSetup={{
                  highlightSpecialChars: false,
                  lineNumbers: false,
                  foldGutter: false,
                  highlightActiveLine: false,
                  highlightActiveLineGutter: false,
                  autocompletion: cell.type !== 'code' || readOnly,
                  bracketMatching: true,
                  closeBrackets: true,
                  indentOnInput: true,
                  tabSize: 4,
                  history: false,
                  historyKeymap: false,
                }}
              />
            </div>
            {mdEditing && mdPreview && (
              <div className="md-preview">
                {mdText.trim() ? (
                  <Markdown mentions={false}>{mdText}</Markdown>
                ) : (
                  <span className="muted small">{t('Nothing to preview')}</span>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="nbe-md" onDoubleClick={() => h.editMarkdown(cell.id)}>
            {mdText.trim() ? (
              <Markdown mentions={false}>{mdText}</Markdown>
            ) : (
              <span className="muted small">{t('Double-click to write text')}</span>
            )}
          </div>
        )}
        {cell.type === 'code' && <Outputs outputs={cell.outputs} />}
        {input && (
          <form
            className="nbe-input"
            onSubmit={(e) => {
              e.preventDefault();
              h.inputReply(answer);
              setAnswer('');
            }}
          >
            <span className="mono small">{input.prompt}</span>
            <input
              autoFocus
              type={input.password ? 'password' : 'text'}
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
            />
          </form>
        )}
      </div>
      {!readOnly && (
        <div className="nbe-cell-tools">
          <button
            className="btn sm ghost icon"
            title={t('Move up')}
            disabled={index === 0}
            onClick={() => h.move(cell.id, -1)}
          >
            <ArrowUp size={13} />
          </button>
          <button
            className="btn sm ghost icon"
            title={t('Move down')}
            disabled={index === count - 1}
            onClick={() => h.move(cell.id, 1)}
          >
            <ArrowDown size={13} />
          </button>
          <button
            className="btn sm ghost icon danger"
            title={`${t('Delete cell')} (D, D)`}
            onClick={() => h.remove(cell.id)}
          >
            <Trash2 size={13} />
          </button>
        </div>
      )}
    </div>
  );
});
