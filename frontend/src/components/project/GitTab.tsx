'use client';

import {
  ArrowDownToLine,
  ArrowUpFromLine,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  History,
  Plus,
  RefreshCw,
  Trash2,
  Undo2,
  Globe,
  GitPullRequest,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, q } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useAction, useApp } from '@/lib/app-context';
import { ago } from '@/lib/format';
import { DiffView } from '../DiffView';
import { Card, Empty, Modal, PromptModal, Tabs } from '@/components/ui';
import { PullsTab } from './PullsTab';

const STATUS_LABEL: Record<string, string> = {
  M: 'modified',
  A: 'added',
  D: 'deleted',
  R: 'renamed',
  '?': 'untracked',
  U: 'conflict',
};

export type GitSection = 'changes' | 'history' | 'branches' | 'remotes' | 'pulls';

export function GitTab({
  project,
  onChanged,
  initialSection,
  initialPr,
}: {
  project: any;
  onChanged?: () => void;
  initialSection?: GitSection;
  initialPr?: number | null;
}) {
  const { t } = useApp();
  const act = useAction();
  const pid = project.id;
  const canEdit = ['owner', 'admin', 'editor'].includes(project.myRole) && !project.archived;
  const isAdmin = ['owner', 'admin'].includes(project.myRole);
  const [tab, setTab] = useState<GitSection>(initialSection || 'changes');
  const [status, setStatus] = useState<any>(null);

  const loadStatus = useCallback(
    () =>
      api
        .get(`/projects/${pid}/git/status`)
        .then(setStatus)
        .catch(() => setStatus({ initialized: false })),
    [pid],
  );

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  if (!status)
    return (
      <div className="center">
        <span className="spinner" />
      </div>
    );

  if (!status.initialized) {
    return (
      <div className="card">
        <Empty icon={<GitBranch size={36} />} title={t('Version control is not enabled')}>
          <p>
            {t(
              'Initialize a Git repository to commit changes, view history, create branches and collaborate with pull requests.',
            )}
          </p>
          {isAdmin && (
            <button
              className="btn primary"
              onClick={async () => {
                if (await act(() => api.post(`/projects/${pid}/git/init`), t('Repository initialized'))) loadStatus();
              }}
            >
              {t('Initialize repository')}
            </button>
          )}
        </Empty>
      </div>
    );
  }

  return (
    <div>
      <div className="row mb">
        <span className="badge accent">
          <GitBranch size={12} /> {status.branch}
        </span>
        {(status.ahead > 0 || status.behind > 0) && (
          <span className="small muted">
            ↑{status.ahead} ↓{status.behind}
          </span>
        )}
        <span className="grow" />
        <button className="btn sm ghost" onClick={loadStatus}>
          <RefreshCw size={13} /> {t('Refresh')}
        </button>
      </div>
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'changes', label: t('Changes'), icon: <GitCommitHorizontal size={14} />, count: status.files.length },
          { id: 'history', label: t('History'), icon: <History size={14} /> },
          { id: 'branches', label: t('Branches'), icon: <GitBranch size={14} /> },
          ...(canEdit ? [{ id: 'remotes' as const, label: t('Remotes'), icon: <Globe size={14} /> }] : []),
          { id: 'pulls', label: t('Pull requests'), icon: <GitPullRequest size={14} /> },
        ]}
      />
      {tab === 'changes' && (
        <Changes
          pid={pid}
          status={status}
          canEdit={canEdit}
          reload={() => {
            loadStatus();
            onChanged?.();
          }}
        />
      )}
      {tab === 'history' && <HistoryView pid={pid} branch={status.branch} />}
      {tab === 'branches' && (
        <Branches
          pid={pid}
          canEdit={canEdit}
          isAdmin={isAdmin}
          defaultBranch={project.defaultBranch}
          reload={() => {
            loadStatus();
            onChanged?.();
          }}
        />
      )}
      {tab === 'remotes' && <Remotes pid={pid} branch={status.branch} isAdmin={isAdmin} reload={loadStatus} />}
      {tab === 'pulls' && <PullsTab project={project} initialPr={initialPr} />}
    </div>
  );
}

