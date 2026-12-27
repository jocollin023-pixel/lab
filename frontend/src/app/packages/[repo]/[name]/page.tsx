'use client';

import { ArrowLeft, ExternalLink, Package } from 'lucide-react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { Markdown } from '@/components/Markdown';
import { Alert, Card, CodeBlock, ErrorPage, LoadingPage } from '@/components/ui';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-context';

function PackageDetail() {
  const { repo, name } = useParams<{ repo: string; name: string }>();
  const eco = useSearchParams()?.get('ecosystem') || 'python';
  const { t } = useApp();
  const [p, setP] = useState<any>(null);
  const [error, setError] = useState('');
  const pkgName = decodeURIComponent(name);

  useEffect(() => {
    api
      .get(`/registry/packages/${repo}/${encodeURIComponent(pkgName)}?ecosystem=${eco}`)
      .then(setP)
      .catch((e) => setError(e.message));
  }, [repo, pkgName, eco]);

  if (error) return <ErrorPage message={error} />;

  if (!p) return <LoadingPage />;

  return (
    <div className="page">
      <Link href="/packages" className="btn sm ghost mb">
        <ArrowLeft size={14} /> {t('Packages')}
      </Link>
      <div className="page-head">
        <Package size={26} className="muted" />
        <div>
          <h1 className="mono">
            {p.name} {p.latest && <span className="badge accent">{p.latest}</span>}
          </h1>
          <div className="sub">
            {eco === 'python' ? 'Python' : 'Node.js'} · {repo}
          </div>
        </div>
        <div className="actions">
          <a className="btn" href={p.hubPage} target="_blank" rel="noreferrer">
            <ExternalLink size={14} /> {t('Full page in registry')}
          </a>
        </div>
      </div>
      {p.authRequired && (
        <Alert kind="warn">{t('This repository requires an API key. Link your key in Settings.')}</Alert>
      )}
      <div className="grid c3">
        <div className="col" style={{ gridColumn: 'span 2' }}>
          <Card title={t('Installation')} padded>
            {eco === 'python' ? (
              <>
                <p className="small muted">
                  {t('In a LabX terminal, notebook or job, pip is already configured for the private registry:')}
                </p>
                <CodeBlock code={p.install.workspace} />
                <p className="small muted">{t('From another machine on the network:')}</p>
                <CodeBlock code={p.install.pip} />
                <p className="small muted">
                  {t('Or add it to your project’s requirements.txt and synchronize the environment.')}
                </p>
              </>
            ) : (
              <CodeBlock code={p.install.npm} />
            )}
          </Card>
          {p.readme && (
            <div className="card card-body">
              <Markdown mentions={false}>{p.readme}</Markdown>
            </div>
          )}
          {p.files?.length > 0 && (
            <Card title={t('Files')}>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{t('File')}</th>
                      <th>{t('Version')}</th>
                      <th>{t('Requires Python')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.files.map((file: any) => (
                      <tr key={file.filename}>
                        <td className="mono small">
                          {file.filename} {file.yanked && <span className="badge err">{t('yanked')}</span>}
                        </td>
                        <td className="small">{file.version}</td>
                        <td className="small muted">{file.requiresPython || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </div>
        <Card title={t('Versions')}>
          <div className="list" style={{ maxHeight: 500, overflow: 'auto' }}>
            {p.versions.map((version: string) => (
              <div key={version} className="list-item">
                <span className="mono small grow">{version}</span>
                {version === p.latest && <span className="badge ok">{t('latest')}</span>}
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}

export default function Page() {
  return (
    <Suspense>
      <PackageDetail />
    </Suspense>
  );
}
