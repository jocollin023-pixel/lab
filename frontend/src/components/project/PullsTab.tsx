'use client';
import { ArrowLeft, Check, GitMerge, GitPullRequest, MessageSquare, Plus, X, XCircle } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useAction, useApp } from '@/lib/app-context';
import { ago } from '@/lib/format';
import { DiffView } from '../DiffView';
import { Markdown, MarkdownEditor } from '../Markdown';
import { Avatar, Empty, Modal, StatusBadge, Tabs } from '../ui';

export function PullsTab({ project, initialPr }: { project: any; initialPr?: number | null }) {
  const { t, lang, user } = useApp();
  const [status, setStatus] = useState('open');
  const [list, setList] = useState<any[] | null>(null);
  const [current, setCurrent] = useState<number | null>(initialPr ?? null);
  const [creating, setCreating] = useState(false);
  const load = useCallback(() => api.get(`/projects/${project.id}/git/pulls?status=${status}`).then(setList).catch(() => setList([])), [project.id, status]);
  useEffect(() => { load(); }, [load]);

  if (current) return <PullDetail project={project} num={current} onBack={() => { setCurrent(null); load(); }} />;

  return (
    <div className="card">
      <div className="card-head">
        <div className="seg">
          {['open', 'merged', 'closed', 'all'].map((s) => <button key={s} className={status === s ? 'active' : ''} onClick={() => setStatus(s)}>{t(s)}</button>)}
        </div>
        <div className="actions">{user && <button className="btn sm primary" onClick={() => setCreating(true)}><Plus size={13} /> {t('New pull request')}</button>}</div>
      </div>
      {!list ? <div className="card-body center"><span className="spinner" /></div> : list.length ? (
        <div className="list">
          {list.map((p) => (
            <a key={p.id} className="list-item" style={{ cursor: 'pointer' }} onClick={() => setCurrent(p.number)}>
              <GitPullRequest size={16} color={p.status === 'open' ? 'var(--ok)' : p.status === 'merged' ? 'var(--accent)' : 'var(--text-3)'} />
              <div className="grow">
                <div className="title">{p.title}</div>
                <div className="muted small">#{p.number} · {p.sourceProjectId ? t('from a fork') + ' · ' : ''}<code>{p.sourceBranch}</code> → <code>{p.targetBranch}</code> · {p.author.username} · {ago(p.createdAt, lang)}</div>
              </div>
              <StatusBadge status={p.status} />
            </a>
          ))}
        </div>
      ) : <Empty icon={<GitPullRequest size={36} />} title={t('No pull requests')}><p>{t('Propose changes from a branch or from your fork and ask for a review.')}</p></Empty>}
      {creating && <NewPull project={project} onClose={() => setCreating(false)} onCreated={(n) => { setCreating(false); setCurrent(n); }} />}
    </div>
  );
}

function NewPull({ project, onClose, onCreated }: { project: any; onClose: () => void; onCreated: (n: number) => void }) {
  const { t } = useApp();
  const act = useAction();
  const [branches, setBranches] = useState<any[]>([]);
  const [forks, setForks] = useState<any[]>([]);
  const [source, setSource] = useState<string>('');
  const [forkBranches, setForkBranches] = useState<any[]>([]);
  const [f, setF] = useState({ title: '', description: '', sourceBranch: '', targetBranch: project.defaultBranch });

  useEffect(() => {
    api.get(`/projects/${project.id}/git/branches`).then(setBranches).catch(() => undefined);
    // Forks of this project that the user can edit
    api.get('/projects').then((ps: any[]) => setForks(ps.filter((p) => p.forkedFromId === project.id && ['owner', 'admin', 'editor'].includes(p.myRole)))).catch(() => undefined);
  }, [project.id]);
  useEffect(() => {
    if (source) api.get(`/projects/${source}/git/branches`).then(setForkBranches).catch(() => setForkBranches([]));
  }, [source]);

  const srcBranches = source ? forkBranches : branches;
  return (
    <Modal title={t('New pull request')} onClose={onClose} size="lg" footer={<><button className="btn" onClick={onClose}>{t('Cancel')}</button><button className="btn primary" disabled={!f.title || !f.sourceBranch} onClick={async () => { const r = await act(() => api.post(`/projects/${project.id}/git/pulls`, { ...f, sourceProjectId: source || undefined })); if (r) onCreated(r.number); }}>{t('Create pull request')}</button></>}>
      <div className="grid c3">
        <div className="field">
          <label>{t('Source')}</label>
          <select value={source} onChange={(e) => { setSource(e.target.value); setF({ ...f, sourceBranch: '' }); }}>
            <option value="">{t('This project')}</option>
            {forks.map((p) => <option key={p.id} value={p.id}>{t('Fork: {n}', { n: p.name })}</option>)}
          </select>
        </div>
        <div className="field">
          <label>{t('From branch')}</label>
          <select value={f.sourceBranch} onChange={(e) => setF({ ...f, sourceBranch: e.target.value })}>
            <option value="">—</option>
            {srcBranches.map((b) => <option key={b.name}>{b.name}</option>)}
          </select>
        </div>
        <div className="field">
          <label>{t('Into branch')}</label>
          <select value={f.targetBranch} onChange={(e) => setF({ ...f, targetBranch: e.target.value })}>
            {branches.map((b) => <option key={b.name}>{b.name}</option>)}
          </select>
        </div>
      </div>
      <div className="field"><label>{t('Title')}</label><input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
      <div className="field"><label>{t('Description')}</label><MarkdownEditor value={f.description} onChange={(v) => setF({ ...f, description: v })} rows={6} /></div>
    </Modal>
  );
}