function Changes({ pid, status, canEdit, reload }: { pid: string; status: any; canEdit: boolean; reload: () => void }) {
  const { t } = useApp();
  const act = useAction();
  const [message, setMessage] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set(status.files.map((file: any) => file.path)));
  const [diff, setDiff] = useState('');

  useEffect(() => {
    setSelected(new Set(status.files.map((file: any) => file.path)));
  }, [status]);
  useEffect(() => {
    api
      .get(`/projects/${pid}/git/diff`)
      .then((r) => setDiff(r.diff))
      .catch(() => setDiff(''));
  }, [pid, status]);

  const commit = async () => {
    const paths = selected.size === status.files.length ? undefined : [...selected];

    if (await act(() => api.post(`/projects/${pid}/git/commit`, { message, paths }), t('Changes committed'))) {
      setMessage('');
      reload();
    }
  };

  if (!status.files.length)
    return (
      <div className="card">
        <Empty icon={<GitCommitHorizontal size={36} />} title={t('Working tree clean')}>
          <p>{t('There are no uncommitted changes.')}</p>
        </Empty>
      </div>
    );

  return (
    <div className="grid" style={{ gridTemplateColumns: '340px 1fr', alignItems: 'start' }}>
      <Card title={t('Changed files')}>
        <div className="list" style={{ maxHeight: 360, overflow: 'auto' }}>
          {status.files.map((file: any) => {
            const code = file.index !== ' ' && file.index !== '?' ? file.index : file.worktree;

            return (
              <div key={file.path} className="list-item" style={{ padding: '6px 12px' }}>
                {canEdit && (
                  <input
                    type="checkbox"
                    checked={selected.has(file.path)}
                    onChange={(e) => {
                      const s = new Set(selected);

                      e.target.checked ? s.add(file.path) : s.delete(file.path);
                      setSelected(s);
                    }}
                  />
                )}
                <span className="grow mono small ellipsis" title={file.path}>
                  {file.path}
                </span>
                <span className={`badge ${code === 'D' ? 'err' : code === '?' || code === 'A' ? 'ok' : 'warn'}`}>
                  {t(STATUS_LABEL[code] || code)}
                </span>
                {canEdit && (
                  <button
                    className="btn ghost sm icon"
                    title={t('Discard changes')}
                    onClick={async () => {
                      if (
                        confirm(t('Discard changes to {p}?', { p: file.path })) &&
                        (await act(() => api.post(`/projects/${pid}/git/discard`, { path: file.path })))
                      )
                        reload();
                    }}
                  >
                    <Undo2 size={13} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
        {canEdit && (
          <div className="card-body" style={{ borderTop: '1px solid var(--border)' }}>
            <textarea
              rows={3}
              placeholder={t('Commit message')}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              style={{ minHeight: 60 }}
            />
            <button
              className="btn primary mt-s"
              style={{ width: '100%' }}
              disabled={!message.trim() || !selected.size}
              onClick={commit}
            >
              <GitCommitHorizontal size={14} /> {t('Commit {n} file(s)', { n: selected.size })}
            </button>
          </div>
        )}
      </Card>
      <DiffView diff={diff} />
    </div>
  );
}

function HistoryView({ pid, branch }: { pid: string; branch: string }) {
  const { t, lang } = useApp();
  const [log, setLog] = useState<any[] | null>(null);
  const [ref, setRef] = useState(branch);
  const [branches, setBranches] = useState<any[]>([]);
  const [commit, setCommit] = useState<any>(null);

  useEffect(() => {
    api
      .get(`/projects/${pid}/git/branches`)
      .then(setBranches)
      .catch(() => undefined);
  }, [pid]);
  useEffect(() => {
    setLog(null);
    api
      .get(`/projects/${pid}/git/log` + q({ ref, limit: 100 }))
      .then(setLog)
      .catch(() => setLog([]));
  }, [pid, ref]);

  return (
    <Card
      title={t('Commits')}
      actions={
        <>
          <select value={ref} onChange={(e) => setRef(e.target.value)} style={{ height: 28, width: 180 }}>
            {branches.map((branch) => (
              <option key={branch.name} value={branch.name}>
                {branch.name}
              </option>
            ))}
          </select>
        </>
      }
    >
      {!log ? (
        <div className="card-body center">
          <span className="spinner" />
        </div>
      ) : (
        <div className="list">
          {log.map((c) => (
            <a
              key={c.hash}
              className="list-item"
              style={{ cursor: 'pointer' }}
              onClick={async () => setCommit(await api.get(`/projects/${pid}/git/commits/${c.hash}`))}
            >
              <GitCommitHorizontal size={16} className="muted" />
              <div className="grow">
                <div className="title">{c.subject}</div>
                <div className="muted small">
                  {c.author} · {ago(c.date, lang)}
                  {c.parents.length > 1 && ` · ${t('merge')}`}
                </div>
              </div>
              <code>{c.short}</code>
            </a>
          ))}
          {log.length === 0 && <div className="card-body muted">{t('No commits yet.')}</div>}
        </div>
      )}
      {commit && (
        <Modal title={commit.message.split('\n')[0]} onClose={() => setCommit(null)} size="lg">
          <div className="muted small mb">
            <code>{commit.hash.slice(0, 12)}</code> · {commit.author} &lt;{commit.email}&gt; ·{' '}
            {new Date(commit.date).toLocaleString(lang)}
          </div>
          {commit.message.includes('\n') && <pre>{commit.message}</pre>}
          <DiffView diff={commit.diff} />
        </Modal>
      )}
    </Card>
  );
}

function Branches({
  pid,
  canEdit,
  isAdmin,
  defaultBranch,
  reload,
}: {
  pid: string;
  canEdit: boolean;
  isAdmin: boolean;
  defaultBranch: string;
  reload: () => void;
}) {
  const { t, lang } = useApp();
  const act = useAction();
  const { data: list, reload: load } = useApi<any[]>(`/projects/${pid}/git/branches`, { initial: [], fallback: [] });
  const [creating, setCreating] = useState(false);
  const current = list.find((b) => b.current)?.name;

  return (
    <Card
      title={t('Branches')}
      actions={
        <>
          {canEdit && (
            <button className="btn sm primary" onClick={() => setCreating(true)}>
              <Plus size={13} /> {t('New branch')}
            </button>
          )}
        </>
      }
    >
      <div className="list">
        {list.map((b) => (
          <div key={b.name} className="list-item">
            <GitBranch size={15} className="muted" />
            <div className="grow">
              <b>{b.name}</b> {b.current && <span className="badge accent">{t('current')}</span>}{' '}
              {b.name === defaultBranch && <span className="badge">{t('default')}</span>}
              <div className="muted small ellipsis">
                {b.subject} · {ago(b.date, lang)}
              </div>
            </div>
            {canEdit && !b.current && (
              <button
                className="btn sm"
                onClick={async () => {
                  if (
                    await act(() => api.post(`/projects/${pid}/git/checkout`, { name: b.name }), t('Switched branch'))
                  ) {
                    load();
                    reload();
                  }
                }}
              >
                {t('Switch')}
              </button>
            )}
            {canEdit && !b.current && (
              <button
                className="btn sm"
                title={t('Merge into {b}', { b: current })}
                onClick={async () => {
                  if (
                    confirm(t('Merge {a} into {b}?', { a: b.name, b: current })) &&
                    (await act(() => api.post(`/projects/${pid}/git/merge`, { source: b.name }), t('Merged')))
                  ) {
                    load();
                    reload();
                  }
                }}
              >
                <GitMerge size={13} /> {t('Merge')}
              </button>
            )}
            {isAdmin && !b.current && b.name !== defaultBranch && (
              <button
                className="btn sm ghost icon danger"
                onClick={async () => {
                  if (
                    confirm(t('Delete branch {b}?', { b: b.name })) &&
                    (await act(() => api.del(`/projects/${pid}/git/branches/${encodeURIComponent(b.name)}`)))
                  )
                    load();
                }}
              >
                <Trash2 size={13} />
              </button>
            )}
          </div>
        ))}
      </div>
      {creating && (
        <PromptModal
          title={t('New branch')}
          label={t('Branch name (created from the current branch and checked out)')}
          onClose={() => setCreating(false)}
          onSubmit={async (name) => {
            setCreating(false);

            if (
              await act(() => api.post(`/projects/${pid}/git/branches`, { name, checkout: true }), t('Branch created'))
            ) {
              load();
              reload();
            }
          }}
        />
      )}
    </Card>
  );
}

function Remotes({
  pid,
  branch,
  isAdmin,
  reload,
}: {
  pid: string;
  branch: string;
  isAdmin: boolean;
  reload: () => void;
}) {
  const { t } = useApp();
  const act = useAction();
  const { data: list, reload: load } = useApi<any[]>(`/projects/${pid}/git/remotes`, { initial: [], fallback: [] });
  const [f, setF] = useState({ name: 'origin', url: '' });
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);

  const op = async (kind: 'push' | 'pull', remote: string) => {
    setBusy(true);

    const result = await act(
      () => api.post(`/projects/${pid}/git/${kind}`, { remote, branch }),
      kind === 'push' ? t('Pushed') : t('Pulled'),
    );

    setBusy(false);

    if (result) {
      setOutput(result.output || '');
      reload();
    }
  };

  return (
    <Card title={t('Remote repositories')} padded>
      <p className="muted small">
        {t(
          'Connect the project to a Git server on your network (GitLab, Gitea, …) to push and pull. Credentials can be included in the URL; they are hidden in the interface.',
        )}
      </p>
      {list.map((r) => (
        <div key={r.name} className="row mb">
          <b style={{ width: 90 }}>{r.name}</b>
          <code className="grow ellipsis">{r.url}</code>
          <button className="btn sm" disabled={busy} onClick={() => op('pull', r.name)}>
            <ArrowDownToLine size={13} /> {t('Pull')}
          </button>
          <button className="btn sm" disabled={busy} onClick={() => op('push', r.name)}>
            <ArrowUpFromLine size={13} /> {t('Push {b}', { b: branch })}
          </button>
          {isAdmin && (
            <button
              className="btn sm ghost icon danger"
              onClick={async () => {
                if (await act(() => api.del(`/projects/${pid}/git/remotes/${r.name}`))) load();
              }}
            >
              <Trash2 size={13} />
            </button>
          )}
        </div>
      ))}
      {list.length === 0 && <div className="muted small mb">{t('No remotes configured.')}</div>}
      {isAdmin && (
        <div className="row mt">
          <input style={{ width: 120 }} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          <input
            className="grow"
            placeholder="https://user:token@git.example.local/group/repo.git"
            value={f.url}
            onChange={(e) => setF({ ...f, url: e.target.value })}
          />
          <button
            className="btn"
            disabled={!f.url}
            onClick={async () => {
              if (await act(() => api.post(`/projects/${pid}/git/remotes`, f), t('Remote saved'))) {
                setF({ name: 'origin', url: '' });
                load();
              }
            }}
          >
            {t('Add / update')}
          </button>
        </div>
      )}
      {output && <pre className="mt">{output}</pre>}
    </Card>
  );
}
