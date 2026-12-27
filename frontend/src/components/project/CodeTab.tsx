'use client';

import {
  Maximize2,
  Minimize2,
  Download,
  FilePlus,
  FolderPlus,
  MessageSquare,
  Play,
  RefreshCw,
  Save,
  Square,
  Upload,
  X,
  Send,
  Check,
  Briefcase,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, q } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useAction, useApp } from '@/lib/app-context';
import { ago } from '@/lib/format';
import { subscribe } from '@/lib/socket';
import { CodeEditor } from '../CodeEditor';
import { Markdown } from '../Markdown';
import { NotebookView } from '../NotebookView';
import { NotebookEditor } from '../notebook/NotebookEditor';
import { emptyNotebook } from '@/lib/notebook';
import { CollabDoc } from '@/lib/collab';
import { LiveStatus } from '../LiveStatus';
import { Alert, Avatar, Empty, Modal, PromptModal } from '@/components/ui';
import { Entry, FileTree, iconFor } from './FileTree';
import { SubmitJobModal } from './JobsTab';

interface OpenFile {
  path: string;
  content: string;
  saved: string;
  mtime?: number;
  binary?: boolean;
  kind: 'text' | 'image' | 'notebook' | 'binary';
  rev?: number;
  /** live (real-time collaborative) editing: the shared document is the source of truth and the server saves it */
  collab?: CollabDoc;
  live?: 'connecting' | 'ready' | 'failed';
  liveError?: string;
}

const IMG = /\.(png|jpe?g|gif|svg|webp)$/i;

