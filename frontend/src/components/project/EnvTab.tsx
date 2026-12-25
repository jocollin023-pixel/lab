'use client';
import { Boxes, Package, RefreshCw, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useAction, useApp } from '@/lib/app-context';
import { InlineJob } from './JobsTab';

export function EnvTab({ project }: { project: any }) {
  const { t, user } = useApp();
  const act = useAction();
  const [env, setEnv] = useState<any>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [pkgs, setPkgs] = useState('');
  const [save, setSave] = useState(true);
  const [filter, setFilter] = useState('');
  const [registry, setRegistry] = useState<any>(null);

  const load = useCallback(() => api.get(`/projects/${project.id}/environment`).then(setEnv).catch(() => setEnv({ files: [], packages: [] })), [project.id]);
  useEffect(() => {
    load();
    api.get('/registry/status').then(setRegistry).catch(() => undefined);
  }, [load]);

  const sync = async (recreate = false) => {
    const j = await act(() => api.post(`/projects/${project.id}/environment/sync`, { recreate }));
    if (j) setJobId(j.id);
  };
  const install = async (uninstall = false, names?: string) => {
    const j = await act(() => api.post(`/projects/${project.id}/environment/install`, { packages: names ?? pkgs, save, uninstall }));
    if (j) { setJobId(j.id); setPkgs(''); }
  };

  // Switching the Python version rebuilds the project's .venv with that interpreter
  const changeVersion = async (v: string) => {
    const label = v || env.versions?.find((x: any) => x.default)?.id || '';
    if (!confirm(t('Switch this project to Python {v}? Its environment will be rebuilt and its packages reinstalled from the dependency files.', { v: label }))) return;
    if (!(await act(() => api.put(`/projects/${project.id}`, { pythonVersion: v || null })))) return;
    await load();
    if (project.canExecute) sync(false);
  };

  if (!env) return <div className="center"><span className="spinner" /></div>;
  const can = project.canExecute;
  const canAdmin = ['owner', 'admin'].includes(project.myRole) || user?.role === 'admin';
  const versions: any[] = env.versions || [];
  const defaultVersion = versions.find((v) => v.default)?.id;
  const shown = (env.packages || []).filter((p: any) => !filter || p.name.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="grid c3">
      <div className="card" style={{ gridColumn: 'span 2' }}>
        <div className="card-head">
          <h3><Boxes size={14} /> {t('Python environment')}</h3>
          <div className="actions"><button className="btn sm ghost icon" onClick={load}><RefreshCw size={13} /></button></div>
        </div>
        <div className="card-body">
          <dl className="kv mb">
            <dt>{t('Python version')}</dt>
            <dd>
              {canAdmin && versions.length > 1 ? (
                <select className="py-version" value={env.requestedVersion || ''} onChange={(e) => changeVersion(e.target.value)} style={{ width: 'auto' }}>
                  <option value="">{t('Platform default (Python {v})', { v: defaultVersion || '?' })}</option>
                  {versions.map((v) => <option key={v.id} value={v.id}>Python {v.version}</option>)}
                </select>
              ) : <span className="mono">Python {env.pythonVersion || '?'}{!env.requestedVersion && <span className="muted"> · {t('platform default')}</span>}</span>}
            </dd>
            <dt>{t('Interpreter')}</dt><dd className="mono">{env.python || '—'}</dd>
            <dt>{t('Environment')}</dt><dd>{env.hasVenv ? <span className="badge ok">{t('project .venv')}</span> : <span className="badge">{t('platform default')}</span>}</dd>
            <dt>{t('Dependency files')}</dt><dd>{env.files.length ? env.files.map((f: string) => <code key={f} style={{ marginRight: 6 }}>{f}</code>) : <span className="muted">{t('none found')}</span>}</dd>
            <dt>{t('Package index')}</dt><dd>{registry ? <>{registry.url} {registry.reachable ? <span className="badge ok">{t('online')}</span> : <span className="badge err">{t('unreachable')}</span>} {!registry.linked && <Link href="/settings" className="small">{t('Link your registry key')}</Link>}</> : '…'}</dd>
          </dl>
          {env.versionMismatch && (
            <div className="alert warn">{t('The environment was made with Python {a}, but the project uses Python {b}. Synchronize it to rebuild it with Python {b}.', { a: env.venvVersion, b: env.pythonVersion })}</div>
          )}
          {env.files.length > 0 && !env.hasVenv && (
            <div className="alert info">{t('This project has dependency files but no environment yet. Create it to install the dependencies from the private registry.')}</div>
          )}
          {can ? (
            <div className="row wrap">
              <button className="btn primary" onClick={() => sync(false)}><RefreshCw size={14} /> {env.hasVenv ? t('Synchronize environment') : t('Create environment')}</button>
              {env.hasVenv && <button className="btn" onClick={() => confirm(t('Delete and recreate the project environment?')) && sync(true)}>{t('Recreate from scratch')}</button>}
            </div>
          ) : <div className="muted small">{t('You need execute permission to manage the environment.')}</div>}
          {jobId && <InlineJob jobId={jobId} onDone={load} />}
        </div>
      </div>

      <div className="card">
        <div className="card-head"><h3><Package size={14} /> {t('Install packages')}</h3></div>
        <div className="card-body">
          <p className="muted small">{t('Packages are installed from the private registry into the project environment.')}</p>
          <PackageInput value={pkgs} onChange={setPkgs} disabled={!can} onEnter={() => pkgs.trim() && install(false)} />
          <label className="check mt-s"><input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} /> {t('Add to requirements.txt')}</label>
          <button className="btn primary mt-s" disabled={!can || !pkgs.trim()} onClick={() => install(false)}>{t('Install')}</button>
          <div className="mt"><Link href="/packages" className="small">{t('Browse the package registry →')}</Link></div>
        </div>
      </div>

      <div className="card" style={{ gridColumn: 'span 3' }}>
        <div className="card-head">
          <h3>{t('Installed packages')} <span className="badge">{env.packages?.length || 0}</span></h3>
          <div className="actions"><input placeholder={t('Filter…')} value={filter} onChange={(e) => setFilter(e.target.value)} style={{ width: 200, height: 28 }} /></div>
        </div>
        <div className="table-wrap" style={{ maxHeight: 420, overflow: 'auto' }}>
          <table className="table">
            <thead><tr><th>{t('Package')}</th><th>{t('Version')}</th><th /></tr></thead>
            <tbody>
              {shown.map((p: any) => (
                <tr key={p.name}>
                  <td className="mono small">{p.name}</td>
                  <td className="mono small">{p.version}</td>
                  <td style={{ textAlign: 'right' }}>{can && env.hasVenv && <button className="btn sm ghost icon" title={t('Uninstall')} onClick={() => confirm(t('Uninstall {p}?', { p: p.name })) && install(true, p.name)}><Trash2 size={13} /></button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/**
 * The packages box with suggestions from the private registry for the package being typed (the last word):
 * names, then versions once a version operator follows the name ("numpy==").
 */
function PackageInput({ value, onChange, disabled, onEnter }: { value: string; onChange: (v: string) => void; disabled?: boolean; onEnter: () => void }) {
  const { t } = useApp();
  const [items, setItems] = useState<{ value: string; label?: string }[]>([]);
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState(false);
  const seq = useRef(0);
  const token = value.match(/([^\s,]*)$/)?.[1] || '';

  useEffect(() => {
    const q = token;
    const id = ++seq.current;
    if (!q) { setItems([]); return; }
    const timer = setTimeout(() => {
      api.get(`/registry/suggest?q=${encodeURIComponent(q)}`)
        .then((r: any) => { if (id === seq.current) { setItems(r.items || []); setActive(-1); } })
        .catch(() => { if (id === seq.current) setItems([]); });
    }, 150);
    return () => clearTimeout(timer);
  }, [token]);

  const pick = (v: string) => {
    const head = value.slice(0, value.length - token.length);
    // a bare name gets a space after it, ready for the next package; "name==" stays open for its version
    onChange(head + v + (/[=<>~!]$/.test(v) ? '' : ' '));
    setItems([]); setOpen(false);
  };
  const shown = open && items.length > 0 && !(items.length === 1 && items[0].value === token);

  return (
    <div className="suggest-wrap">
      <input
        className="mono" placeholder="numpy scipy==1.13.1" value={value} disabled={disabled} autoComplete="off" spellCheck={false}
        role="combobox" aria-expanded={shown} aria-autocomplete="list" aria-controls="pkg-suggest"
        onChange={(e) => { onChange(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (shown && e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % items.length); }
          else if (shown && e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a <= 0 ? items.length - 1 : a - 1)); }
          else if (shown && (e.key === 'Enter' || e.key === 'Tab') && active >= 0) { e.preventDefault(); pick(items[active].value); }
          else if (e.key === 'Escape') setOpen(false);
          else if (e.key === 'Enter') { e.preventDefault(); onEnter(); }
        }}
      />
      {shown && (
        <div className="suggest" id="pkg-suggest" role="listbox" aria-label={t('Suggestions')}>
          {items.map((it, i) => (
            <div key={it.value} role="option" aria-selected={i === active} className={`suggest-item ${i === active ? 'active' : ''}`}
              onMouseDown={(e) => { e.preventDefault(); pick(it.value); }} onMouseEnter={() => setActive(i)}>
              <span className="mono">{it.value}</span>{it.label && <span className="badge accent">{t(it.label)}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
