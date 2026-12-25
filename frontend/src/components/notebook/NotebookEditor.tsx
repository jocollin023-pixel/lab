'use client';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { Prec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { oneDark } from '@codemirror/theme-one-dark';
import CodeMirror, { ReactCodeMirrorRef } from '@uiw/react-codemirror';
import {
  ArrowDown, ArrowUp, ChevronsRight, Code2, Eraser, Play, Plus, Power, RotateCcw, Save, Square, Trash2, Type, Undo2,
} from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-context';
import { KernelClient, KernelSpec, KernelStatus } from '@/lib/kernel';
import { applyOutput, Cell, CellType, newCell, Notebook, parseNotebook, serializeNotebook } from '@/lib/notebook';
import { Markdown } from '../Markdown';
import { Outputs } from './Outputs';

type RunState = 'queued' | 'running';
type Advance = 'stay' | 'next' | 'insert';

interface Props {
  project: any;
  path: string;
  /** notebook JSON as loaded from disk (read once on mount; remount the editor to reload) */
  content: string;
  canEdit: boolean;
  canRun: boolean;
  /** called (debounced) with the serialized notebook after every change */
  onChange: (json: string) => void;
  /** save now with this exact content */
  onSave: (json: string) => void;
}

export function NotebookEditor(props: Props) {
  const { t } = useApp();
  const parsed = useMemo(() => {
    try { return { nb: parseNotebook(props.content) }; } catch (e: any) { return { error: String(e.message) }; }
    // parse once: later prop changes are this editor's own edits echoed back
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!parsed.nb) return <div className="alert err" style={{ margin: 16 }}>{t('This notebook could not be parsed.')} {parsed.error}</div>;
  return <Editor {...props} initial={parsed.nb} />;
}

function Editor({ project, path, initial, canEdit, canRun, onChange, onSave }: Props & { initial: Notebook }) {
  const { t, theme } = useApp();
  const [nb, setNbState] = useState<Notebook>(initial);
  const nbRef = useRef(nb);
  const [activeId, setActiveId] = useState<string | null>(initial.cells[0]?.id ?? null);
  const [editingMd, setEditingMd] = useState<Set<string>>(() => new Set());
  const [running, setRunning] = useState<Record<string, RunState>>({});
  const [inputReq, setInputReq] = useState<{ cellId: string; prompt: string; password: boolean } | null>(null);
  const [focusReq, setFocusReq] = useState<{ id: string; n: number } | null>(null);
  const [deleted, setDeleted] = useState<{ cell: Cell; index: number } | null>(null);
  const changeTimer = useRef<any>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const lastKey = useRef('');

  // ---------- model updates ----------
  const commit = useCallback((next: Notebook) => {
    nbRef.current = next;
    setNbState(next);
    clearTimeout(changeTimer.current);
    changeTimer.current = setTimeout(() => onChange(serializeNotebook(nbRef.current)), 250);
  }, [onChange]);
  const updateCell = useCallback((id: string, fn: (c: Cell) => Cell) => {
    const cur = nbRef.current;
    commit({ ...cur, cells: cur.cells.map((c) => (c.id === id ? fn(c) : c)) });
  }, [commit]);
  useEffect(() => () => clearTimeout(changeTimer.current), []);

  const save = useCallback(() => {
    if (!canEdit) return;
    clearTimeout(changeTimer.current);
    const json = serializeNotebook(nbRef.current);
    onChange(json);
    onSave(json);
  }, [canEdit, onChange, onSave]);

  const focusCell = (id: string) => { setActiveId(id); setFocusReq((f) => ({ id, n: (f?.n || 0) + 1 })); };

  // ---------- kernel ----------
  const [ws, setWs] = useState<any>(null);
  const [kernel, setKernel] = useState<KernelClient | null>(null);
  const [status, setStatus] = useState<KernelStatus>('disconnected');
  const [specs, setSpecs] = useState<KernelSpec[]>([]);
  const [kernelError, setKernelError] = useState('');
  const kernelRef = useRef<KernelClient | null>(null);
  const startPromise = useRef<Promise<KernelClient | null> | null>(null);

  const loadWs = useCallback(async () => {
    const r = await api.get(`/workspaces?projectId=${project.id}`).catch(() => null);
    setWs(r?.mine || null);
    return r?.mine || null;
  }, [project.id]);

  const connect = useCallback(async (w: any): Promise<KernelClient | null> => {
    kernelRef.current?.dispose();
    const k = new KernelClient(w.id, path);
    kernelRef.current = k;
    setKernel(k);
    k.onStatus(setStatus);
    try {
      const sp = await k.kernelSpecs();
      setSpecs(sp.specs);
      const wanted = nbRef.current.metadata?.kernelspec?.name;
      await k.start(sp.specs.some((s) => s.name === wanted) ? wanted : sp.default);
      setKernelError('');
      return k;
    } catch (e: any) {
      setKernelError(String(e.message || e));
      return null;
    }
  }, [path]);

  // Attach to an already running kernel server on open
  useEffect(() => {
    if (!canRun) return;
    let alive = true;
    loadWs().then((w) => { if (alive && w?.status === 'running') connect(w); });
    return () => { alive = false; kernelRef.current?.dispose(); kernelRef.current = null; };
  }, [canRun, loadWs, connect]);

  /** Make sure a kernel is connected: starts the project's kernel server if needed */
  const ensureKernel = useCallback(async (): Promise<KernelClient | null> => {
    const k = kernelRef.current;
    if (k?.connected) return k;
    if (startPromise.current) return startPromise.current;
    const p = (async () => {
      setKernelError('');
      setStatus('starting');
      let w = await loadWs();
      if (!w || !['running', 'starting'].includes(w.status)) {
        try {
          w = await api.post('/workspaces', { projectId: project.id, cpu: project.resources?.cpu, memoryMb: project.resources?.memoryMb });
        } catch (e: any) { setKernelError(e.message); setStatus('disconnected'); return null; }
      }
      const deadline = Date.now() + 180_000;
      while (w && w.status !== 'running' && Date.now() < deadline) {
        if (w.status === 'error' || w.status === 'stopped') { setKernelError(w.message || t('The kernel server failed to start.')); setStatus('disconnected'); return null; }
        await new Promise((r) => setTimeout(r, 1500));
        w = await loadWs();
      }
      if (!w || w.status !== 'running') { setKernelError(t('The kernel server did not start in time.')); setStatus('disconnected'); return null; }
      const c = await connect(w);
      if (!c) return null;
      // wait until the socket is open
      for (let i = 0; i < 50 && !c.connected; i++) await new Promise((r) => setTimeout(r, 100));
      return c.connected ? c : null;
    })();
    startPromise.current = p;
    try { return await p; } finally { startPromise.current = null; }
  }, [loadWs, connect, project, t]);

  // ---------- execution ----------
  const execute = useCallback(async (ids: string[]) => {
    const cells = ids.map((id) => nbRef.current.cells.find((c) => c.id === id)).filter((c): c is Cell => !!c && c.cell_type === 'code' && !!c.source.trim());
    if (!cells.length || !canRun) return;
    setRunning((r) => { const n = { ...r }; cells.forEach((c) => { n[c.id] = 'queued'; }); return n; });
    const k = await ensureKernel();
    if (!k) { setRunning((r) => { const n = { ...r }; cells.forEach((c) => delete n[c.id]); return n; }); return; }
    for (const cell of cells) {
      updateCell(cell.id, (c) => ({ ...c, outputs: [], execution_count: null }));
      const outState = { clearPending: false };
      const finish = () => {
        setRunning((r) => { const n = { ...r }; delete n[cell.id]; return n; });
        setInputReq((q) => (q?.cellId === cell.id ? null : q));
      };
      k.execute(cell.source, {
        onIOPub: (msg) => {
          if (msg.header.msg_type === 'execute_input') {
            setRunning((r) => ({ ...r, [cell.id]: 'running' }));
            updateCell(cell.id, (c) => ({ ...c, execution_count: msg.content.execution_count ?? c.execution_count }));
            return;
          }
          updateCell(cell.id, (c) => ({ ...c, outputs: applyOutput(c.outputs, msg, outState) }));
        },
        onReply: (msg) => {
          updateCell(cell.id, (c) => ({ ...c, execution_count: msg.content.execution_count ?? c.execution_count }));
          if (msg.content.status === 'aborted') finish();
        },
        onInput: (prompt, password) => setInputReq({ cellId: cell.id, prompt, password }),
        onDone: finish,
      });
    }
  }, [canRun, ensureKernel, updateCell]);

  const insertCell = useCallback((index: number, type: CellType = 'code') => {
    if (!canEdit) return null;
    const c = newCell(type);
    const cur = nbRef.current;
    const cells = [...cur.cells];
    cells.splice(index, 0, c);
    commit({ ...cur, cells });
    if (type === 'markdown') setEditingMd((s) => new Set(s).add(c.id));
    focusCell(c.id);
    return c;
  }, [canEdit, commit]);

  const runCell = useCallback((id: string, advance: Advance) => {
    const cells = nbRef.current.cells;
    const i = cells.findIndex((c) => c.id === id);
    if (i < 0) return;
    const cell = cells[i];
    if (cell.cell_type === 'markdown') setEditingMd((s) => { const n = new Set(s); n.delete(id); return n; });
    else if (cell.cell_type === 'code') execute([id]);
    if (advance === 'insert') insertCell(i + 1);
    else if (advance === 'next') {
      if (i + 1 < cells.length) focusCell(cells[i + 1].id);
      else if (canEdit) insertCell(i + 1);
    }
  }, [execute, insertCell, canEdit]);

  const runAll = () => execute(nbRef.current.cells.map((c) => c.id));

  const deleteCell = (id: string) => {
    if (!canEdit) return;
    const cur = nbRef.current;
    const index = cur.cells.findIndex((c) => c.id === id);
    if (index < 0) return;
    setDeleted({ cell: cur.cells[index], index });
    const cells = cur.cells.filter((c) => c.id !== id);
    commit({ ...cur, cells });
    const next = cells[Math.min(index, cells.length - 1)];
    setActiveId(next?.id ?? null);
  };
  const undoDelete = () => {
    if (!deleted) return;
    const cur = nbRef.current;
    const cells = [...cur.cells];
    cells.splice(Math.min(deleted.index, cells.length), 0, deleted.cell);
    commit({ ...cur, cells });
    focusCell(deleted.cell.id);
    setDeleted(null);
  };
  const moveCell = (id: string, dir: -1 | 1) => {
    if (!canEdit) return;
    const cur = nbRef.current;
    const i = cur.cells.findIndex((c) => c.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= cur.cells.length) return;
    const cells = [...cur.cells];
    [cells[i], cells[j]] = [cells[j], cells[i]];
    commit({ ...cur, cells });
  };
  const setType = (id: string, type: CellType) => {
    if (!canEdit) return;
    updateCell(id, (c) => ({ ...c, cell_type: type, outputs: type === 'code' ? c.outputs : [], execution_count: type === 'code' ? c.execution_count : null }));
    if (type === 'markdown') setEditingMd((s) => new Set(s).add(id));
  };
  const clearOutputs = () => {
    const cur = nbRef.current;
    commit({ ...cur, cells: cur.cells.map((c) => (c.cell_type === 'code' ? { ...c, outputs: [], execution_count: null } : c)) });
  };

  const interrupt = () => kernel?.interrupt().catch((e) => setKernelError(e.message));
  const restart = async () => {
    if (!kernel || !confirm(t('Restart the kernel? All variables in memory will be lost.'))) return;
    setRunning({});
    setInputReq(null);
    await kernel.restart().catch((e) => setKernelError(e.message));
  };
  const stopKernel = async () => {
    if (!kernel) return;
    setRunning({});
    setInputReq(null);
    await kernel.shutdown();
    setKernel(null);
    kernelRef.current = null;
  };
  const changeKernel = async (name: string) => {
    if (!kernel) return;
    setRunning({});
    await kernel.changeKernel(name).catch((e) => setKernelError(e.message));
    const s = specs.find((x) => x.name === name);
    if (s && canEdit) {
      const cur = nbRef.current;
      commit({ ...cur, metadata: { ...cur.metadata, kernelspec: { name: s.name, display_name: s.display_name, language: s.language } } });
    }
  };

  // ---------- cell callbacks (stable identity for memoized cells) ----------
  const handlers = useRef<CellHandlers>(null as any);
  handlers.current = {
    select: (id) => setActiveId(id),
    change: (id, src) => updateCell(id, (c) => ({ ...c, source: src })),
    run: runCell,
    save,
    editMarkdown: (id) => { if (!canEdit) return; setEditingMd((s) => new Set(s).add(id)); focusCell(id); },
    navigate: (id, dir) => {
      const cells = nbRef.current.cells;
      const i = cells.findIndex((c) => c.id === id) + dir;
      if (i >= 0 && i < cells.length) focusCell(cells[i].id);
    },
    escape: () => containerRef.current?.focus(),
    move: moveCell,
    remove: deleteCell,
    inputReply: (v) => { kernelRef.current?.inputReply(v); setInputReq(null); },
  };
  const stableHandlers = useMemo<CellHandlers>(() => ({
    select: (...a) => handlers.current.select(...a),
    change: (...a) => handlers.current.change(...a),
    run: (...a) => handlers.current.run(...a),
    save: () => handlers.current.save(),
    editMarkdown: (...a) => handlers.current.editMarkdown(...a),
    navigate: (...a) => handlers.current.navigate(...a),
    escape: () => handlers.current.escape(),
    move: (...a) => handlers.current.move(...a),
    remove: (...a) => handlers.current.remove(...a),
    inputReply: (...a) => handlers.current.inputReply(...a),
  }), []);

  // ---------- command-mode keys (notebook focused, no cell editor focused) ----------
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target !== containerRef.current) return;
    const cells = nbRef.current.cells;
    const i = cells.findIndex((c) => c.id === activeId);
    const id = cells[i]?.id;
    const key = e.key.toLowerCase();
    const double = lastKey.current === key;
    lastKey.current = key;
    if ((e.ctrlKey || e.metaKey) && key === 's') { e.preventDefault(); save(); return; }
    if (e.key === 'Enter' && e.shiftKey && id) { e.preventDefault(); runCell(id, 'next'); return; }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && id) { e.preventDefault(); runCell(id, 'stay'); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Enter' && id) { e.preventDefault(); if (cells[i].cell_type === 'markdown') stableHandlers.editMarkdown(id); else focusCell(id); }
    else if ((e.key === 'ArrowUp' || key === 'k') && i > 0) { e.preventDefault(); setActiveId(cells[i - 1].id); }
    else if ((e.key === 'ArrowDown' || key === 'j') && i < cells.length - 1) { e.preventDefault(); setActiveId(cells[i + 1].id); }
    else if (key === 'a') { e.preventDefault(); insertCell(Math.max(i, 0)); }
    else if (key === 'b') { e.preventDefault(); insertCell(i + 1); }
    else if (key === 'm' && id) setType(id, 'markdown');
    else if (key === 'y' && id) setType(id, 'code');
    else if (key === 'd' && double && id) { deleteCell(id); lastKey.current = ''; }
    else if (key === 'z' && deleted) undoDelete();
    else if (key === 'i' && double) { interrupt(); lastKey.current = ''; }
  };

  // Warn before leaving with a running kernel request or unsaved edits is handled by the code tab; keep the socket tidy
  const anyRunning = Object.keys(running).length > 0;
  const active = nb.cells.find((c) => c.id === activeId) || null;
  const statusLabel: Record<KernelStatus, string> = {
    disconnected: t('No kernel'), connecting: t('Connecting…'), starting: t('Starting kernel…'), idle: t('Idle'),
    busy: t('Busy'), restarting: t('Restarting…'), dead: t('Kernel died'),
  };
  const statusCls = status === 'idle' ? 'ok' : status === 'busy' ? 'warn' : status === 'dead' ? 'err' : status === 'disconnected' ? '' : 'info';

  return (
    <div className="nbe">
      <div className="nbe-toolbar">
        {canEdit && <button className="btn sm ghost icon" title={`${t('Save')} (Ctrl+S)`} onClick={save}><Save size={14} /></button>}
        {canEdit && <span className="nbe-sep" />}
        {canEdit && <button className="btn sm ghost" title={t('Insert code cell below (B)')} onClick={() => insertCell(active ? nb.cells.indexOf(active) + 1 : nb.cells.length)}><Plus size={14} /> {t('Code')}</button>}
        {canEdit && <button className="btn sm ghost" title={t('Insert text cell below')} onClick={() => insertCell(active ? nb.cells.indexOf(active) + 1 : nb.cells.length, 'markdown')}><Plus size={14} /> {t('Text')}</button>}
        {canRun && (
          <>
            <span className="nbe-sep" />
            <button className="btn sm ghost icon" title={`${t('Run cell')} (Shift+Enter)`} disabled={!active} onClick={() => active && runCell(active.id, 'next')}><Play size={14} /></button>
            <button className="btn sm ghost" title={t('Run all cells')} onClick={runAll}><ChevronsRight size={15} /> {t('Run all')}</button>
            <button className="btn sm ghost icon" title={`${t('Interrupt')} (I, I)`} disabled={!kernel || status !== 'busy'} onClick={interrupt}><Square size={13} /></button>
            <button className="btn sm ghost icon" title={t('Restart kernel')} disabled={!kernel} onClick={restart}><RotateCcw size={14} /></button>
          </>
        )}
        <button className="btn sm ghost icon" title={t('Clear all outputs')} onClick={clearOutputs}><Eraser size={14} /></button>
        {canEdit && active && (
          <select className="nbe-type" value={active.cell_type} onChange={(e) => setType(active.id, e.target.value as CellType)} title={t('Cell type (M / Y)')}>
            <option value="code">{t('Code')}</option>
            <option value="markdown">{t('Markdown')}</option>
            <option value="raw">{t('Raw')}</option>
          </select>
        )}
        {deleted && canEdit && <button className="btn sm ghost" onClick={undoDelete} title="Z"><Undo2 size={14} /> {t('Undo delete')}</button>}
        <span className="grow" />
        {canRun && (
          <>
            {kernel && specs.length > 1 && (
              <select className="nbe-type" value={kernel.kernelName} onChange={(e) => changeKernel(e.target.value)} title={t('Kernel')}>
                {specs.map((s) => <option key={s.name} value={s.name}>{s.display_name}</option>)}
              </select>
            )}
            {kernel && specs.length <= 1 && <span className="small muted">{specs[0]?.display_name || kernel.kernelName}</span>}
            <span className={`nbe-status ${statusCls}`} title={kernelError || undefined}><span className={`dot ${statusCls} ${status === 'busy' || status === 'starting' ? 'pulse' : ''}`} />{statusLabel[status]}</span>
            {kernel && status !== 'disconnected'
              ? <button className="btn sm ghost icon" title={t('Stop kernel')} onClick={stopKernel}><Power size={14} /></button>
              : <button className="btn sm" onClick={() => ensureKernel()} disabled={status === 'starting'}><Power size={13} /> {ws?.status === 'running' ? t('Connect') : t('Start kernel')}</button>}
          </>
        )}
      </div>
      {kernelError && <div className="alert err nbe-alert">{kernelError}</div>}
      {!canRun && <div className="nbe-note small muted">{canEdit ? t('You can edit this notebook but not run it.') : t('Read-only notebook.')}</div>}

      <div className="nbe-cells" ref={containerRef} tabIndex={0} onKeyDown={onKeyDown}>
        {nb.cells.map((c, i) => (
          <CellView
            key={c.id}
            cell={c}
            index={i}
            count={nb.cells.length}
            active={c.id === activeId}
            editing={c.cell_type !== 'markdown' || editingMd.has(c.id) || !c.source.trim() && canEdit}
            run={running[c.id]}
            readOnly={!canEdit}
            canRun={canRun}
            dark={theme === 'dark'}
            focusN={focusReq?.id === c.id ? focusReq.n : 0}
            h={stableHandlers}
            input={inputReq?.cellId === c.id ? inputReq : null}
          />
        ))}
        {canEdit && (
          <div className="nbe-add">
            <button className="btn sm ghost" onClick={() => insertCell(nb.cells.length)}><Code2 size={13} /> {t('Code')}</button>
            <button className="btn sm ghost" onClick={() => insertCell(nb.cells.length, 'markdown')}><Type size={13} /> {t('Text')}</button>
          </div>
        )}
        {!nb.cells.length && !canEdit && <div className="muted" style={{ padding: 24 }}>{t('Empty notebook')}</div>}
        {anyRunning && <div className="nbe-spacer" />}
      </div>
    </div>
  );
}

