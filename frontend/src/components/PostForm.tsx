'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-context';
import { MarkdownEditor } from './Markdown';

export function PostForm({
  initial,
  onSubmit,
  submitLabel,
}: {
  initial: any;
  onSubmit: (f: any) => Promise<void>;
  submitLabel: string;
}) {
  const { t, lang } = useApp();
  const [cats, setCats] = useState<any[]>([]);
  const [projects, setProjects] = useState<any[]>([]);
  const [notebooks, setNotebooks] = useState<string[]>([]);
  const [f, setF] = useState(initial);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get('/forum/categories')
      .then((c) => {
        setCats(c);

        if (!f.categoryId && c[0])
          setF((x: any) => ({
            ...x,
            categoryId: x.categorySlug ? c.find((y: any) => y.slug === x.categorySlug)?.id || c[0].id : c[0].id,
          }));
      })
      .catch(() => undefined);
    // Only public projects can be shared (private content is never exposed in the forum)
    api
      .get('/projects')
      .then((ps: any[]) => setProjects(ps.filter((p) => p.visibility === 'public')))
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (f.projectId)
      api
        .get(`/projects/${f.projectId}/files/all`)
        .then((all: string[]) => setNotebooks(all.filter((p) => p.endsWith('.ipynb'))))
        .catch(() => setNotebooks([]));
    else setNotebooks([]);
  }, [f.projectId]);

  return (
    <div className="card card-body" style={{ maxWidth: 860 }}>
      <div className="grid c2">
        <div className="field">
          <label>{t('Category')}</label>
          <select value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })}>
            {cats.map((category) => (
              <option key={category.id} value={category.id}>
                {lang === 'ru' ? category.nameRu : category.nameEn}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>{t('Type')}</label>
          <div className="seg">
            <button
              type="button"
              className={f.isQuestion ? 'active' : ''}
              onClick={() => setF({ ...f, isQuestion: true })}
            >
              {t('Question')}
            </button>
            <button
              type="button"
              className={!f.isQuestion ? 'active' : ''}
              onClick={() => setF({ ...f, isQuestion: false })}
            >
              {t('Discussion')}
            </button>
          </div>
        </div>
      </div>
      <div className="field">
        <label>{t('Title')}</label>
        <input
          value={f.title}
          onChange={(e) => setF({ ...f, title: e.target.value })}
          placeholder={t('Be specific, e.g. “How to parallelize a numpy loop with multiprocessing?”')}
        />
      </div>
      <div className="field">
        <label>{t('Details')}</label>
        <MarkdownEditor value={f.body} onChange={(v) => setF({ ...f, body: v })} rows={12} />
      </div>
      <div className="field">
        <label>{t('Tags')}</label>
        <input
          value={f.tags}
          onChange={(e) => setF({ ...f, tags: e.target.value })}
          placeholder="numpy, slurm, pandas"
        />
        <div className="hint">{t('Up to 5, separated by commas')}</div>
      </div>
      <div className="grid c2">
        <div className="field">
          <label>{t('Attach a public project (optional)')}</label>
          <select
            value={f.projectId || ''}
            onChange={(e) => setF({ ...f, projectId: e.target.value || null, notebookPath: '' })}
          >
            <option value="">—</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
          <div className="hint">{t('Only public projects can be shared, so readers can reproduce your example.')}</div>
        </div>
        {f.projectId && (
          <div className="field">
            <label>{t('Notebook (optional)')}</label>
            <select value={f.notebookPath || ''} onChange={(e) => setF({ ...f, notebookPath: e.target.value })}>
              <option value="">—</option>
              {notebooks.map((notebook) => (
                <option key={notebook} value={notebook}>
                  {notebook}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      <button
        className="btn primary"
        disabled={busy || f.title.trim().length < 5 || !f.body.trim()}
        onClick={async () => {
          setBusy(true);
          await onSubmit(f);
          setBusy(false);
        }}
      >
        {submitLabel}
      </button>
    </div>
  );
}
