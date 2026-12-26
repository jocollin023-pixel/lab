'use client';
import { Boxes, ExternalLink, KeyRound, Package, Upload } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { PackageInput } from '@/components/PackageInput';
import { Empty, LoadingPage, Modal, Pager } from '@/components/ui';
import { api, q } from '@/lib/api';
import { useAction, useApp } from '@/lib/app-context';

export default function PackagesPage() {
  const { t } = useApp();
  const act = useAction();
  const router = useRouter();
  const [status, setStatus] = useState<any>(null);
  const [repos, setRepos] = useState<any[]>([]);
  const [eco, setEco] = useState<'python' | 'node'>('python');
  const [repo, setRepo] = useState('pypi');
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    api.get('/registry/status').then((s) => { setStatus(s); setRepo(s.defaultRepo); }).catch(() => setStatus({ reachable: false }));
    api.get('/registry/repositories').then((r) => setRepos(r.repositories || [])).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!status?.reachable) return;
    setData(null); setError('');
    api.get('/registry/packages' + q({ repo, q: submitted, ecosystem: eco, page })).then(setData).catch((e) => { setError(e.message); setData({ items: [], total: 0 }); });
  }, [repo, submitted, eco, page, status?.reachable]);

  const ecoRepos = repos.filter((r) => r.ecosystem === eco);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="slogan">{t('Share Once, Reuse Everywhere')}</h1>
          <div className="sub">{t('Private package registry')} {status?.url && <a href={status.url} target="_blank" rel="noreferrer" className="small">{status.url} <ExternalLink size={11} /></a>}</div>
        </div>
        <div className="actions">
          {eco === 'python' && <button className="btn" onClick={() => setUploading(true)}><Upload size={15} /> {t('Publish package')}</button>}
        </div>
      </div>

      {status && !status.reachable && <div className="alert err">{t('The package registry is not reachable. Ask an administrator to check the HUB_URL setting.')}</div>}
      {status?.reachable && !status.linked && (
        <div className="alert info row between">
          <span><KeyRound size={14} style={{ verticalAlign: -2 }} /> {t('Link your registry API key to install private packages in workspaces and to publish packages.')}</span>
          <Link className="btn sm" href="/settings">{t('Link key')}</Link>
        </div>
      )}

      <div className="row mb wrap">
        <div className="seg">
          <button className={eco === 'python' ? 'active' : ''} onClick={() => { setEco('python'); setRepo(repos.find((r) => r.ecosystem === 'python')?.slug || 'pypi'); setPage(1); }}>Python</button>
          <button className={eco === 'node' ? 'active' : ''} onClick={() => { setEco('node'); setRepo(repos.find((r) => r.ecosystem === 'node')?.slug || 'npm'); setPage(1); }}>Node.js</button>
        </div>
        {ecoRepos.length > 1 && (
          <select value={repo} onChange={(e) => { setRepo(e.target.value); setPage(1); }} style={{ width: 180 }}>
            {ecoRepos.map((r) => <option key={r.slug} value={r.slug}>{r.name}{r.private ? ` (${t('private')})` : ''}</option>)}
          </select>
        )}
        <form className="row grow" onSubmit={(e) => { e.preventDefault(); setPage(1); setSubmitted(query); }}>
          <PackageInput
            mode="search" className="grow" ecosystem={eco} repo={repo} placeholder={t('Search packages…')} value={query} onChange={setQuery}
            onEnter={() => { setPage(1); setSubmitted(query); }}
            onPick={(name) => router.push(`/packages/${repo}/${encodeURIComponent(name)}?ecosystem=${eco}`)}
          />
          <button className="btn primary">{t('Search')}</button>
        </form>
      </div>

      <div className="card">
        {status?.reachable === false ? <Empty icon={<Boxes size={36} />} title={t('Registry offline')} /> : !data ? <LoadingPage /> : (
          <>
            {error && <div className="alert err" style={{ margin: 12 }}>{error}</div>}
            {data.authRequired && <div className="alert warn" style={{ margin: 12 }}>{t('This repository requires an API key. Link your key in Settings.')}</div>}
            {data.items.length ? (
              <>
                <div className="card-head"><span className="muted small">{t('{n} packages', { n: data.total })}</span></div>
                <div className="list">
                  {data.items.map((p: any) => (
                    <Link key={p.name} href={`/packages/${repo}/${encodeURIComponent(p.name)}?ecosystem=${eco}`} className="list-item">
                      <Package size={16} className="muted" />
                      <b className="mono">{p.name}</b>
                      {p.version && <span className="badge">{p.version}</span>}
                      <span className="muted small grow ellipsis">{p.description}</span>
                    </Link>
                  ))}
                </div>
                <Pager page={page} total={data.total} pageSize={data.pageSize || 50} onPage={setPage} />
              </>
            ) : !data.authRequired && <Empty icon={<Package size={36} />} title={t('No packages found')} />}
          </>
        )}
      </div>
      {uploading && <UploadModal repos={repos.filter((r) => r.ecosystem === 'python')} defaultRepo={repo} linked={!!status?.linked} onClose={() => setUploading(false)} />}
    </div>
  );
}

function UploadModal({ repos, defaultRepo, linked, onClose }: { repos: any[]; defaultRepo: string; linked: boolean; onClose: () => void }) {
  const { t } = useApp();
  const act = useAction();
  const [file, setFile] = useState<File | null>(null);
  const [repo, setRepo] = useState(defaultRepo);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!file) return;
    setBusy(true);
    const fd = new FormData();
    fd.append('file', file);
    fd.append('repo', repo);
    const r = await act(() => api.upload('/registry/upload', fd));
    setBusy(false);
    if (r) { alert(t('Published {n} {v}', { n: r.name, v: r.version }) + (r.message ? `\n${r.message}` : '')); onClose(); }
  };
  return (
    <Modal title={t('Publish a Python package')} onClose={onClose} footer={<><button className="btn" onClick={onClose}>{t('Cancel')}</button><button className="btn primary" disabled={!file || busy || !linked} onClick={submit}>{busy ? t('Uploading…') : t('Publish')}</button></>}>
      {!linked && <div className="alert warn">{t('Link a registry API key with publish scope in Settings first.')}</div>}
      <div className="field">
        <label>{t('Repository')}</label>
        <select value={repo} onChange={(e) => setRepo(e.target.value)}>{(repos.length ? repos : [{ slug: defaultRepo, name: defaultRepo }]).map((r) => <option key={r.slug} value={r.slug}>{r.name}</option>)}</select>
      </div>
      <div className="field">
        <label>{t('Wheel (.whl) or source distribution (.tar.gz)')}</label>
        <input type="file" accept=".whl,.tar.gz,.gz" onChange={(e) => setFile(e.target.files?.[0] || null)} />
        <div className="hint">{t('Build it in your project terminal with: python -m build')}</div>
      </div>
    </Modal>
  );
}