interface CellHandlers {
  select: (id: string) => void;
  change: (id: string, src: string) => void;
  run: (id: string, advance: Advance) => void;
  save: () => void;
  editMarkdown: (id: string) => void;
  navigate: (id: string, dir: -1 | 1) => void;
  escape: () => void;
  move: (id: string, d: -1 | 1) => void;
  remove: (id: string) => void;
  inputReply: (v: string) => void;
}

const CellView = memo(function CellView({
  cell, index, count, active, editing, run, readOnly, canRun, dark, focusN, h, input,
}: {
  cell: Cell; index: number; count: number; active: boolean; editing: boolean; run?: RunState; readOnly: boolean; canRun: boolean; dark: boolean;
  focusN: number; h: CellHandlers; input: { prompt: string; password: boolean } | null;
}) {
  const { t } = useApp();
  const cm = useRef<ReactCodeMirrorRef>(null);
  const [answer, setAnswer] = useState('');

  // Focus requests: the editor's view appears one render after mounting, so retry for a few frames.
  // Rendered markdown has no editor: hand focus to the notebook (command mode) instead.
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
      cell.cell_type === 'code' ? python() : cell.cell_type === 'markdown' ? markdown() : [],
      EditorView.lineWrapping,
      Prec.highest(keymap.of([
        { key: 'Shift-Enter', run: () => { h.run(id, 'next'); return true; } },
        { key: 'Mod-Enter', run: () => { h.run(id, 'stay'); return true; } },
        { key: 'Alt-Enter', run: () => { h.run(id, 'insert'); return true; } },
        { key: 'Mod-s', preventDefault: true, run: () => { h.save(); return true; } },
      ])),
      // High (not highest) precedence: above the default cursor keys, below the autocomplete popup,
      // which keeps Escape and the arrow keys while it is open
      Prec.high(keymap.of([
        { key: 'Escape', run: (v) => { v.contentDOM.blur(); h.escape(); return true; } },
        { key: 'ArrowUp', run: (v) => { if (!atTop(v) || !v.state.selection.main.empty) return false; h.navigate(id, -1); return true; } },
        { key: 'ArrowDown', run: (v) => { if (!atBottom(v) || !v.state.selection.main.empty) return false; h.navigate(id, 1); return true; } },
      ])),
    ];
  }, [cell.id, cell.cell_type, h]);

  const prompt = cell.cell_type !== 'code' ? '' : run === 'running' ? '[*]' : run === 'queued' ? '[ ]' : `[${cell.execution_count ?? ' '}]`;

  return (
    <div className={`nbe-cell ${active ? 'active' : ''} ${run ? 'running' : ''} ${cell.cell_type}`} onMouseDown={() => h.select(cell.id)}>
      <div className="nbe-gutter">
        {cell.cell_type === 'code' && canRun ? (
          <button className="nbe-run" title={t('Run cell')} onClick={() => h.run(cell.id, 'stay')}>
            {run === 'running' ? <span className="spinner" /> : <Play size={12} />}
          </button>
        ) : null}
        <span className={`nbe-prompt ${run ? 'busy' : ''}`}>{prompt}</span>
      </div>
      <div className="nbe-body">
        {editing ? (
          <div className="nbe-src">
            <CodeMirror
              ref={cm}
              value={cell.source}
              theme={dark ? oneDark : 'light'}
              extensions={extensions}
              readOnly={readOnly}
              editable={!readOnly}
              placeholder={cell.cell_type === 'markdown' ? t('Markdown text… (Shift+Enter to render)') : ''}
              onChange={(v) => h.change(cell.id, v)}
              basicSetup={{ lineNumbers: false, foldGutter: false, highlightActiveLine: false, highlightActiveLineGutter: false, autocompletion: true, bracketMatching: true, closeBrackets: true, indentOnInput: true, tabSize: 4 }}
            />
          </div>
        ) : (
          <div className="nbe-md" onDoubleClick={() => h.editMarkdown(cell.id)}>
            <Markdown mentions={false}>{cell.source}</Markdown>
          </div>
        )}
        {cell.cell_type === 'code' && <Outputs outputs={cell.outputs} />}
        {input && (
          <form className="nbe-input" onSubmit={(e) => { e.preventDefault(); h.inputReply(answer); setAnswer(''); }}>
            <span className="mono small">{input.prompt}</span>
            <input autoFocus type={input.password ? 'password' : 'text'} value={answer} onChange={(e) => setAnswer(e.target.value)} />
          </form>
        )}
      </div>
      {!readOnly && (
        <div className="nbe-cell-tools">
          <button className="btn sm ghost icon" title={t('Move up')} disabled={index === 0} onClick={() => h.move(cell.id, -1)}><ArrowUp size={13} /></button>
          <button className="btn sm ghost icon" title={t('Move down')} disabled={index === count - 1} onClick={() => h.move(cell.id, 1)}><ArrowDown size={13} /></button>
          <button className="btn sm ghost icon danger" title={`${t('Delete cell')} (D, D)`} onClick={() => h.remove(cell.id)}><Trash2 size={13} /></button>
        </div>
      )}
    </div>
  );
});
