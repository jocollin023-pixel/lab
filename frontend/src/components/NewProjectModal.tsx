'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-context';
import { Modal } from '@/components/ui';

export function NewProjectModal({ onClose }: { onClose: () => void }) {
  const { t, toast } = useApp();
  const router = useRouter();
  const [mode, setMode] = useState<'new' | 'import'>('new');
  const [f, setF] = useState({
    name: '',
    description: '',
    visibility: 'private',
    template: 'basic',
    url: '',
    tags: '',
  });
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);

    try {
      const p =
        mode === 'new'
          ? await api.post('/projects', {
              ...f,
              tags: f.tags
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean),
            })
          : await api.post('/projects-import', { url: f.url, name: f.name || undefined });

      router.push(`/projects/${p.id}`);
    } catch (error: any) {
      toast(error.message, 'error');
      setBusy(false);
    }
  };

  const templates = [
    { id: 'basic', label: t('Python script'), desc: t('main.py and requirements.txt') },
    { id: 'datascience', label: t('Data science'), desc: t('Notebook with numpy, pandas, matplotlib') },
    { id: 'simulation', label: t('Simulation'), desc: t('Parameterised script ready for batch jobs') },
    { id: 'empty', label: t('Empty'), desc: t('README only') },
  ];

  return (
    <Modal
      title={t('New project')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button
            className="btn primary"
            onClick={submit}
            disabled={busy || (mode === 'new' ? !f.name.trim() : !f.url.trim())}
          >
            {busy ? t('Creating…') : mode === 'new' ? t('Create project') : t('Clone repository')}
          </button>
        </>
      }
    >
      <div className="seg mb">
        <button className={mode === 'new' ? 'active' : ''} onClick={() => setMode('new')}>
          {t('From template')}
        </button>
        <button className={mode === 'import' ? 'active' : ''} onClick={() => setMode('import')}>
          {t('Clone Git repository')}
        </button>
      </div>
      {mode === 'import' && (
        <div className="field">
          <label>{t('Repository URL')}</label>
          <input
            autoFocus
            placeholder="https://git.example.local/group/repo.git"
            value={f.url}
            onChange={(e) => setF({ ...f, url: e.target.value })}
          />
          <div className="hint">
            {t('Any Git server reachable from the platform (internal GitLab, Gitea, file path…).')}
          </div>
        </div>
      )}
      <div className="field">
        <label>{t('Project name')}</label>
        <input
          autoFocus={mode === 'new'}
          value={f.name}
          onChange={(e) => setF({ ...f, name: e.target.value })}
          placeholder={mode === 'import' ? t('Defaults to the repository name') : ''}
        />
      </div>
      {mode === 'new' && (
        <>
          <div className="field">
            <label>{t('Description')}</label>
            <textarea
              rows={2}
              value={f.description}
              onChange={(e) => setF({ ...f, description: e.target.value })}
              style={{ minHeight: 50 }}
            />
          </div>
          <div className="field">
            <label>{t('Template')}</label>
            <div className="grid c2" style={{ gap: 8 }}>
              {templates.map((tp) => (
                <label
                  key={tp.id}
                  className="card card-body check"
                  style={{
                    padding: 10,
                    alignItems: 'flex-start',
                    borderColor: f.template === tp.id ? 'var(--accent)' : undefined,
                  }}
                >
                  <input
                    type="radio"
                    name="tpl"
                    checked={f.template === tp.id}
                    onChange={() => setF({ ...f, template: tp.id })}
                  />
                  <span>
                    <b>{tp.label}</b>
                    <br />
                    <span className="muted small">{tp.desc}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>
          <div className="grid c2">
            <div className="field">
              <label>{t('Visibility')}</label>
              <select value={f.visibility} onChange={(e) => setF({ ...f, visibility: e.target.value })}>
                <option value="private">{t('Private — only members')}</option>
                <option value="public">{t('Public — everyone can view and fork')}</option>
              </select>
            </div>
            <div className="field">
              <label>{t('Tags')}</label>
              <input value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} placeholder="ml, physics" />
            </div>
          </div>
        </>
      )}
    </Modal>
  );
}
