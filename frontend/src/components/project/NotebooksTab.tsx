'use client';
import { ExternalLink, FileText, NotebookPen, Play, Power, Users } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useAction, useApp } from '@/lib/app-context';
import { ago, dateTime } from '@/lib/format';
import { subscribe } from '@/lib/socket';
import { Empty, Modal, StatusBadge } from '../ui';

export function NotebooksTab({ project, onOpenFile }: { project: any; onOpenFile: (p: string) => void }) {
  const { t, lang, user } = useApp();
  const act = useAction();
  const [data, setData] = useState<any>(null);
  const [notebooks, setNotebooks] = useState<string[]>([]);
  const [joined, setJoined] = useState<any>(null);
  const [res, setRes] = useState({ cpu: project.resources?.cpu || 1, memoryMb: project.resources?.memoryMb || 2048 });
  const [logs, setLogs] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (!user) return;
    api.get(`/workspaces?projectId=${project.id}`).then(setData).catch(() => setData({ workspaces: [], mine: null }));
  }, [project.id, user]);

  useEffect(() => {
    load();
    api.get(`/projects/${project.id}/files/all`).then((all: string[]) => setNotebooks(all.filter((p) => p.endsWith('.ipynb')))).catch(() => undefined);
    const i = setInterval(load, 4000);
    return () => clearInterval(i);
  }, [load, project.id]);

  const mine = data?.mine;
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
  const stop = async (id: string) => {
    await act(() => api.post(`/workspaces/${id}/stop`));
    if (joined?.id === id) setJoined(null);
    load();
  };
  const showLogs = async (id: string) => {
    const r = await act(() => api.get(`/workspaces/${id}/logs`));
    if (r) setLogs(r.log || t('(empty)'));
  };

  if (!user) {
    return <div className="card"><Empty icon={<NotebookPen size={36} />} title={t('Log in to run notebooks')}><NbList notebooks={notebooks} onOpenFile={onOpenFile} /></Empty></div>;
  }

  const active = joined || (mine && mine.status === 'running' ? mine : null);
  if (active?.url) {
    return (
      <div>
        <div className="row mb">
          <StatusBadge status="running" />
          <span className="small muted grow">
            {active.userId === user.id ? t('Your JupyterLab workspace') : t('Shared workspace (real-time collaboration)')} · {active.cpu} CPU · {active.memoryMb} MB · {t('started {t}', { t: ago(active.startedAt, lang) })}
          </span>
          <a className="btn sm" href={active.url} target="_blank" rel="noreferrer"><ExternalLink size={13} /> {t('Open in new tab')}</a>
          {joined && <button className="btn sm" onClick={() => setJoined(null)}>{t('Leave')}</button>}
          {active.userId === user.id && <button className="btn sm danger" onClick={() => stop(active.id)}><Power size={13} /> {t('Stop workspace')}</button>}
        </div>
        <iframe className="jupyter-frame" src={active.url} title="JupyterLab" allow="clipboard-read; clipboard-write" />
      </div>
    );
  }

  const others = (data?.workspaces || []).filter((w: any) => w.userId !== user.id && w.status === 'running');

  return (
    <div className="grid c3">
      <div className="card" style={{ gridColumn: 'span 2' }}>
        <div className="card-head"><h3><NotebookPen size={14} /> {t('JupyterLab workspace')}</h3></div>
        <div className="card-body">
          {!project.canExecute ? (
            <div className="alert warn">{t('You do not have permission to execute code in this project. You can still view notebooks.')}</div>
          ) : mine && ['starting'].includes(mine.status) ? (
            <div className="row"><span className="spinner" /> <span>{t('Starting JupyterLab… this usually takes a few seconds.')}</span>
              {mine.provider === 'slurm' && <span className="muted small">{t('Waiting for the scheduler to allocate a node.')}</span>}
              <span className="grow" /><button className="btn sm" onClick={() => stop(mine.id)}>{t('Cancel')}</button></div>
          ) : (
            <>
              <p className="muted">{t('Launch a full JupyterLab session for this project: notebooks, kernels, debugger, file browser and a terminal. Files are saved directly to the project and stay after the workspace stops.')}</p>
              {mine?.status === 'error' && (
                <div className="alert err">
                  {t('The last workspace failed to start.')} <a style={{ cursor: 'pointer' }} onClick={() => showLogs(mine.id)}>{t('Show log')}</a>
                </div>
              )}
              <div className="row wrap" style={{ alignItems: 'flex-end' }}>
                <div className="field" style={{ width: 120, marginBottom: 0 }}><label>{t('CPUs')}</label><input type="number" min={0.5} step={0.5} value={res.cpu} onChange={(e) => setRes({ ...res, cpu: Number(e.target.value) })} /></div>
                <div className="field" style={{ width: 150, marginBottom: 0 }}><label>{t('Memory (MB)')}</label><input type="number" min={512} step={512} value={res.memoryMb} onChange={(e) => setRes({ ...res, memoryMb: Number(e.target.value) })} /></div>
                <button className="btn primary" onClick={start} disabled={busy}><Play size={15} /> {busy ? t('Starting…') : t('Start JupyterLab')}</button>
                {mine?.id && <button className="btn ghost sm" onClick={() => showLogs(mine.id)}>{t('Last log')}</button>}
              </div>
              <p className="muted small mt">{t('Idle workspaces are stopped automatically. Use batch jobs for computations that must continue after you leave.')}</p>
            </>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-head"><h3><Users size={14} /> {t('Collaborators online')}</h3></div>
        <div className="list">
          {others.length ? others.map((w: any) => (
            <div key={w.id} className="list-item">
              <StatusBadge status={w.status} />
              <div className="grow small">{t('Workspace started {t}', { t: dateTime(w.startedAt, lang) })}</div>
              {project.canExecute && <button className="btn sm" onClick={() => setJoined(w)}>{t('Join')}</button>}
            </div>
          )) : <div className="card-body muted small">{t('Nobody else is running a workspace in this project. Members with execute permission can join each other’s workspaces to edit notebooks together in real time.')}</div>}
        </div>
      </div>

      <div className="card" style={{ gridColumn: 'span 3' }}>
        <div className="card-head"><h3><FileText size={14} /> {t('Notebooks in this project')}</h3></div>
        <NbList notebooks={notebooks} onOpenFile={onOpenFile} />
      </div>

      {logs !== null && <Modal title={t('Workspace log')} onClose={() => setLogs(null)} size="lg"><pre style={{ maxHeight: 500 }}>{logs}</pre></Modal>}
    </div>
  );
}

function NbList({ notebooks, onOpenFile }: { notebooks: string[]; onOpenFile: (p: string) => void }) {
  const { t } = useApp();
  if (!notebooks.length) return <div className="card-body muted small">{t('No notebooks yet. Create one in JupyterLab or with “New file → name.ipynb”.')}</div>;
  return (
    <div className="list">
      {notebooks.map((n) => (
        <a key={n} className="list-item" style={{ cursor: 'pointer' }} onClick={() => onOpenFile(n)}>
          <NotebookPen size={16} color="#f97316" />
          <span className="grow mono small">{n}</span>
          <span className="muted small">{t('View')}</span>
        </a>
      ))}
    </div>
  );
}