export function CodeTab({
  project,
  initialFile,
  onActiveFile,
}: {
  project: any;
  initialFile?: string | null;
  onActiveFile?: (path: string | null) => void;
}) {
  const { t } = useApp();
  const act = useAction();
  const pid = project.id;
  // full screen editing: the editor fills the window (and the screen, when the browser allows it); Esc leaves
  const [full, setFull] = useState(false);

  const enterFull = () => {
    setFull(true);
    document.documentElement.requestFullscreen?.().catch(() => undefined);
  };

  const exitFull = useCallback(() => {
    setFull(false);

    if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!full) return;

    // the browser's own Esc ends its full screen first: leave ours with it
    const onFs = () => {
      if (!document.fullscreenElement) setFull(false);
    };

    // Esc that no editor used (closing suggestions, leaving a notebook cell…) leaves too
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) exitFull();
    };

    document.addEventListener('fullscreenchange', onFs);
    window.addEventListener('keydown', onKey);

    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      window.removeEventListener('keydown', onKey);
    };
  }, [full, exitFull]);

  const canEdit = ['owner', 'admin', 'editor'].includes(project.myRole) && !project.archived;
  const canRun = project.canExecute && !project.archived;
  const [files, setFiles] = useState<OpenFile[]>([]);
  const [active, setActive] = useState<string | null>(null);

  // the page shows it as context in the project chat
  useEffect(() => {
    onActiveFile?.(active);
  }, [active, onActiveFile]);

  const [treeKey, setTreeKey] = useState(0);
  const [prompt, setPrompt] = useState<null | {
    title: string;
    label: string;
    initial?: string;
    submit: (v: string) => void;
  }>(null);
  const [history, setHistory] = useState<string | null>(null);
  const [showComments, setShowComments] = useState(false);
  const [jobFor, setJobFor] = useState<string | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);

  // run state
  const [run, setRun] = useState<{
    id: string;
    path: string;
    exit: number | null;
    out: { stream: string; data: string }[];
  } | null>(null);
  const [args, setArgs] = useState('');
  const [stdin, setStdin] = useState('');
  const [panelH, setPanelH] = useState(220);
  const consoleRef = useRef<HTMLPreElement>(null);

  const cur = files.find((file) => file.path === active) || null;
  const dirty = (f: OpenFile) =>
    f.kind !== 'image' && f.kind !== 'binary' && f.live !== 'ready' && f.live !== 'connecting' && f.content !== f.saved;
  const isLive = (f: OpenFile | null) => !!f && f.live === 'ready' && !!f.collab;

  const open = useCallback(
    async (path: string) => {
      setActive(path);

      if (files.some((file) => file.path === path)) return;

      if (IMG.test(path)) {
        setFiles((fs) => [...fs, { path, content: '', saved: '', kind: 'image' }]);

        return;
      }

      const result = await act(() => api.get(`/projects/${pid}/files/content` + q({ path })));

      if (!result) return;

      const kind = result.binary ? 'binary' : path.endsWith('.ipynb') ? 'notebook' : 'text';
      const collab = kind === 'binary' ? undefined : new CollabDoc(pid, path);
      let added = false;

      setFiles((fs) => {
        if (fs.some((f) => f.path === path)) return fs;

        added = true;

        return [
          ...fs,
          {
            path,
            content: result.content ?? '',
            saved: result.content ?? '',
            mtime: result.mtime,
            kind,
            collab,
            live: collab ? 'connecting' : undefined,
          },
        ];
      });

      if (!collab) return;

      // live editing; if the document cannot be shared (too large, offline server) fall back to save-based editing
      const timeout = new Promise<never>((_, rej) =>
        setTimeout(() => rej(new Error(t('Live editing is not available right now.'))), 10_000),
      );

      try {
        await Promise.race([collab.ready, timeout]);
        setFiles((fs) => fs.map((f) => (f.collab === collab ? { ...f, live: 'ready' } : f)));
      } catch (error: any) {
        collab.destroy();
        setFiles((fs) =>
          fs.map((f) =>
            f.collab === collab ? { ...f, collab: undefined, live: 'failed', liveError: error.message } : f,
          ),
        );
      }

      if (!added) collab.destroy();
    },
    [files, pid, act, t],
  );

  // leave all shared documents when the tab is closed
  const filesRef = useRef(files);

  filesRef.current = files;
  useEffect(() => () => filesRef.current.forEach((f) => f.collab?.destroy()), []);

  useEffect(() => {
    if (initialFile) open(initialFile);
    else if (!files.length) {
      api
        .get(`/projects/${pid}/files`)
        .then((list: Entry[]) => {
          const first =
            list.find((e) => e.name === 'main.py') ||
            list.find((e) => e.name.endsWith('.py')) ||
            list.find((e) => e.name === 'README.md');

          if (first) open(first.path);
        })
        .catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pid, initialFile]);

  const close = (path: string) => {
    const f = files.find((file) => file.path === path);

    if (f && dirty(f) && !confirm(t('Discard unsaved changes to {f}?', { f: path }))) return;

    f?.collab?.destroy();

    const rest = files.filter((file) => file.path !== path);

    setFiles(rest);

    if (active === path) setActive(rest[rest.length - 1]?.path || null);
  };

  /** Save the active file. `content` overrides the stored text (the notebook editor passes its latest state). */
  const save = useCallback(
    async (force = false, content?: string): Promise<void> => {
      if (!cur || !canEdit) return;

      if (cur.live === 'ready' && cur.collab) {
        await cur.collab.flush();

        return;
      }

      const text = content ?? cur.content;

      if (text === cur.saved && !force) return;

      try {
        const r = await api.put(`/projects/${pid}/files/content`, {
          path: cur.path,
          content: text,
          baseMtime: cur.mtime,
          force,
        });

        setFiles((fs) =>
          fs.map((f) =>
            f.path === cur.path
              ? { ...f, content: f.content === cur.content ? text : f.content, saved: text, mtime: r.mtime }
              : f,
          ),
        );
      } catch (error: any) {
        if (
          String(error.message).startsWith('CONFLICT') &&
          confirm(t('This file was changed by someone else since you opened it. Overwrite their changes?'))
        )
          return save(true, text);

        alert(error.message);
      }
    },
    [cur, canEdit, pid, t],
  );

  const reload = async () => {
    if (!cur) return;

    const result = await act(() => api.get(`/projects/${pid}/files/content` + q({ path: cur.path })));

    if (result)
      setFiles((fs) =>
        fs.map((f) =>
          f.path === cur.path
            ? {
                ...f,
                content: result.content ?? '',
                saved: result.content ?? '',
                mtime: result.mtime,
                rev: (f.rev || 0) + 1,
              }
            : f,
        ),
      );
  };

  const setContent = (v: string) => setFiles((fs) => fs.map((f) => (f.path === active ? { ...f, content: v } : f)));

  /* ---------------- run ---------------- */
  useEffect(() => {
    if (!run?.id) return;

    return subscribe('run:' + run.id, {
      output: (d) => setRun((r) => (r ? { ...r, out: [...r.out, d] } : r)),
      exit: (d) =>
        setRun((r) =>
          r
            ? {
                ...r,
                exit: d.code,
                out: [
                  ...r.out,
                  {
                    stream: 'sys',
                    data: `\n${t('Process finished with exit code {c}', { c: d.code })} (${(d.durationMs / 1000).toFixed(1)}s)\n`,
                  },
                ],
              }
            : r,
        ),
    });
  }, [run?.id, t]);

  useEffect(() => {
    consoleRef.current?.scrollTo(0, consoleRef.current.scrollHeight);
  }, [run?.out.length]);

  const startRun = useCallback(async () => {
    if (!cur || !cur.path.endsWith('.py') || !canRun) return;

    if (dirty(cur) || isLive(cur)) await save();

    const result = await act(() => api.post(`/projects/${pid}/runs`, { path: cur.path, args }));

    if (result) {
      setRun({
        id: result.id,
        path: result.path,
        exit: null,
        out: [{ stream: 'sys', data: `$ python ${result.path} ${args}\n` }],
      });
      // fetch output emitted before the subscription was active
      setTimeout(async () => {
        const snap = await api.get(`/projects/${pid}/runs/${result.id}`).catch(() => null);

        if (snap)
          setRun((cur) =>
            cur && cur.id === result.id && cur.out.length <= 1
              ? { ...cur, out: [cur.out[0], ...snap.output], exit: snap.exitCode ?? cur.exit }
              : cur,
          );
      }, 400);
    }
  }, [cur, canRun, save, act, pid, args]);

  const sendStdin = async () => {
    if (!run || run.exit !== null) return;

    await act(() => api.post(`/projects/${pid}/runs/${run.id}/stdin`, { data: stdin + '\n' }));
    setRun((r) => (r ? { ...r, out: [...r.out, { stream: 'stdin', data: stdin + '\n' }] } : r));
    setStdin('');
  };

  /* ---------------- file actions ---------------- */
  const refreshTree = () => setTreeKey((k) => k + 1);
  const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

  const onAction = async (action: string, e: Entry | null, dir = '') => {
    if (action === 'newFile') {
      setPrompt({
        title: t('New file'),
        label: t('File name (e.g. analysis.py, data/notes.md, model.ipynb)'),
        submit: async (name) => {
          setPrompt(null);

          const path = join(dir, name);
          const content = name.endsWith('.ipynb') ? emptyNotebook() : '';

          if (await act(() => api.put(`/projects/${pid}/files/content`, { path, content }))) {
            refreshTree();
            open(path);
          }
        },
      });
    } else if (action === 'newFolder') {
      setPrompt({
        title: t('New folder'),
        label: t('Folder name'),
        submit: async (name) => {
          setPrompt(null);

          if (await act(() => api.post(`/projects/${pid}/files/mkdir`, { path: join(dir, name) }))) refreshTree();
        },
      });
    } else if (action === 'rename' && e) {
      setPrompt({
        title: t('Rename / move'),
        label: t('New path'),
        initial: e.path,
        submit: async (to) => {
          setPrompt(null);

          if (await act(() => api.post(`/projects/${pid}/files/rename`, { from: e.path, to }))) {
            setFiles((fs) => fs.map((f) => (f.path === e.path ? { ...f, path: to } : f)));

            if (active === e.path) setActive(to);

            refreshTree();
          }
        },
      });
    } else if (action === 'duplicate' && e) {
      const dot = e.name.lastIndexOf('.');
      const copyName = dot > 0 ? `${e.name.slice(0, dot)}_copy${e.name.slice(dot)}` : `${e.name}_copy`;
      const to = e.path.slice(0, e.path.length - e.name.length) + copyName;

      if (await act(() => api.post(`/projects/${pid}/files/copy`, { from: e.path, to }))) refreshTree();
    } else if (action === 'delete' && e) {
      if (!confirm(t('Delete {p}? This cannot be undone (unless it is committed to Git).', { p: e.path }))) return;

      if (await act(() => api.del(`/projects/${pid}/files` + q({ path: e.path })))) {
        setFiles((fs) => fs.filter((f) => !f.path.startsWith(e.path)));
        refreshTree();
      }
    } else if (action === 'download' && e) {
      window.open(
        e.type === 'dir'
          ? `/api/projects/${pid}/files/archive${q({ path: e.path })}`
          : `/api/projects/${pid}/files/raw${q({ path: e.path, download: 1 })}`,
      );
    } else if (action === 'history' && e) {
      setHistory(e.path);
    }
  };

  const uploadFiles = async (list: File[], dir: string) => {
    const fd = new FormData();

    list.forEach((f) => fd.append('files', f));
    fd.append('paths', JSON.stringify(list.map((f: any) => f.webkitRelativePath || f.name)));
    fd.append('dir', dir);

    if (await act(() => api.upload(`/projects/${pid}/files/upload`, fd), t('Uploaded {n} file(s)', { n: list.length })))
      refreshTree();
  };

  // Ctrl+S anywhere in the IDE
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        save();
      }
    };

    window.addEventListener('keydown', h);

    return () => window.removeEventListener('keydown', h);
  }, [save]);

  const startDrag = (e: React.MouseEvent) => {
    const startY = e.clientY;
    const startH = panelH;
    const move = (ev: MouseEvent) => setPanelH(Math.max(80, Math.min(600, startH - (ev.clientY - startY))));

    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };

    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const isPy = cur?.path.endsWith('.py');

  return (
    <>
      <div className="ide">
        <div className="ide-side">
          <div className="ide-side-head">
            <span>{t('Files')}</span>
            {canEdit && (
              <>
                <button
                  className="btn ghost sm icon"
                  title={t('New file')}
                  onClick={() => onAction('newFile', null, '')}
                >
                  <FilePlus size={14} />
                </button>
                <button
                  className="btn ghost sm icon"
                  title={t('New folder')}
                  onClick={() => onAction('newFolder', null, '')}
                >
                  <FolderPlus size={14} />
                </button>
                <button
                  className="btn ghost sm icon"
                  title={t('Upload files')}
                  onClick={() => uploadRef.current?.click()}
                >
                  <Upload size={14} />
                </button>
              </>
            )}
            <button className="btn ghost sm icon" title={t('Refresh')} onClick={refreshTree}>
              <RefreshCw size={14} />
            </button>
            <button
              className="btn ghost sm icon"
              title={t('Download project')}
              onClick={() => window.open(`/api/projects/${pid}/files/archive`)}
            >
              <Download size={14} />
            </button>
            <input
              ref={uploadRef}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files?.length) uploadFiles(Array.from(e.target.files), '');

                e.target.value = '';
              }}
            />
          </div>
          <FileTree
            projectId={pid}
            selected={active}
            canEdit={canEdit}
            refreshKey={treeKey}
            onOpen={(e) => open(e.path)}
            onAction={onAction}
            onDropFiles={uploadFiles}
          />
          {canEdit && (
            <div className="muted small" style={{ padding: '6px 10px', borderTop: '1px solid var(--border)' }}>
              {t('Drop files here to upload')}
            </div>
          )}
          <div className="proj-motto">{t('Keep thinking, Keep trying')}</div>
        </div>

        <div className={`ide-main ${full ? 'fullscreen' : ''}`}>
          <div className="editor-tabs">
            {files.map((file) => (
              <div
                key={file.path}
                className={`editor-tab ${file.path === active ? 'active' : ''}`}
                onClick={() => setActive(file.path)}
                title={file.path}
              >
                {iconFor(file.path.split('/').pop() || '')}
                {file.path.split('/').pop()}
                {dirty(file) ? <span className="dirty" /> : null}
                <button
                  className="x"
                  onClick={(e) => {
                    e.stopPropagation();
                    close(file.path);
                  }}
                >
                  <X size={13} />
                </button>
              </div>
            ))}
          </div>
          {cur ? (
            <>
              <div className="editor-toolbar">
                <span className="path">
                  {cur.path}
                  {(!canEdit || cur.collab?.readOnly) && ` · ${t('read-only')}`}
                </span>
                {isLive(cur) && <LiveStatus collab={cur.collab!} />}
                {cur.live === 'connecting' && (
                  <span className="small muted">
                    <span className="spinner" style={{ width: 11, height: 11, verticalAlign: -1 }} /> {t('Connecting…')}
                  </span>
                )}
                {!isLive(cur) && cur.live !== 'connecting' && cur.kind === 'text' && canEdit && (
                  <button className="btn sm" disabled={!dirty(cur)} onClick={() => save()}>
                    <Save size={13} /> {t('Save')}
                  </button>
                )}
                {!isLive(cur) && cur.live !== 'connecting' && cur.kind !== 'image' && (
                  <button className="btn sm ghost icon" title={t('Reload from disk')} onClick={reload}>
                    <RefreshCw size={13} />
                  </button>
                )}
                <button className="btn sm ghost" onClick={() => setShowComments((s) => !s)}>
                  <MessageSquare size={13} /> {t('Comments')}
                </button>
                <button
                  className="btn sm ghost icon fullscreen-toggle"
                  title={full ? t('Exit full screen (Esc)') : t('Full screen')}
                  aria-label={full ? t('Exit full screen (Esc)') : t('Full screen')}
                  aria-pressed={full}
                  onClick={() => (full ? exitFull() : enterFull())}
                >
                  {full ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                </button>
                {isPy && canRun && (
                  <>
                    <input
                      placeholder={t('arguments')}
                      value={args}
                      onChange={(e) => setArgs(e.target.value)}
                      style={{ width: 160, height: 26, fontSize: 12 }}
                      className="mono"
                    />
                    {run && run.exit === null && run.path === cur.path ? (
                      <button
                        className="btn sm danger"
                        onClick={() => act(() => api.del(`/projects/${pid}/runs/${run.id}`))}
                      >
                        <Square size={13} /> {t('Stop')}
                      </button>
                    ) : (
                      <button className="btn sm ok" onClick={startRun} title="F5 / Shift+Enter">
                        <Play size={13} /> {t('Run')}
                      </button>
                    )}
                    <button
                      className="btn sm"
                      title={t('Submit as batch job')}
                      onClick={async () => {
                        if (isLive(cur)) await cur.collab!.flush();

                        setJobFor(cur.path);
                      }}
                    >
                      <Briefcase size={13} /> {t('Job')}
                    </button>
                  </>
                )}
              </div>
              <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
                <div className="split-v">
                  <div className="editor-area">
                    {cur.live === 'failed' && (
                      <Alert kind="warn" className="live-fallback">
                        {t('Live editing is off for this file: {reason}. Changes are saved with the Save button.', {
                          reason: cur.liveError || '',
                        })}
                      </Alert>
                    )}
                    {cur.collab?.status === 'gone' && (
                      <Alert kind="err" className="live-fallback">
                        {t('This file was deleted or renamed. Live editing stopped.')}
                      </Alert>
                    )}
                    {cur.kind === 'text' && cur.live === 'connecting' && (
                      <div className="editor-loading">
                        <span className="spinner" />
                      </div>
                    )}
                    {cur.kind === 'text' && isLive(cur) && (
                      <CodeEditor
                        key={`live:${cur.path}`}
                        path={cur.path}
                        projectId={project.id}
                        collab={{ ytext: cur.collab!.doc.getText('source'), awareness: cur.collab!.awareness }}
                        readOnly={cur.collab!.readOnly || cur.collab!.status === 'gone'}
                        onSave={() => save()}
                        onRun={isPy && canRun ? startRun : undefined}
                      />
                    )}
                    {cur.kind === 'text' && !cur.live && (
                      <CodeEditor
                        path={cur.path}
                        projectId={project.id}
                        value={cur.content}
                        onChange={canEdit ? setContent : undefined}
                        readOnly={!canEdit}
                        onSave={() => save()}
                        onRun={isPy && canRun ? startRun : undefined}
                      />
                    )}
                    {cur.kind === 'text' && cur.live === 'failed' && (
                      <CodeEditor
                        key={`rest:${cur.path}`}
                        path={cur.path}
                        projectId={project.id}
                        value={cur.content}
                        onChange={canEdit ? setContent : undefined}
                        readOnly={!canEdit}
                        onSave={() => save()}
                        onRun={isPy && canRun ? startRun : undefined}
                      />
                    )}
                    {cur.kind === 'image' && (
                      <div className="image-preview">
                        <img src={`/api/projects/${pid}/files/raw${q({ path: cur.path })}`} alt={cur.path} />
                      </div>
                    )}
                    {cur.kind === 'binary' && (
                      <Empty title={t('Binary file')}>
                        <a className="btn" href={`/api/projects/${pid}/files/raw${q({ path: cur.path, download: 1 })}`}>
                          <Download size={14} /> {t('Download')}
                        </a>
                      </Empty>
                    )}
                    {cur.kind === 'notebook' && cur.live === 'connecting' && (
                      <div className="editor-loading">
                        <span className="spinner" />
                      </div>
                    )}
                    {cur.kind === 'notebook' && isLive(cur) && (
                      <NotebookEditor
                        key={`live:${cur.path}`}
                        project={project}
                        path={cur.path}
                        collab={cur.collab!}
                        canRun={canRun}
                      />
                    )}
                    {cur.kind === 'notebook' && cur.live === 'failed' && (
                      <div style={{ overflow: 'auto', height: '100%', padding: 16 }}>
                        <NotebookView content={cur.content} />
                      </div>
                    )}
                  </div>
                  {run && (
                    <>
                      <div className="resizer" onMouseDown={startDrag} />
                      <div className="output-panel" style={{ height: panelH }}>
                        <div className="head">
                          <span>
                            {t('Output')} — {run.path}
                          </span>
                          {run.exit === null ? (
                            <span className="badge info">
                              <span className="dot info pulse" /> {t('running')}
                            </span>
                          ) : (
                            <span className={`badge ${run.exit === 0 ? 'ok' : 'err'}`}>
                              {t('exit {c}', { c: run.exit })}
                            </span>
                          )}
                          <span className="grow" />
                          <button className="btn ghost sm icon" onClick={() => setRun(null)}>
                            <X size={13} />
                          </button>
                        </div>
                        <pre className="console" ref={consoleRef}>
                          {run.out.map((o, i) => (
                            <span
                              key={i}
                              className={o.stream === 'stderr' ? 'stderr' : o.stream === 'sys' ? 'sys' : ''}
                            >
                              {o.data}
                            </span>
                          ))}
                        </pre>
                        {run.exit === null && (
                          <form
                            className="stdin-row"
                            onSubmit={(e) => {
                              e.preventDefault();
                              sendStdin();
                            }}
                          >
                            <input
                              placeholder={t('Send input to the program (stdin)…')}
                              value={stdin}
                              onChange={(e) => setStdin(e.target.value)}
                            />
                            <button className="btn sm">
                              <Send size={13} />
                            </button>
                          </form>
                        )}
                      </div>
                    </>
                  )}
                </div>
                {showComments && (
                  <CommentsPanel
                    projectId={pid}
                    path={cur.path}
                    canModerate={canEdit}
                    onClose={() => setShowComments(false)}
                  />
                )}
              </div>
            </>
          ) : (
            <Empty title={t('No file open')}>
              <p>{t('Select a file in the tree, or create a new one.')}</p>
              <p className="proj-motto-big">{t('Keep thinking, Keep trying')}</p>
            </Empty>
          )}
        </div>
      </div>
      {prompt && (
        <PromptModal
          title={prompt.title}
          label={prompt.label}
          initial={prompt.initial}
          onSubmit={prompt.submit}
          onClose={() => setPrompt(null)}
        />
      )}
      {history && (
        <HistoryModal
          projectId={pid}
          path={history}
          canEdit={canEdit}
          onClose={() => setHistory(null)}
          onRestored={() => {
            setHistory(null);
            setFiles((fs) => fs.filter((f) => f.path !== history));
            open(history);
          }}
        />
      )}
      {jobFor && <SubmitJobModal projectId={pid} initialCommand={jobFor} onClose={() => setJobFor(null)} />}
    </>
  );
}

