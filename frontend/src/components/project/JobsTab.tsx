'use client';

import { Cpu, Plus, RotateCcw, Square } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api, q } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useAction, useApp } from '@/lib/app-context';
import { ago, duration, stripAnsi } from '@/lib/format';
import { subscribe } from '@/lib/socket';
import { Alert, Card, Empty, Modal, StatusBadge } from '@/components/ui';

export function SubmitJobModal({
  projectId,
  initialCommand = '',
  onClose,
  onSubmitted,
}: {
  projectId?: string;
  initialCommand?: string;
  onClose: () => void;
  onSubmitted?: (j: any) => void;
}) {
  const { t } = useApp();
  const act = useAction();
  const router = useRouter();
  const [cfg, setCfg] = useState<{ provider: string; partitions: string[] }>({ provider: 'local', partitions: [] });
  const [quota, setQuota] = useState<any>(null);
  const [projects, setProjects] = useState<any[]>([]);
  const [scripts, setScripts] = useState<string[]>([]);
  const [f, setF] = useState({
    projectId: projectId || '',
    name: '',
    kind: 'python',
    command: initialCommand,
    cpu: 1,
    memoryMb: 1024,
    gpus: 0,
    timeLimitMin: 60,
    partition: '',
  });

  useEffect(() => {
    api
      .get('/jobs/config')
      .then(setCfg)
      .catch(() => undefined);
    api
      .get('/me/quota')
      .then((qq) => {
        setQuota(qq);
        setF((x) => ({
          ...x,
          cpu: Math.min(x.cpu, qq.cpu),
          memoryMb: Math.min(x.memoryMb, qq.memoryMb),
          timeLimitMin: Math.min(x.timeLimitMin, qq.jobTimeLimitMin),
        }));
      })
      .catch(() => undefined);

    if (!projectId)
      api
        .get('/projects')
        .then((ps) => {
          setProjects(ps);

          if (ps[0]) setF((x) => ({ ...x, projectId: x.projectId || ps[0].id }));
        })
        .catch(() => undefined);
  }, [projectId]);
  useEffect(() => {
    if (f.projectId)
      api
        .get(`/projects/${f.projectId}/files/all`)
        .then((all: string[]) => setScripts(all.filter((p) => p.endsWith('.py'))))
        .catch(() => setScripts([]));
  }, [f.projectId]);

  const submit = async () => {
    const result = await act(
      () => api.post('/jobs', { ...f, partition: f.partition || undefined }),
      t('Job submitted'),
    );

    if (result) {
      onClose();
      onSubmitted ? onSubmitted(result) : router.push(`/jobs/${result.id}`);
    }
  };

  return (
    <Modal
      title={t('Submit batch job')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button className="btn primary" disabled={!f.command.trim() || !f.projectId} onClick={submit}>
            {t('Submit')}
          </button>
        </>
      }
    >
      <Alert kind="info" className="small">
        {t('Batch jobs run independently of your browser and workspace. You will be notified when they finish.')} (
        {t('Scheduler')}: <b>{cfg.provider}</b>)
      </Alert>
      {!projectId && (
        <div className="field">
          <label>{t('Project')}</label>
          <select value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })}>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="field">
        <div className="seg mb">
          <button className={f.kind === 'python' ? 'active' : ''} onClick={() => setF({ ...f, kind: 'python' })}>
            {t('Python script')}
          </button>
          <button className={f.kind === 'shell' ? 'active' : ''} onClick={() => setF({ ...f, kind: 'shell' })}>
            {t('Shell command')}
          </button>
        </div>
        <label>{f.kind === 'python' ? t('Script and arguments') : t('Command')}</label>
        <input
          className="mono"
          list="job-scripts"
          value={f.command}
          onChange={(e) => setF({ ...f, command: e.target.value })}
          placeholder={f.kind === 'python' ? 'simulate.py --steps 100000' : 'python -m mypkg.train && echo done'}
        />
        <datalist id="job-scripts">
          {scripts.map((script) => (
            <option key={script} value={script} />
          ))}
        </datalist>
        <div className="hint">{t('Runs in the project directory with the project’s virtual environment, if any.')}</div>
      </div>
      <div className="field">
        <label>{t('Job name')}</label>
        <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder={t('optional')} />
      </div>
      <div className="grid c3">
        <div className="field">
          <label>{t('CPUs')}</label>
          <input
            type="number"
            min={0.25}
            step={0.25}
            max={quota?.cpu}
            value={f.cpu}
            onChange={(e) => setF({ ...f, cpu: Number(e.target.value) })}
          />
          <div className="hint">{t('max {n}', { n: quota?.cpu ?? '—' })}</div>
        </div>
        <div className="field">
          <label>{t('Memory (MB)')}</label>
          <input
            type="number"
            min={256}
            step={256}
            max={quota?.memoryMb}
            value={f.memoryMb}
            onChange={(e) => setF({ ...f, memoryMb: Number(e.target.value) })}
          />
          <div className="hint">{t('max {n}', { n: quota?.memoryMb ?? '—' })}</div>
        </div>
        <div className="field">
          <label>{t('Time limit (min)')}</label>
          <input
            type="number"
            min={1}
            max={quota?.jobTimeLimitMin}
            value={f.timeLimitMin}
            onChange={(e) => setF({ ...f, timeLimitMin: Number(e.target.value) })}
          />
          <div className="hint">{t('max {n}', { n: quota?.jobTimeLimitMin ?? '—' })}</div>
        </div>
      </div>
      <div className="field" style={{ maxWidth: 220 }}>
        <label>{t('GPUs')}</label>
        <input
          type="number"
          min={0}
          max={quota?.gpus ?? 0}
          step={1}
          value={f.gpus}
          disabled={!quota?.gpus}
          onChange={(e) => setF({ ...f, gpus: Math.max(0, Math.round(Number(e.target.value))) })}
        />
        <div className="hint">{quota?.gpus ? t('max {n}', { n: quota.gpus }) : t('Your grade has no GPUs')}</div>
      </div>
      {cfg.provider === 'slurm' && (
        <div className="field">
          <label>{t('Partition')}</label>
          <select value={f.partition} onChange={(e) => setF({ ...f, partition: e.target.value })}>
            <option value="">{t('Default')}</option>
            {cfg.partitions.map((partition) => (
              <option key={partition}>{partition}</option>
            ))}
          </select>
        </div>
      )}
    </Modal>
  );
}

