'use client';
import { Cpu, NotebookPen, Play, Plus, Power, RefreshCw, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useAction, useApp } from '@/lib/app-context';
import { ago } from '@/lib/format';
import { emptyNotebook } from '@/lib/notebook';
import { subscribe } from '@/lib/socket';
import { Empty, Modal, PromptModal, StatusBadge } from '../ui';

interface Session { id: string; path: string; kernel: { id: string; name: string; execution_state: string; last_activity: string } }

/**
 * Notebooks of a project and the project's kernel server (a bare Jupyter server per user and project).
 * Notebooks themselves open in PyLab's own editor in the Code tab.
 */
export function NotebooksTab({ project, onOpenFile }: { project: any; onOpenFile: (p: string) => void }) {
  const { t, lang, user } = useApp();
  const act = useAction();
  const canEdit = ['owner', 'admin', 'editor'].includes(project.myRole) && !project.archived;
  const canRun = !!project.canExecute && !project.archived;
  const [data, setData] = useState<any>(null);
  const [notebooks, setNotebooks] = useState<string[] | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [res, setRes] = useState({ cpu: project.resources?.cpu || 1, memoryMb: project.resources?.memoryMb || 2048, gpus: project.resources?.gpus || 0 });
  const [maxGpus, setMaxGpus] = useState(0);
  useEffect(() => { api.get('/me/quota').then((q) => setMaxGpus(q.gpus || 0)).catch(() => undefined); }, []);
  const [logs, setLogs] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);

  const mine = data?.mine;
  const running = mine?.status === 'running';

  const load = useCallback(() => {
    if (!user) return;
    api.get(`/workspaces?projectId=${project.id}`).then(setData).catch(() => setData({ workspaces: [], mine: null }));
  }, [project.id, user]);

  const loadNotebooks = useCallback(() => {
    api.get(`/projects/${project.id}/files/all`).then((all: string[]) => setNotebooks(all.filter((p) => p.endsWith('.ipynb')).sort())).catch(() => setNotebooks([]));
  }, [project.id]);

  const loadSessions = useCallback(async () => {
    if (!running || !mine?.id) { setSessions([]); return; }
    try {
      const r = await fetch(`/jupyter/${mine.id}/api/sessions`, { credentials: 'include' });
      setSessions(r.ok ? await r.json() : []);
    } catch { setSessions([]); }
  }, [running, mine?.id]);

  useEffect(() => {
    load();
    loadNotebooks();
    const i = setInterval(load, 5000);
    return () => clearInterval(i);
  }, [load, loadNotebooks]);

  useEffect(() => { loadSessions(); const i = setInterval(loadSessions, 5000); return () => clearInterval(i); }, [loadSessions]);

  useEffect(() => {
    if (!mine?.id) return;
    return subscribe('ws:' + mine.id, { workspace: () => load() });
  }, [mine?.id, load]);

  const start = async () => {
    setBusy(true);
    await act(() => api.post('/workspaces', { projectId: project.id, ...res }));
    setBusy(false);
    load();
  };
  const stop = async () => {
    if (!mine) return;
    await act(() => api.post(`/workspaces/${mine.id}/stop`));
    load();
  };
  const showLogs = async () => {
    if (!mine) return;
    const r = await act(() => api.get(`/workspaces/${mine.id}/logs`));
    if (r) setLogs(r.log || t('(empty)'));
  };
  const shutdownKernel = async (s: Session) => {
    await fetch(`/jupyter/${mine.id}/api/sessions/${s.id}`, { method: 'DELETE', credentials: 'include' });
    loadSessions();
  };
  const create = async (name: string) => {
    setCreating(false);
    let path = name.trim().replace(/^\/+/, '');
    if (!path) return;
    if (!path.endsWith('.ipynb')) path += '.ipynb';
    if (notebooks?.includes(path)) { onOpenFile(path); return; }
    if (await act(() => api.put(`/projects/${project.id}/files/content`, { path, content: emptyNotebook() }))) onOpenFile(path);
  };

  const sessionFor = (p: string) => sessions.find((s) => s.path === p);

  return (
    <div className="grid c3">
      <div className="card" style={{ gridColumn: 'span 2' }}>
        <div className="card-head">
          <h3><NotebookPen size={14} /> {t('Notebooks in this project')}</h3>
          <span className="grow" />
          <button className="btn sm ghost icon" title={t('Refresh')} onClick={() => { loadNotebooks(); loadSessions(); }}><RefreshCw size={13} /></button>
          {canEdit && <button className="btn sm primary" onClick={() => setCreating(true)}><Plus size={13} /> {t('New notebook')}</button>}
        </div>
        {notebooks === null ? <div className="card-body"><span className="spinner" /></div> : notebooks.length ? (
          <div className="list">
            {notebooks.map((n) => {
              const s = sessionFor(n);
              return (
                <a key={n} className="list-item" style={{ cursor: 'pointer' }} onClick={() => onOpenFile(n)}>
                  <NotebookPen size={16} color="#f97316" />
                  <span className="grow mono small ellipsis">{n}</span>
                  {s && (
                    <span className="badge" title={t('A kernel is running for this notebook')}>
                      <span className={`dot ${s.kernel.execution_state === 'busy' ? 'warn pulse' : 'ok'}`} /> {s.kernel.execution_state === 'busy' ? t('Busy') : t('Idle')}
                    </span>
                  )}
                  <span className="muted small">{t('Open')}</span>
                </a>
              );
            })}
          </div>
        ) : (
          <Empty icon={<NotebookPen size={32} />} title={t('No notebooks yet')}>
            {canEdit && <button className="btn primary" onClick={() => setCreating(true)}><Plus size={14} /> {t('New notebook')}</button>}
          </Empty>
        )}
      </div>

      <div className="card">
        <div className="card-head"><h3><Cpu size={14} /> {t('Kernel server')}</h3></div>
        <div className="card-body">
          {!user ? (
            <p className="muted small">{t('Log in to run notebooks.')}</p>
          ) : !canRun ? (
            <div className="alert warn">{t('You do not have permission to execute code in this project. You can still view notebooks.')}</div>
          ) : mine?.status === 'starting' ? (
            <div className="row"><span className="spinner" /> <span className="grow">{t('Starting the kernel server…')}</span><button className="btn sm" onClick={stop}>{t('Cancel')}</button></div>
          ) : running ? (
            <>
              <div className="row mb-s">
                <StatusBadge status="running" />
                <span className="small muted grow">{mine.cpu} CPU · {mine.memoryMb} MB{mine.gpus ? ` · ${mine.gpus} GPU` : ''} · {t('started {t}', { t: ago(mine.startedAt, lang) })}</span>
              </div>
              <div className="small muted mb-s">{t('Running kernels')}</div>
              {sessions.length ? (
                <div className="list" style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
                  {sessions.map((s) => (
                    <div key={s.id} className="list-item">
                      <span className={`dot ${s.kernel.execution_state === 'busy' ? 'warn pulse' : 'ok'}`} />
                      <a className="grow mono small ellipsis" style={{ cursor: 'pointer' }} onClick={() => onOpenFile(s.path)}>{s.path}</a>
                      <button className="btn sm ghost icon" title={t('Stop kernel')} onClick={() => shutdownKernel(s)}><X size={13} /></button>
                    </div>
                  ))}
                </div>
              ) : <p className="muted small">{t('No kernels running. Open a notebook and run a cell.')}</p>}
              <div className="row mt">
                <button className="btn sm danger" onClick={stop}><Power size={13} /> {t('Stop server')}</button>
                <button className="btn sm ghost" onClick={showLogs}>{t('Log')}</button>
              </div>
            </>
          ) : (
            <>
              <p className="muted small">{t('The kernel server starts automatically when you run a cell. You can also start it here with custom resources.')}</p>
              {mine?.status === 'error' && (
                <div className="alert err small">{t('The last start failed.')} <a style={{ cursor: 'pointer' }} onClick={showLogs}>{t('Show log')}</a></div>
              )}
              <div className="row wrap" style={{ alignItems: 'flex-end' }}>
                <div className="field" style={{ width: 90, marginBottom: 0 }}><label>{t('CPUs')}</label><input type="number" min={0.5} step={0.5} value={res.cpu} onChange={(e) => setRes({ ...res, cpu: Number(e.target.value) })} /></div>
                <div className="field" style={{ width: 120, marginBottom: 0 }}><label>{t('Memory (MB)')}</label><input type="number" min={512} step={512} value={res.memoryMb} onChange={(e) => setRes({ ...res, memoryMb: Number(e.target.value) })} /></div>
                {maxGpus > 0 && <div className="field" style={{ width: 80, marginBottom: 0 }}><label>{t('GPUs')}</label><input type="number" min={0} max={maxGpus} step={1} value={res.gpus} onChange={(e) => setRes({ ...res, gpus: Math.max(0, Math.round(Number(e.target.value))) })} /></div>}
                <button className="btn primary sm" onClick={start} disabled={busy}><Play size={13} /> {busy ? t('Starting…') : t('Start')}</button>
              </div>
              <p className="muted small mt">{t('Idle servers are stopped automatically. Use batch jobs for computations that must continue after you leave.')}</p>
            </>
          )}
        </div>
      </div>

      {creating && <PromptModal title={t('New notebook')} label={t('File name')} initial="notebook.ipynb" onSubmit={create} onClose={() => setCreating(false)} submitLabel={t('Create')} />}
      {logs !== null && <Modal title={t('Kernel server log')} onClose={() => setLogs(null)} size="lg"><pre style={{ maxHeight: 500 }}>{logs}</pre></Modal>}
    </div>
  );
}