/** Comments on a file or notebook */
function CommentsPanel({
  projectId,
  path,
  canModerate,
  onClose,
}: {
  projectId: string;
  path: string;
  canModerate: boolean;
  onClose: () => void;
}) {
  const { t, lang, user } = useApp();
  const act = useAction();
  const { data: items, reload: load } = useApi<any[]>(`/projects/${projectId}/comments` + q({ path }), {
    initial: [],
    fallback: [],
  });
  const [text, setText] = useState('');

  return (
    <div
      style={{
        width: 300,
        borderLeft: '1px solid var(--border)',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
      }}
    >
      <div className="editor-toolbar">
        <b className="grow small">{t('Comments')}</b>
        <button className="btn ghost sm icon" onClick={onClose}>
          <X size={13} />
        </button>
      </div>
      <div style={{ flex: 1, overflow: 'auto', padding: 10 }}>
        {items.length === 0 && <div className="muted small">{t('No comments yet.')}</div>}
        {items.map((item) => (
          <div
            key={item.id}
            className="card card-body"
            style={{ padding: 10, marginBottom: 8, opacity: item.resolved ? 0.6 : 1 }}
          >
            <div className="row small">
              <Avatar name={item.user.username} avatar={item.user.avatar} />
              <b>{item.user.username}</b>
              <span className="muted grow">{ago(item.createdAt, lang)}</span>
            </div>
            <div className="mt-s small">
              <Markdown>{item.body}</Markdown>
            </div>
            {user && (
              <div className="row mt-s">
                {(canModerate || item.userId === user.id) && (
                  <button
                    className="btn sm ghost"
                    onClick={async () => {
                      await act(() =>
                        api.put(`/projects/${projectId}/comments/${item.id}`, { resolved: !item.resolved }),
                      );
                      load();
                    }}
                  >
                    <Check size={12} /> {item.resolved ? t('Reopen') : t('Resolve')}
                  </button>
                )}
                {(canModerate || item.userId === user.id) && (
                  <button
                    className="btn sm ghost danger"
                    onClick={async () => {
                      await act(() => api.del(`/projects/${projectId}/comments/${item.id}`));
                      load();
                    }}
                  >
                    {t('Delete')}
                  </button>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
      {user && (
        <form
          style={{ padding: 10, borderTop: '1px solid var(--border)' }}
          onSubmit={async (e) => {
            e.preventDefault();

            if (!text.trim()) return;

            if (await act(() => api.post(`/projects/${projectId}/comments`, { path, body: text }))) {
              setText('');
              load();
            }
          }}
        >
          <textarea
            rows={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t('Add a comment… (@username to mention)')}
            style={{ minHeight: 60 }}
          />
          <button className="btn sm primary mt-s" disabled={!text.trim()}>
            {t('Comment')}
          </button>
        </form>
      )}
    </div>
  );
}

/** Version history of one file (git log --follow), view and restore old versions */
function HistoryModal({
  projectId,
  path,
  canEdit,
  onClose,
  onRestored,
}: {
  projectId: string;
  path: string;
  canEdit: boolean;
  onClose: () => void;
  onRestored: () => void;
}) {
  const { t, lang } = useApp();
  const act = useAction();
  const [log, setLog] = useState<any[] | null>(null);
  const [view, setView] = useState<{ hash: string; content: string } | null>(null);

  useEffect(() => {
    api
      .get(`/projects/${projectId}/git/log` + q({ path }))
      .then(setLog)
      .catch(() => setLog([]));
  }, [projectId, path]);

  const show = async (hash: string) => {
    const result = await act(() => api.get(`/projects/${projectId}/git/file` + q({ ref: hash, path })));

    if (result) setView({ hash, content: result.content });
  };

  return (
    <Modal title={t('History of {p}', { p: path })} onClose={onClose} size="lg">
      {!log ? (
        <div className="center">
          <span className="spinner" />
        </div>
      ) : log.length === 0 ? (
        <div className="muted">
          {t('This file has no committed versions yet. Commit it in the Git tab to start its history.')}
        </div>
      ) : (
        <div className="grid" style={{ gridTemplateColumns: '260px 1fr', gap: 12 }}>
          <div className="list card" style={{ maxHeight: 460, overflow: 'auto' }}>
            {log.map((c) => (
              <a
                key={c.hash}
                className="list-item"
                style={{ cursor: 'pointer', background: view?.hash === c.hash ? 'var(--bg-active)' : undefined }}
                onClick={() => show(c.hash)}
              >
                <div className="grow">
                  <div className="small title ellipsis">{c.subject}</div>
                  <div className="muted small">
                    <span className="mono">{c.short}</span> · {c.author} · {ago(c.date, lang)}
                  </div>
                </div>
              </a>
            ))}
          </div>
          <div style={{ minWidth: 0 }}>
            {view ? (
              <>
                <div className="row mb">
                  <span className="mono small grow">{view.hash.slice(0, 10)}</span>
                  {canEdit && (
                    <button
                      className="btn sm primary"
                      onClick={async () => {
                        if (
                          await act(
                            () => api.post(`/projects/${projectId}/git/restore`, { ref: view.hash, path }),
                            t('Version restored'),
                          )
                        )
                          onRestored();
                      }}
                    >
                      {t('Restore this version')}
                    </button>
                  )}
                </div>
                <div style={{ maxHeight: 420, overflow: 'auto' }}>
                  {path.endsWith('.ipynb') ? <NotebookView content={view.content} /> : <pre>{view.content}</pre>}
                </div>
              </>
            ) : (
              <div className="muted small">{t('Select a version to view it.')}</div>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