function PullDetail({ project, num, onBack }: { project: any; num: number; onBack: () => void }) {
  const { t, lang, user } = useApp();
  const act = useAction();
  const [pr, setPr] = useState<any>(null);
  const [tab, setTab] = useState<'conversation' | 'changes' | 'commits'>('conversation');
  const [text, setText] = useState('');
  const load = useCallback(() => api.get(`/projects/${project.id}/git/pulls/${num}`).then(setPr).catch(() => setPr(null)), [project.id, num]);
  useEffect(() => { load(); }, [load]);
  if (!pr) return <div className="center"><span className="spinner" /></div>;
  const isAdmin = ['owner', 'admin'].includes(project.myRole);
  const canReview = ['owner', 'admin', 'editor'].includes(project.myRole);
  const comment = async (kind: string) => {
    if (await act(() => api.post(`/projects/${project.id}/git/pulls/${num}/comments`, { body: text, kind }))) { setText(''); load(); }
  };
  return (
    <div>
      <button className="btn sm ghost mb" onClick={onBack}><ArrowLeft size={14} /> {t('All pull requests')}</button>
      <div className="row mb" style={{ alignItems: 'flex-start' }}>
        <div className="grow">
          <h2 style={{ marginBottom: 4 }}>{pr.title} <span className="muted">#{pr.number}</span></h2>
          <div className="row small muted"><StatusBadge status={pr.status} /> {pr.author.username} {t('wants to merge')} <code>{pr.sourceBranch}</code> {pr.sourceProjectId && `(${t('fork')})`} → <code>{pr.targetBranch}</code></div>
        </div>
        {pr.status === 'open' && isAdmin && <button className="btn primary" onClick={async () => { if (confirm(t('Merge this pull request into {b}?', { b: pr.targetBranch })) && await act(() => api.post(`/projects/${project.id}/git/pulls/${num}/merge`), t('Pull request merged'))) load(); }}><GitMerge size={14} /> {t('Merge')}</button>}
        {pr.status === 'open' && (isAdmin || pr.authorId === user?.id) && <button className="btn" onClick={async () => { if (await act(() => api.post(`/projects/${project.id}/git/pulls/${num}/close`))) load(); }}><XCircle size={14} /> {t('Close')}</button>}
        {pr.status === 'closed' && (isAdmin || pr.authorId === user?.id) && <button className="btn" onClick={async () => { if (await act(() => api.post(`/projects/${project.id}/git/pulls/${num}/close`, { reopen: true }))) load(); }}>{t('Reopen')}</button>}
      </div>
      {pr.error && <div className="alert err">{pr.error}</div>}
      <Tabs value={tab} onChange={setTab} tabs={[
        { id: 'conversation', label: t('Conversation'), icon: <MessageSquare size={14} />, count: pr.comments.length },
        { id: 'changes', label: t('Files changed'), icon: <GitPullRequest size={14} /> },
        { id: 'commits', label: t('Commits'), count: pr.commits.length },
      ]} />
      {tab === 'conversation' && (
        <div className="col" style={{ maxWidth: 900 }}>
          <div className="card card-body">
            <div className="row small mb"><Avatar name={pr.author.username} avatar={pr.author.avatar} /><b>{pr.author.username}</b><span className="muted">{ago(pr.createdAt, lang)}</span></div>
            {pr.description ? <Markdown>{pr.description}</Markdown> : <span className="muted">{t('No description provided.')}</span>}
          </div>
          {pr.comments.map((c: any) => (
            <div key={c.id} className="card card-body" style={c.kind === 'approve' ? { borderColor: 'var(--ok)' } : c.kind === 'request_changes' ? { borderColor: 'var(--err)' } : undefined}>
              <div className="row small mb">
                <Avatar name={c.user.username} avatar={c.user.avatar} /><b>{c.user.username}</b>
                {c.kind === 'approve' && <span className="badge ok"><Check size={11} /> {t('approved')}</span>}
                {c.kind === 'request_changes' && <span className="badge err"><X size={11} /> {t('requested changes')}</span>}
                <span className="muted">{ago(c.createdAt, lang)}</span>
              </div>
              {c.body && <Markdown>{c.body}</Markdown>}
            </div>
          ))}
          {user && (
            <div className="card card-body">
              <MarkdownEditor value={text} onChange={setText} rows={4} />
              <div className="row end mt-s">
                {canReview && pr.status === 'open' && <button className="btn" onClick={() => comment('request_changes')}><X size={13} /> {t('Request changes')}</button>}
                {canReview && pr.status === 'open' && <button className="btn" onClick={() => comment('approve')}><Check size={13} /> {t('Approve')}</button>}
                <button className="btn primary" disabled={!text.trim()} onClick={() => comment('comment')}>{t('Comment')}</button>
              </div>
            </div>
          )}
        </div>
      )}
      {tab === 'changes' && <DiffView diff={pr.diff} />}
      {tab === 'commits' && (
        <div className="card list">
          {pr.commits.map((c: any) => <div key={c.short} className="list-item"><code>{c.short}</code><span className="grow">{c.subject}</span><span className="muted small">{c.author} · {ago(c.date, lang)}</span></div>)}
          {!pr.commits.length && <div className="card-body muted">{t('No commits.')}</div>}
        </div>
      )}
    </div>
  );
}
