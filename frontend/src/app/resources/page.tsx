'use client';

import { ArrowUpCircle, Check, Clock, Cpu, Gauge, HardDrive, MemoryStick, Microchip } from 'lucide-react';
import { useState } from 'react';
import { Alert, Card, LoadingPage, Meter, Modal, StatusBadge } from '@/components/ui';
import { api } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useAction, useApp } from '@/lib/app-context';
import { ago, bytes } from '@/lib/format';

const ORDER = ['basic', 'standard', 'advanced'];

/** The user's resource grade, what they use of it, and requests for a higher grade */
export default function ResourcesPage() {
  const { t, lang } = useApp();
  const act = useAction();
  const { data: d, reload: load } = useApi('/me/resources');
  const [asking, setAsking] = useState<any>(null);
  const [reason, setReason] = useState('');

  if (!d) return <LoadingPage />;

  const { quota, usage, grades } = d;
  const current = ORDER.indexOf(d.grade);
  const pending = d.requests.find((request: any) => request.status === 'pending');
  const gname = (id: string) => grades.find((grade: any) => grade.id === id)?.name || id;

  const submit = async () => {
    if (
      await act(
        () => api.post('/me/grade-requests', { toGrade: asking.id, reason }),
        t('Request sent to the administrators'),
      )
    ) {
      setAsking(null);
      setReason('');
      load();
    }
  };

  const meters: { icon: React.ReactNode; label: string; used: number; max: number; fmt: (v: number) => string }[] = [
    { icon: <Cpu size={15} />, label: t('CPUs'), used: usage.cpu, max: quota.cpu, fmt: (v) => String(v) },
    {
      icon: <MemoryStick size={15} />,
      label: t('Memory'),
      used: usage.memoryMb,
      max: quota.memoryMb,
      fmt: (v) => bytes(v * 1048576),
    },
    { icon: <Microchip size={15} />, label: t('GPUs'), used: usage.gpus, max: quota.gpus, fmt: (v) => String(v) },
    {
      icon: <HardDrive size={15} />,
      label: t('Storage'),
      used: usage.storageBytes,
      max: quota.storageMb * 1048576,
      fmt: (v) => bytes(v),
    },
  ];

  return (
    <div className="page" style={{ maxWidth: 1000 }}>
      <div className="col">
        <div className="card">
          <div className="card-head">
            <h3>
              <Gauge size={14} /> {t('{grade} grade', { grade: quota.gradeName })}
            </h3>
            {quota.custom && (
              <span
                className="badge accent"
                title={t('An administrator set individual limits for you; they apply instead of your grade.')}
              >
                {t('custom limits')}
              </span>
            )}
          </div>
          <div className="card-body">
            <div className="grid c4">
              {meters.map((meter) => (
                <div key={meter.label} className="usage">
                  <div className="row small muted">
                    {meter.icon} {meter.label}
                  </div>
                  <div className="usage-value">
                    {meter.fmt(meter.used)} <span className="muted small">/ {meter.fmt(meter.max)}</span>
                  </div>
                  <Meter value={meter.used} max={meter.max || 1} />
                </div>
              ))}
            </div>
            <div className="row wrap small muted mt">
              <span>
                {t('Kernel servers')}: <b>{usage.workspaces}</b> / {quota.maxWorkspaces}
              </span>
              <span>·</span>
              <span>
                {t('Jobs')}: <b>{usage.jobs}</b> / {quota.maxConcurrentJobs}
              </span>
              <span>·</span>
              <span>
                {t('Time limits')}:{' '}
                {t('kernel server {a} min, job {b} min', { a: quota.workspaceTimeLimitMin, b: quota.jobTimeLimitMin })}
              </span>
            </div>
            <p className="muted small mt" style={{ marginBottom: 0 }}>
              {t(
                'Kernel servers and jobs hold the CPUs, memory and GPUs they were started with until they stop. Nothing can start while your projects use more storage than your grade allows.',
              )}
            </p>
          </div>
        </div>

        {pending && (
          <Alert kind="info" className="row between">
            <span>
              <Clock size={14} style={{ verticalAlign: -2 }} />{' '}
              {t('You asked for the {grade} grade {when}. An administrator will review it.', {
                grade: gname(pending.toGrade),
                when: ago(pending.createdAt, lang),
              })}
            </span>
            <button
              className="btn sm"
              onClick={async () => {
                if (await act(() => api.del(`/me/grade-requests/${pending.id}`), t('Request cancelled'))) load();
              }}
            >
              {t('Cancel request')}
            </button>
          </Alert>
        )}

        <div className="grid c3 grades">
          {grades.map((grade: any, i: number) => (
            <div key={grade.id} className={`card grade-card ${i === current ? 'current' : ''}`}>
              <div className="card-head">
                <h3>{grade.name}</h3>
                {i === current && (
                  <span className="badge accent">
                    <Check size={12} /> {t('Your grade')}
                  </span>
                )}
              </div>
              <div className="card-body">
                <dl className="kv">
                  <dt>{t('CPUs')}</dt>
                  <dd>{grade.cpu}</dd>
                  <dt>{t('Memory')}</dt>
                  <dd>{bytes(grade.memoryMb * 1048576)}</dd>
                  <dt>{t('GPUs')}</dt>
                  <dd>{grade.gpus || '—'}</dd>
                  <dt>{t('Storage')}</dt>
                  <dd>{bytes(grade.storageMb * 1048576)}</dd>
                  <dt>{t('Kernel servers')}</dt>
                  <dd>{grade.maxWorkspaces}</dd>
                  <dt>{t('Concurrent jobs')}</dt>
                  <dd>{grade.maxConcurrentJobs}</dd>
                  <dt>{t('Job time limit')}</dt>
                  <dd>{Math.round((grade.jobTimeLimitMin / 60) * 10) / 10} h</dd>
                </dl>
                {i > current && (
                  <button className="btn primary sm mt" disabled={!!pending} onClick={() => setAsking(grade)}>
                    <ArrowUpCircle size={14} /> {t('Request this grade')}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
        {d.serverGpus === 0 && quota.gpus > 0 && (
          <div className="muted small">
            {t('This server has no GPUs of its own; GPU jobs need a cluster with GPU nodes.')}
          </div>
        )}

        {d.requests.length > 0 && (
          <Card title={t('Your requests')}>
            <table className="table">
              <tbody>
                {d.requests.map((request: any) => (
                  <tr key={request.id}>
                    <td className="nowrap">
                      {gname(request.fromGrade)} → <b>{gname(request.toGrade)}</b>
                    </td>
                    <td className="small">
                      {request.reason}
                      {request.adminNote && (
                        <div className="muted">
                          {t('Administrator')}: {request.adminNote}
                        </div>
                      )}
                    </td>
                    <td>
                      <StatusBadge status={request.status} />
                    </td>
                    <td className="small muted nowrap">{ago(request.createdAt, lang)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}
      </div>

      {asking && (
        <Modal
          title={t('Request the {grade} grade', { grade: asking.name })}
          onClose={() => setAsking(null)}
          footer={
            <>
              <button className="btn" onClick={() => setAsking(null)}>
                {t('Cancel')}
              </button>
              <button className="btn primary" disabled={reason.trim().length < 5} onClick={submit}>
                {t('Send request')}
              </button>
            </>
          }
        >
          <p className="muted small">
            {t(
              '{cpu} CPUs, {mem} memory, {gpus} GPUs and {storage} storage. Administrators decide; you get a notification.',
              {
                cpu: asking.cpu,
                mem: bytes(asking.memoryMb * 1048576),
                gpus: asking.gpus,
                storage: bytes(asking.storageMb * 1048576),
              },
            )}
          </p>
          <div className="field">
            <label>{t('What do you need it for?')}</label>
            <textarea
              rows={4}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t('e.g. training a model on a 30 GB dataset for my thesis')}
              autoFocus
            />
          </div>
        </Modal>
      )}
    </div>
  );
}
