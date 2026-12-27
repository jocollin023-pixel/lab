'use client';

import { Cpu, Plus } from 'lucide-react';
import { useState } from 'react';
import { JobsTable, SubmitJobModal } from '@/components/project/JobsTab';
import { Empty, LoadingPage } from '@/components/ui';
import { q } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useApp } from '@/lib/app-context';

/** How often the job list is refreshed */
const JOBS_POLL_MS = 5000;

export default function JobsPage() {
  const { t, user } = useApp();
  const [status, setStatus] = useState('');
  const [all, setAll] = useState(false);
  const { data: config } = useApi('/jobs/config');
  const [open, setOpen] = useState(false);

  const { data: jobs } = useApi<any[]>('/jobs' + q({ status, all: all ? 1 : '' }), {
    fallback: [],
    poll: JOBS_POLL_MS,
  });

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="slogan">{t('Compute Hard, Wait Less, Discover More')}</h1>
          <div className="sub">{t('Batch computations — scheduler: {p}', { p: config?.provider || '…' })}</div>
        </div>
        <div className="actions">
          <div className="seg">
            {[
              ['', t('All')],
              ['active', t('Active')],
              ['completed', t('completed')],
              ['failed', t('failed')],
            ].map(([v, l]) => (
              <button key={v} className={status === v ? 'active' : ''} onClick={() => setStatus(v)}>
                {l}
              </button>
            ))}
          </div>
          {user?.role === 'admin' && (
            <label className="check small">
              <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> {t('All users')}
            </label>
          )}
          <button className="btn primary" onClick={() => setOpen(true)}>
            <Plus size={16} /> {t('Submit job')}
          </button>
        </div>
      </div>
      <div className="card">
        {!jobs ? (
          <LoadingPage />
        ) : jobs.length ? (
          <JobsTable jobs={jobs} showProject />
        ) : (
          <Empty icon={<Cpu size={36} />} title={t('No jobs')}>
            <p>
              {t(
                'Submit Python scripts or shell commands that run in the background, even after you close the browser.',
              )}
            </p>
          </Empty>
        )}
      </div>
      {open && <SubmitJobModal onClose={() => setOpen(false)} />}
    </div>
  );
}
