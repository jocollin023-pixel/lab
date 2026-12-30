'use client';

import { ArrowLeft, Download, RotateCcw, Square, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { JobLog } from '@/components/project/JobsTab';
import { ErrorPage, LoadingPage, StatusBadge, UserLink } from '@/components/ui';
import { api, q } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useAction, useApp } from '@/lib/app-context';
import { bytes, dateTime, duration } from '@/lib/format';
import { subscribe } from '@/lib/socket';

/** Fallback refresh of a job page (live updates come over the socket) */
const JOB_POLL_MS = 5000;

export default function JobPage() {
  const { id } = useParams<{ id: string }>();
  const { t, lang } = useApp();
  const act = useAction();
  const router = useRouter();
  // Live updates arrive over the socket; polling only covers missed events
  const { data: job, error, reload: load } = useApi(`/jobs/${id}`, { poll: JOB_POLL_MS });

  useEffect(() => subscribe('job:' + id, { job: () => load() }), [id, load]);

  if (error && !job) return <ErrorPage message={error} />;

  if (!job) return <LoadingPage />;

  const active = ['queued', 'running'].includes(job.status);

  return (
    <div className="page">
      <Link href="/jobs" className="btn sm ghost mb">
        <ArrowLeft size={14} /> {t('Jobs')}
      </Link>
      <div className="page-head">
        <div>
          <h1>
            {job.name} <StatusBadge status={job.status} />
          </h1>
          <div className="sub mono small">{job.command}</div>
        </div>
        <div className="actions">
          {active && job.canManage && (
            <button
              className="btn danger"
              onClick={async () => {
                if (await act(() => api.post(`/jobs/${id}/cancel`), t('Job cancelled'))) load();
              }}
            >
              <Square size={14} /> {t('Cancel')}
            </button>
          )}
          {!active && (
            <button
              className="btn"
              onClick={async () => {
                const result = await act(() => api.post(`/jobs/${id}/rerun`), t('Job submitted'));

                if (result) router.push(`/jobs/${result.id}`);
              }}
            >
              <RotateCcw size={14} /> {t('Run again')}
            </button>
          )}
          {!active && job.canManage && (
            <button
              className="btn ghost danger"
              onClick={async () => {
                if (confirm(t('Delete this job and its logs?')) && (await act(() => api.del(`/jobs/${id}`))))
                  router.push('/jobs');
              }}
            >
              <Trash2 size={14} />
            </button>
          )}
        </div>
      </div>

      <div className="grid c3 mb">
        <div className="card card-body">
          <dl className="kv">
            <dt>{t('Project')}</dt>
            <dd>
              <Link href={`/projects/${job.project.id}`}>{job.project.name}</Link>
            </dd>
            <dt>{t('Submitted by')}</dt>
            <dd>
              <UserLink user={job.user} />
            </dd>
            <dt>{t('Type')}</dt>
            <dd>{job.kind === 'python' ? t('Python script') : t('Shell command')}</dd>
            <dt>{t('Scheduler')}</dt>
            <dd>
              {job.provider}
              {job.externalId && (
                <span className="muted small">
                  {' '}
                  · {job.provider === 'slurm' ? `job ${job.externalId}` : `pid ${job.externalId}`}
                </span>
              )}
            </dd>
            {job.partition && (
              <>
                <dt>{t('Partition')}</dt>
                <dd>{job.partition}</dd>
              </>
            )}
            {job.node && (
              <>
                <dt>{t('Node')}</dt>
                <dd>{job.node}</dd>
              </>
            )}
          </dl>
        </div>
        <div className="card card-body">
          <dl className="kv">
            <dt>{t('Resources')}</dt>
            <dd>
              {job.cpu} CPU · {job.memoryMb} MB
            </dd>
            <dt>{t('Time limit')}</dt>
            <dd>{job.timeLimitMin} min</dd>
            <dt>{t('Exit code')}</dt>
            <dd>{job.exitCode ?? '—'}</dd>
            {job.message && (
              <>
                <dt>{t('Message')}</dt>
                <dd className="small">{job.message}</dd>
              </>
            )}
          </dl>
        </div>
        <div className="card card-body">
          <dl className="kv">
            <dt>{t('Submitted')}</dt>
            <dd>{dateTime(job.createdAt, lang)}</dd>
            <dt>{t('Started')}</dt>
            <dd>{dateTime(job.startedAt, lang)}</dd>
            <dt>{t('Finished')}</dt>
            <dd>{dateTime(job.finishedAt, lang)}</dd>
            <dt>{t('Duration')}</dt>
            <dd>
              {job.startedAt
                ? duration(
                    (job.finishedAt ? new Date(job.finishedAt).getTime() : Date.now()) -
                      new Date(job.startedAt).getTime(),
                  )
                : '—'}
            </dd>
          </dl>
        </div>
      </div>

      <JobLog jobId={id} active={active} />

      <div className="card mt">
        <div className="card-head">
          <h3>{t('Result files')}</h3>
          <span className="muted small">{t('Project files created or modified while the job ran')}</span>
        </div>
        {job.outputs?.length ? (
          <div className="list">
            {job.outputs.map((output: any) => (
              <div key={output.path} className="list-item">
                <span className="grow mono small">{output.path}</span>
                <span className="muted small">{bytes(output.size)}</span>
                <Link
                  className="btn sm ghost"
                  href={`/projects/${job.project.id}?file=${encodeURIComponent(output.path)}`}
                >
                  {t('Open')}
                </Link>
                <a
                  className="btn sm"
                  href={`/api/projects/${job.project.id}/files/raw${q({ path: output.path, download: 1 })}`}
                >
                  <Download size={13} />
                </a>
              </div>
            ))}
          </div>
        ) : (
          <div className="card-body muted small">
            {active ? t('Files will appear here as the job writes them.') : t('No files were written to the project.')}
          </div>
        )}
      </div>
    </div>
  );
}
