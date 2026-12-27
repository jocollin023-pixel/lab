'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useAction, useApp } from '@/lib/app-context';
import { Card } from '@/components/ui';

export function SettingsTab({ project, onSaved }: { project: any; onSaved: () => void }) {
  const { t } = useApp();
  const act = useAction();
  const router = useRouter();
  const isOwner = project.myRole === 'owner';
  const [f, setF] = useState({
    name: project.name,
    description: project.description,
    visibility: project.visibility,
    tags: (project.tags || []).join(', '),
    stripNotebookOutputs: project.stripNotebookOutputs !== false,
    cpu: project.resources?.cpu || '',
    memoryMb: project.resources?.memoryMb || '',
    gpus: project.resources?.gpus || '',
  });
  const [transfer, setTransfer] = useState('');

  const save = async () => {
    if (
      f.visibility === 'public' &&
      project.visibility !== 'public' &&
      !confirm(t('Make this project public? Everyone on the platform will be able to view and fork its files.'))
    )
      return;

    const result = await act(
      () =>
        api.put(`/projects/${project.id}`, {
          name: f.name,
          description: f.description,
          visibility: f.visibility,
          tags: f.tags
            .split(',')
            .map((s: string) => s.trim())
            .filter(Boolean),
          stripNotebookOutputs: f.stripNotebookOutputs,
          resources: {
            cpu: Number(f.cpu) || undefined,
            memoryMb: Number(f.memoryMb) || undefined,
            gpus: Number(f.gpus) || undefined,
          },
        }),
      t('Settings saved'),
    );

    if (result) onSaved();
  };

  return (
    <div className="col" style={{ maxWidth: 760 }}>
      <Card title={t('General')} padded>
        <div className="field">
          <label>{t('Project name')}</label>
          <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </div>
        <div className="field">
          <label>{t('Description')}</label>
          <textarea rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
        </div>
        <div className="field">
          <label>{t('Tags')}</label>
          <input
            value={f.tags}
            onChange={(e) => setF({ ...f, tags: e.target.value })}
            placeholder="ml, physics, tutorial"
          />
        </div>
        <div className="field">
          <label>{t('Visibility')}</label>
          <select value={f.visibility} onChange={(e) => setF({ ...f, visibility: e.target.value })} disabled={!isOwner}>
            <option value="private">{t('Private — only members')}</option>
            <option value="public">{t('Public — everyone can view and fork')}</option>
          </select>
          {!isOwner && <div className="hint">{t('Only the owner can change visibility.')}</div>}
        </div>
        <h4 className="mt">{t('Git')}</h4>
        <label className="check-row">
          <input
            type="checkbox"
            checked={f.stripNotebookOutputs}
            onChange={(e) => setF({ ...f, stripNotebookOutputs: e.target.checked })}
          />
          <span>
            <b>{t('Commit notebooks without outputs')}</b>
            <span className="hint">
              {t(
                'Outputs and execution counts are left out of commits; the notebooks in the project keep them. Applies to the Git page and to terminals opened after saving.',
              )}
            </span>
          </span>
        </label>
        <h4 className="mt">{t('Default resources')}</h4>
        <p className="muted small">
          {t('Requested for workspaces and jobs of this project (capped by each user’s quota).')}
        </p>
        <div className="grid c3">
          <div className="field">
            <label>{t('CPUs')}</label>
            <input
              type="number"
              step={0.5}
              min={0.25}
              value={f.cpu}
              onChange={(e) => setF({ ...f, cpu: e.target.value })}
            />
          </div>
          <div className="field">
            <label>{t('Memory (MB)')}</label>
            <input
              type="number"
              step={256}
              min={256}
              value={f.memoryMb}
              onChange={(e) => setF({ ...f, memoryMb: e.target.value })}
            />
          </div>
          <div className="field">
            <label>{t('GPUs')}</label>
            <input
              type="number"
              step={1}
              min={0}
              value={f.gpus}
              onChange={(e) => setF({ ...f, gpus: e.target.value })}
            />
            <div className="hint">{t('For notebook kernel servers')}</div>
          </div>
        </div>
        <button className="btn primary" onClick={save}>
          {t('Save changes')}
        </button>
      </Card>

      <div className="card" style={{ borderColor: 'var(--err)' }}>
        <div className="card-head">
          <h3 className="err-text">{t('Danger zone')}</h3>
        </div>
        <div className="card-body col">
          <div className="row">
            <div className="grow">
              <b>{project.archived ? t('Unarchive project') : t('Archive project')}</b>
              <div className="muted small">
                {t('Archived projects are read-only and hidden from your project list.')}
              </div>
            </div>
            <button
              className="btn"
              onClick={async () => {
                if (await act(() => api.put(`/projects/${project.id}`, { archived: !project.archived }))) onSaved();
              }}
            >
              {project.archived ? t('Unarchive') : t('Archive')}
            </button>
          </div>
          {isOwner && (
            <div className="row">
              <div className="grow">
                <b>{t('Transfer ownership')}</b>
                <div className="muted small">{t('You will become a project admin.')}</div>
              </div>
              <input
                placeholder={t('Username')}
                value={transfer}
                onChange={(e) => setTransfer(e.target.value)}
                style={{ width: 160 }}
              />
              <button
                className="btn"
                disabled={!transfer}
                onClick={async () => {
                  if (
                    confirm(t('Transfer this project to {u}?', { u: transfer })) &&
                    (await act(
                      () => api.post(`/projects/${project.id}/transfer`, { username: transfer }),
                      t('Ownership transferred'),
                    ))
                  )
                    onSaved();
                }}
              >
                {t('Transfer')}
              </button>
            </div>
          )}
          {isOwner && (
            <div className="row">
              <div className="grow">
                <b>{t('Delete project')}</b>
                <div className="muted small">{t('Permanently deletes all files, notebooks and Git history.')}</div>
              </div>
              <button
                className="btn danger"
                onClick={async () => {
                  const typed = prompt(t('Type the project name to confirm: {n}', { n: project.name }));

                  if (
                    typed === project.name &&
                    (await act(() => api.del(`/projects/${project.id}`), t('Project deleted')))
                  )
                    router.push('/projects');
                }}
              >
                {t('Delete')}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
