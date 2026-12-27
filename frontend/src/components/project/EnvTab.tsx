'use client';

import { Boxes, Package, RefreshCw, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useAction, useApp } from '@/lib/app-context';
import { PackageInput } from '@/components/PackageInput';
import { InlineJob } from './JobsTab';
import { Alert, Card } from '@/components/ui';

export function EnvTab({ project }: { project: any }) {
  const { t, user } = useApp();
  const act = useAction();
  const { data: env, reload: load } = useApi(`/projects/${project.id}/environment`, {
    fallback: { files: [], packages: [] },
  });
  const { data: registry } = useApi('/registry/status');
  const [jobId, setJobId] = useState<string | null>(null);
  // packages with an uninstall job running (cleared when the list is reloaded after the job)
  const [removing, setRemoving] = useState<Set<string>>(new Set());
  const [pkgs, setPkgs] = useState('');
  const [save, setSave] = useState(true);
  const [filter, setFilter] = useState('');

  const sync = async (recreate = false) => {
    const result = await act(() => api.post(`/projects/${project.id}/environment/sync`, { recreate }));

    if (result) setJobId(result.id);
  };

  const install = async (uninstall = false, names?: string) => {
    const result = await act(() =>
      api.post(`/projects/${project.id}/environment/install`, { packages: names ?? pkgs, save, uninstall }),
    );

    if (result) {
      setJobId(result.id);

      if (!uninstall) setPkgs('');
    }

    return !!result;
  };

  const uninstallOne = async (name: string) => {
    if (!confirm(t('Uninstall {p}?', { p: name }))) return;

    setRemoving((s) => new Set(s).add(name));

    if (!(await install(true, name)))
      setRemoving((s) => {
        const n = new Set(s);

        n.delete(name);

        return n;
      });
  };

  // Switching the Python version rebuilds the project's .venv with that interpreter
  const changeVersion = async (v: string) => {
    const label = v || env.versions?.find((version: any) => version.default)?.id || '';

    if (
      !confirm(
        t(
          'Switch this project to Python {v}? Its environment will be rebuilt and its packages reinstalled from the dependency files.',
          { v: label },
        ),
      )
    )
      return;

    if (!(await act(() => api.put(`/projects/${project.id}`, { pythonVersion: v || null })))) return;

    await load();

    if (project.canExecute) sync(false);
  };

  if (!env)
    return (
      <div className="center">
        <span className="spinner" />
      </div>
    );

  const can = project.canExecute;
  const canAdmin = ['owner', 'admin'].includes(project.myRole) || user?.role === 'admin';
  const versions: any[] = env.versions || [];
  const defaultVersion = versions.find((version) => version.default)?.id;
  const shown = (env.packages || []).filter((p: any) => !filter || p.name.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="grid c3">
      <Card
        title={t('Python environment')}
        icon={<Boxes size={14} />}
        actions={
          <>
            <button className="btn sm ghost icon" onClick={load}>
              <RefreshCw size={13} />
            </button>
          </>
        }
        padded
        style={{ gridColumn: 'span 2' }}
      >
        <dl className="kv mb">
          <dt>{t('Python version')}</dt>
          <dd>
            {canAdmin && versions.length > 1 ? (
              <select
                className="py-version"
                value={env.requestedVersion || ''}
                onChange={(e) => changeVersion(e.target.value)}
                style={{ width: 'auto' }}
              >
                <option value="">{t('Platform default (Python {v})', { v: defaultVersion || '?' })}</option>
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    Python {v.version}
                  </option>
                ))}
              </select>
            ) : (
              <span className="mono">
                Python {env.pythonVersion || '?'}
                {!env.requestedVersion && <span className="muted"> · {t('platform default')}</span>}
              </span>
            )}
          </dd>
          <dt>{t('Interpreter')}</dt>
          <dd className="mono">{env.python || '—'}</dd>
          <dt>{t('Environment')}</dt>
          <dd>
            {env.hasVenv ? (
              <span className="badge ok">{t('project .venv')}</span>
            ) : (
              <span className="badge">{t('platform default')}</span>
            )}
          </dd>
          <dt>{t('Dependency files')}</dt>
          <dd>
            {env.files.length ? (
              env.files.map((file: string) => (
                <code key={file} style={{ marginRight: 6 }}>
                  {file}
                </code>
              ))
            ) : (
              <span className="muted">{t('none found')}</span>
            )}
          </dd>
          <dt>{t('Package index')}</dt>
          <dd>
            {registry ? (
              <>
                {registry.url}{' '}
                {registry.reachable ? (
                  <span className="badge ok">{t('online')}</span>
                ) : (
                  <span className="badge err">{t('unreachable')}</span>
                )}{' '}
                {!registry.linked && (
                  <Link href="/settings" className="small">
                    {t('Link your registry key')}
                  </Link>
                )}
              </>
            ) : (
              '…'
            )}
          </dd>
        </dl>
        {env.versionMismatch && (
          <Alert kind="warn">
            {t(
              'The environment was made with Python {a}, but the project uses Python {b}. Synchronize it to rebuild it with Python {b}.',
              { a: env.venvVersion, b: env.pythonVersion },
            )}
          </Alert>
        )}
        {env.files.length > 0 && !env.hasVenv && (
          <Alert kind="info">
            {t(
              'This project has dependency files but no environment yet. Create it to install the dependencies from the private registry.',
            )}
          </Alert>
        )}
        {can ? (
          <div className="row wrap">
            <button className="btn primary" onClick={() => sync(false)}>
              <RefreshCw size={14} /> {env.hasVenv ? t('Synchronize environment') : t('Create environment')}
            </button>
            {env.hasVenv && (
              <button
                className="btn"
                onClick={() => confirm(t('Delete and recreate the project environment?')) && sync(true)}
              >
                {t('Recreate from scratch')}
              </button>
            )}
          </div>
        ) : (
          <div className="muted small">{t('You need execute permission to manage the environment.')}</div>
        )}
        {jobId && (
          <InlineJob
            jobId={jobId}
            onDone={() => {
              setRemoving(new Set());
              load();
            }}
          />
        )}
      </Card>

      <Card title={t('Install packages')} icon={<Package size={14} />} padded>
        <p className="muted small">
          {t('Packages are installed from the private registry into the project environment.')}
        </p>
        <PackageInput value={pkgs} onChange={setPkgs} disabled={!can} onEnter={() => pkgs.trim() && install(false)} />
        <label className="check mt-s">
          <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />{' '}
          {t('Update requirements.txt')}
        </label>
        <button className="btn primary mt-s" disabled={!can || !pkgs.trim()} onClick={() => install(false)}>
          {t('Install')}
        </button>
        <div className="mt">
          <Link href="/packages" className="small">
            {t('Browse the package registry →')}
          </Link>
        </div>
      </Card>

      <Card
        title={
          <>
            {t('Installed packages')} <span className="badge">{env.packages?.length || 0}</span>
          </>
        }
        actions={
          <>
            <input
              placeholder={t('Filter…')}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              style={{ width: 200, height: 28 }}
            />
          </>
        }
        style={{ gridColumn: 'span 3' }}
      >
        {!env.hasVenv && (env.packages?.length || 0) > 0 && (
          <Alert kind="info" style={{ margin: 12 }}>
            {t(
              'These packages come with the platform. Create the project environment to install and uninstall packages of your own.',
            )}
          </Alert>
        )}
        <div className="table-wrap" style={{ maxHeight: 420, overflow: 'auto' }}>
          <table className="table">
            <thead>
              <tr>
                <th>{t('Package')}</th>
                <th>{t('Version')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map((p: any) => (
                <tr key={p.name}>
                  <td className="mono small">{p.name}</td>
                  <td className="mono small">{p.version}</td>
                  <td className="pkg-action">
                    {p.scope === 'project' && p.name.toLowerCase() === 'pip' ? (
                      <span className="badge" title={t('The environment needs pip to install and uninstall packages')}>
                        {t('required')}
                      </span>
                    ) : p.scope === 'project' ? (
                      can &&
                      (removing.has(p.name) ? (
                        <span className="muted small">
                          <span className="spinner" style={{ width: 11, height: 11, verticalAlign: -1 }} />{' '}
                          {t('Uninstalling…')}
                        </span>
                      ) : (
                        <button
                          className="btn sm ghost danger"
                          onClick={() => uninstallOne(p.name)}
                          title={t('Uninstall {p}', { p: p.name })}
                        >
                          <Trash2 size={13} /> {t('Uninstall')}
                        </button>
                      ))
                    ) : (
                      <span
                        className="badge"
                        title={t("Comes with the platform's Python, not installed in this project's environment")}
                      >
                        {t('platform')}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

/**
 * The packages box with suggestions from the private registry for the package being typed (the last word):
 * names, then versions once a version operator follows the name ("numpy==").
 */