/** Job states in which a job still holds resources and its page keeps refreshing */
const ACTIVE_STATUSES = ['queued', 'running'];

/** Refresh of the project's job list, and of a job shown inline (until it ends) */
const JOBS_POLL_MS = 5000;
const INLINE_JOB_POLL_MS = 3000;

export function JobsTable({ jobs, showProject }: { jobs: any[]; showProject?: boolean }) {
  const { t, lang } = useApp();

  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>{t('Job')}</th>
            {showProject && <th>{t('Project')}</th>}
            <th>{t('Status')}</th>
            <th>{t('Resources')}</th>
            <th>{t('Duration')}</th>
            <th>{t('Submitted')}</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((job) => (
            <tr key={job.id}>
              <td>
                <Link href={`/jobs/${job.id}`}>
                  <b>{job.name}</b>
                </Link>
                <div className="muted small mono ellipsis" style={{ maxWidth: 360 }}>
                  {job.command}
                </div>
              </td>
              {showProject && (
                <td className="small">
                  <Link href={`/projects/${job.project.id}`}>{job.project.name}</Link>
                </td>
              )}
              <td>
                <StatusBadge status={job.status} />
                {job.exitCode != null && job.status !== 'completed' && (
                  <span className="muted small"> ({job.exitCode})</span>
                )}
              </td>
              <td className="small muted nowrap">
                {job.cpu} CPU · {job.memoryMb} MB{job.gpus ? ` · ${job.gpus} GPU` : ''}
                {job.provider === 'slurm' && job.externalId ? ` · #${job.externalId}` : ''}
              </td>
              <td className="small nowrap">
                {job.startedAt
                  ? duration(
                      (job.finishedAt ? new Date(job.finishedAt).getTime() : Date.now()) -
                        new Date(job.startedAt).getTime(),
                    )
                  : '—'}
              </td>
              <td className="small muted nowrap">{ago(job.createdAt, lang)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function JobsTab({ project }: { project: any }) {
  const { t } = useApp();
  const { data: jobs } = useApi<any[]>('/jobs' + q({ projectId: project.id }), {
    fallback: [],
    poll: JOBS_POLL_MS,
  });
  const [open, setOpen] = useState(false);

  return (
    <Card
      title={t('Batch jobs')}
      icon={<Cpu size={14} />}
      actions={
        <>
          {project.canExecute && (
            <button className="btn sm primary" onClick={() => setOpen(true)}>
              <Plus size={14} /> {t('Submit job')}
            </button>
          )}
        </>
      }
    >
      {!jobs ? (
        <div className="card-body center">
          <span className="spinner" />
        </div>
      ) : jobs.length ? (
        <JobsTable jobs={jobs} />
      ) : (
        <Empty icon={<Cpu size={36} />} title={t('No jobs yet')}>
          <p>{t('Submit long-running scripts and simulations as batch jobs.')}</p>
        </Empty>
      )}
      {open && <SubmitJobModal projectId={project.id} onClose={() => setOpen(false)} />}
    </Card>
  );
}

/** Live-tailing log viewer for a job (stdout / stderr / slurm) */
export function JobLog({ jobId, active, compact }: { jobId: string; active: boolean; compact?: boolean }) {
  const { t } = useApp();
  const [stream, setStream] = useState<'stdout' | 'stderr' | 'slurm'>('stdout');
  const [text, setText] = useState('');
  const offset = useRef(0);
  const ref = useRef<HTMLPreElement>(null);

  useEffect(() => {
    let stop = false;

    offset.current = 0;
    setText('');

    const tick = async () => {
      const r = await api.get(`/jobs/${jobId}/logs` + q({ stream, offset: offset.current })).catch(() => null);

      if (stop || !r) return;

      if (r.content) {
        setText(
          (x) =>
            (offset.current === 0 && r.truncated ? `[… ${t('earlier output truncated')} …]\n` : x) +
            stripAnsi(r.content),
        );
        setTimeout(() => ref.current?.scrollTo(0, ref.current.scrollHeight), 10);
      }

      offset.current = r.offset;
    };

    tick();

    const i = setInterval(() => {
      if (active) tick();
    }, 1500);
    const final = setTimeout(tick, 2500);

    return () => {
      stop = true;
      clearInterval(i);
      clearTimeout(final);
    };
  }, [jobId, stream, active, t]);

  return (
    <div className="card">
      <div className="card-head">
        <div className="seg">
          {(['stdout', 'stderr', 'slurm'] as const).map((s) => (
            <button key={s} className={stream === s ? 'active' : ''} onClick={() => setStream(s)}>
              {s}
            </button>
          ))}
        </div>
        {active && (
          <span className="badge info">
            <span className="dot info pulse" /> {t('live')}
          </span>
        )}
        <div className="actions">
          <a className="btn sm" href={`/api/jobs/${jobId}/logs/download?stream=${stream}`}>
            {t('Download')}
          </a>
        </div>
      </div>
      <pre ref={ref} className="console" style={{ height: compact ? 260 : 460, background: 'var(--code-bg)' }}>
        {text || <span className="sys">{t('(no output yet)')}</span>}
      </pre>
    </div>
  );
}

/** Small helper used after env sync / pip install: shows job status and its log */
export function InlineJob({ jobId, onDone }: { jobId: string; onDone?: () => void }) {
  const { t } = useApp();
  const act = useAction();
  const reportedDone = useRef(false);
  const [polling, setPolling] = useState(true);

  // Polls only until the job ends; onDone fires once
  const { data: job, reload } = useApi(`/jobs/${jobId}`, {
    poll: polling ? INLINE_JOB_POLL_MS : undefined,
    onData: (answer: any) => {
      const running = ACTIVE_STATUSES.includes(answer.status);

      setPolling(running);

      if (!running && !reportedDone.current) {
        reportedDone.current = true;
        onDone?.();
      }
    },
  });

  useEffect(
    () => subscribe('job:' + jobId, { job: (update: any) => update.id === jobId && reload() }),
    [jobId, reload],
  );

  if (!job) return null;

  const active = ACTIVE_STATUSES.includes(job.status);

  return (
    <div className="mt">
      <div className="row mb">
        <b>{job.name}</b>
        <StatusBadge status={job.status} />
        <span className="grow" />
        {active && (
          <button className="btn sm danger" onClick={() => act(() => api.post(`/jobs/${jobId}/cancel`))}>
            <Square size={12} /> {t('Cancel')}
          </button>
        )}
        {!active && (
          <button className="btn sm" onClick={() => act(() => api.post(`/jobs/${jobId}/rerun`))}>
            <RotateCcw size={12} /> {t('Run again')}
          </button>
        )}
      </div>
      <JobLog jobId={jobId} active={active} compact />
    </div>
  );
}
