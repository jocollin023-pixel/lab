'use client';

import {
  Activity,
  ArrowRight,
  Check,
  Flag,
  Gauge,
  HardDrive,
  Layers,
  Megaphone,
  NotebookPen,
  ScrollText,
  Server,
  Settings,
  Users,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Card, Empty, ErrorPage, LoadingPage, Meter, Modal, Pager, StatusBadge, Tabs } from '@/components/ui';
import { api, q } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useAction, useApp } from '@/lib/app-context';
import { ago, bytes, dateTime, duration } from '@/lib/format';

type Tab = 'overview' | 'users' | 'grades' | 'settings' | 'workspaces' | 'storage' | 'moderation' | 'audit';

const TABS: Tab[] = ['overview', 'users', 'grades', 'settings', 'workspaces', 'storage', 'moderation', 'audit'];

export default function AdminPage() {
  const { t, user } = useApp();
  const [tab, setTab] = useState<Tab>('overview');

  // ?tab=grades (links from notifications)
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get('tab') as Tab;

    if (TABS.includes(v)) setTab(v);
  }, []);

  if (user?.role !== 'admin') return <ErrorPage message={t('Administrator access required.')} />;

  return (
    <div className="page wide" style={{ maxWidth: 1400 }}>
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'overview', label: t('Overview'), icon: <Gauge size={15} /> },
          { id: 'users', label: t('Users & quotas'), icon: <Users size={15} /> },
          { id: 'grades', label: t('Resource grades'), icon: <Layers size={15} /> },
          { id: 'settings', label: t('Platform settings'), icon: <Settings size={15} /> },
          { id: 'workspaces', label: t('Workspaces'), icon: <NotebookPen size={15} /> },
          { id: 'storage', label: t('Storage'), icon: <HardDrive size={15} /> },
          { id: 'moderation', label: t('Moderation'), icon: <Flag size={15} /> },
          { id: 'audit', label: t('Audit log'), icon: <ScrollText size={15} /> },
        ]}
      />
      {tab === 'overview' && <Overview />}
      {tab === 'users' && <UsersAdmin />}
      {tab === 'grades' && <GradesAdmin />}
      {tab === 'settings' && <SettingsAdmin />}
      {tab === 'workspaces' && <WorkspacesAdmin />}
      {tab === 'storage' && <StorageAdmin />}
      {tab === 'moderation' && <Moderation />}
      {tab === 'audit' && <Audit />}
    </div>
  );
}

/** Refresh of the monitoring overview */
const MONITORING_POLL_MS = 10_000;

function Overview() {
  const { t } = useApp();
  const { data: m } = useApi('/admin/monitoring', { poll: MONITORING_POLL_MS });

  if (!m) return <LoadingPage />;

  const memUsed = m.host.memTotal - m.host.memFree;

  return (
    <div className="col">
      <div className="grid c4">
        {[
          ['Users', m.counts.users],
          ['Projects', m.counts.projects],
          ['Running workspaces', m.counts.runningWorkspaces],
          ['Active jobs', m.counts.activeJobs],
        ].map(([l, v]) => (
          <div key={l as string} className="card stat">
            <div className="label">{t(l as string)}</div>
            <div className="value">{v}</div>
          </div>
        ))}
      </div>
      <div className="grid c3">
        <Card title={t('Control node')} icon={<Server size={14} />} padded>
          <dl className="kv">
            <dt>{t('Host')}</dt>
            <dd>{m.host.hostname}</dd>
            <dt>{t('System')}</dt>
            <dd>{m.host.platform}</dd>
            <dt>{t('Uptime')}</dt>
            <dd>{duration(m.host.uptimeSec * 1000)}</dd>
            <dt>Node.js</dt>
            <dd>{m.host.node}</dd>
            <dt>{t('Load')}</dt>
            <dd>
              {m.host.load.map((x: number) => x.toFixed(2)).join(' / ')} ({m.host.cpus} CPU)
            </dd>
          </dl>
          <div className="mt small">
            {t('Memory')}: {bytes(memUsed)} / {bytes(m.host.memTotal)}
          </div>
          <Meter value={memUsed} max={m.host.memTotal} />
          {m.disk && (
            <>
              <div className="mt small">
                {t('Data disk')}: {bytes(m.disk.totalBytes - m.disk.freeBytes)} / {bytes(m.disk.totalBytes)}
              </div>
              <Meter value={m.disk.totalBytes - m.disk.freeBytes} max={m.disk.totalBytes} />
            </>
          )}
          {m.pythons && (
            <>
              <h4 className="mt">{t('Python versions')}</h4>
              <div className="list admin-pythons">
                {m.pythons.map((python: any) => (
                  <div key={python.path} className="list-item" title={python.error || python.path}>
                    <span className="mono">{python.available ? `Python ${python.version}` : '—'}</span>
                    {python.default && <span className="badge accent">{t('default')}</span>}
                    {!python.available && <span className="badge err">{t('unavailable')}</span>}
                    <div className="muted small mono" style={{ wordBreak: 'break-all' }}>
                      {python.path}
                      {python.error ? ` · ${python.error}` : ''}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </Card>
        <div className="card" style={{ gridColumn: 'span 2' }}>
          <div className="card-head">
            <h3>
              <Activity size={14} /> {t('Compute nodes')}
            </h3>
            <span className="badge accent">{m.provider}</span>
          </div>
          {m.nodeError && (
            <Alert kind="err" style={{ margin: 12 }}>
              {m.nodeError}
            </Alert>
          )}
          <table className="table">
            <thead>
              <tr>
                <th>{t('Node')}</th>
                <th>{t('State')}</th>
                <th>{t('CPUs')}</th>
                <th>{t('Memory')}</th>
                <th>{t('GPUs')}</th>
                <th>{t('Partitions')}</th>
                <th>{t('Load')}</th>
              </tr>
            </thead>
            <tbody>
              {m.nodes.map((node: any) => (
                <tr key={node.name}>
                  <td className="mono">{node.name}</td>
                  <td>
                    <span
                      className={`badge ${/idle|up|mix|alloc/.test(node.state) ? 'ok' : /down|drain|fail/.test(node.state) ? 'err' : ''}`}
                    >
                      {node.state}
                    </span>
                  </td>
                  <td>{node.allocCpus != null ? `${node.allocCpus} / ${node.cpus}` : node.cpus}</td>
                  <td>{bytes(node.memoryMb * 1048576)}</td>
                  <td className="small">
                    {node.gpus ? node.gpus : '—'}
                    {node.gpuDevices?.map((gpuDevice: any) => (
                      <div key={gpuDevice.index} className="muted nowrap" title={`${gpuDevice.utilization}%`}>
                        #{gpuDevice.index} {gpuDevice.name} · {bytes(gpuDevice.memoryUsedMb * 1048576)} /{' '}
                        {bytes(gpuDevice.memoryMb * 1048576)}
                      </div>
                    ))}
                  </td>
                  <td className="small">{node.partitions}</td>
                  <td>{node.cpuLoad?.toFixed?.(2) ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="grid c2">
        <Card title={t('Jobs by status')}>
          <div className="card-body row wrap">
            {m.jobsByStatus.map((jobsByStatu: any) => (
              <span key={jobsByStatu.status} className="row">
                <StatusBadge status={jobsByStatu.status} /> <b>{jobsByStatu.count}</b>
              </span>
            ))}
            {!m.jobsByStatus.length && <span className="muted">{t('No jobs yet.')}</span>}
          </div>
        </Card>
        <Card title={t('Package registry')}>
          <div className="card-body small">
            {m.registry.url} ·{' '}
            {m.registry.reachable ? (
              <span className="badge ok">{t('online')}</span>
            ) : (
              <span className="badge err">{t('unreachable')}</span>
            )}{' '}
            · {t('service key')}: {m.registry.serviceToken ? t('configured') : t('not set')}
          </div>
        </Card>
      </div>
    </div>
  );
}

function UsersAdmin() {
  const { t, lang, user: me } = useApp();
  const act = useAction();
  const [query, setQuery] = useState('');
  const [users, setUsers] = useState<any[] | null>(null);
  const [edit, setEdit] = useState<any>(null);
  const [creating, setCreating] = useState(false);
  const [grades, setGrades] = useState<any[]>([]);

  useEffect(() => {
    api
      .get('/admin/settings')
      .then((s) => setGrades(s.grades || []))
      .catch(() => undefined);
  }, []);

  const load = useCallback(
    () =>
      api
        .get('/admin/users' + q({ q: query }))
        .then(setUsers)
        .catch(() => setUsers([])),
    [query],
  );

  useEffect(() => {
    const h = setTimeout(load, 200);

    return () => clearTimeout(h);
  }, [load]);

  return (
    <div className="card">
      <div className="card-head">
        <input
          placeholder={t('Search users…')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ width: 260, height: 30 }}
        />
        <div className="actions">
          <button className="btn sm primary" onClick={() => setCreating(true)}>
            {t('Create user')}
          </button>
        </div>
      </div>
      {!users ? (
        <LoadingPage />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{t('User')}</th>
                <th>{t('Email')}</th>
                <th>{t('Role')}</th>
                <th>{t('Status')}</th>
                <th>{t('Grade')}</th>
                <th>{t('Last login')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {users.map((user) => (
                <tr key={user.id}>
                  <td>
                    <b>{user.username}</b>
                    <div className="muted small">{user.displayName}</div>
                  </td>
                  <td className="small">{user.email}</td>
                  <td>
                    <select
                      className="sm"
                      value={user.role}
                      disabled={user.id === me?.id}
                      style={{ width: 110 }}
                      onChange={async (e) => {
                        if (await act(() => api.put(`/admin/users/${user.id}`, { role: e.target.value }))) load();
                      }}
                    >
                      {['admin', 'user', 'guest'].map((r) => (
                        <option key={r} value={r}>
                          {t(r)}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <StatusBadge status={user.status} />
                  </td>
                  <td className="small nowrap">
                    <select
                      className="sm"
                      value={user.grade || 'basic'}
                      style={{ width: 120 }}
                      onChange={async (e) => {
                        if (
                          await act(
                            () => api.put(`/admin/users/${user.id}/grade`, { grade: e.target.value }),
                            t('Grade changed'),
                          )
                        )
                          load();
                      }}
                    >
                      {grades.map((grade) => (
                        <option key={grade.id} value={grade.id}>
                          {grade.name}
                        </option>
                      ))}
                    </select>
                    {user.quota && (
                      <span
                        className="badge accent"
                        title={t('An individual quota overrides the grade')}
                        style={{ marginLeft: 6 }}
                      >
                        {t('custom')}
                      </span>
                    )}
                  </td>
                  <td className="small muted">{user.lastLoginAt ? ago(user.lastLoginAt, lang) : '—'}</td>
                  <td style={{ textAlign: 'right' }} className="nowrap">
                    <button className="btn sm" onClick={() => setEdit(user)}>
                      {t('Manage')}
                    </button>{' '}
                    {user.id !== me?.id && (
                      <button
                        className={`btn sm ${user.status === 'active' ? 'danger' : ''}`}
                        onClick={async () => {
                          if (
                            confirm(
                              user.status === 'active'
                                ? t('Suspend {u}? Their workspaces will be stopped.', { u: user.username })
                                : t('Reactivate {u}?', { u: user.username }),
                            ) &&
                            (await act(() =>
                              api.put(`/admin/users/${user.id}`, {
                                status: user.status === 'active' ? 'suspended' : 'active',
                              }),
                            ))
                          )
                            load();
                        }}
                      >
                        {user.status === 'active' ? t('Suspend') : t('Reactivate')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && (
        <UserModal
          u={edit}
          onClose={() => {
            setEdit(null);
            load();
          }}
        />
      )}
      {creating && (
        <CreateUserModal
          onClose={() => {
            setCreating(false);
            load();
          }}
        />
      )}
    </div>
  );
}

function UserModal({ u, onClose }: { u: any; onClose: () => void }) {
  const { t } = useApp();
  const act = useAction();
  const [usage, setUsage] = useState<any>(null);
  const [password, setPassword] = useState('');
  const [quota, setQuota] = useState<any>(null);
  const fields = GRADE_FIELDS;

  useEffect(() => {
    api
      .get(`/admin/users/${u.id}/usage`)
      .then((x) => {
        setUsage(x);
        setQuota(x.quota);
      })
      .catch(() => undefined);
  }, [u.id]);

  return (
    <Modal title={t('Manage {u}', { u: u.username })} onClose={onClose} size="lg">
      {usage && (
        <div className="grid c3 mb">
          <div className="card stat">
            <div className="label">{t('Storage')}</div>
            <div className="value" style={{ fontSize: 18 }}>
              {bytes(usage.storageBytes)}
            </div>
            <Meter value={usage.storageBytes} max={usage.quota.storageMb * 1048576} />
          </div>
          <div className="card stat">
            <div className="label">{t('Active jobs')}</div>
            <div className="value">{usage.activeJobs}</div>
          </div>
          <div className="card stat">
            <div className="label">{t('Workspaces')}</div>
            <div className="value">{usage.workspaces}</div>
          </div>
        </div>
      )}
      <h4>
        {t('Resource quota')}{' '}
        {quota &&
          (quota.custom ? (
            <span className="badge accent">{t('custom')}</span>
          ) : (
            <span className="badge">{t('{grade} grade', { grade: quota.gradeName })}</span>
          ))}
      </h4>
      <p className="muted small">{t("Saving makes an individual quota that overrides the user's grade.")}</p>
      {quota && (
        <>
          <div className="grid c4">
            {fields.map(([k, l]) => (
              <div key={k} className="field">
                <label>{t(l)}</label>
                <input
                  type="number"
                  value={quota[k]}
                  onChange={(e) => setQuota({ ...quota, [k]: Number(e.target.value) })}
                />
              </div>
            ))}
          </div>
          <div className="row">
            <button
              className="btn primary"
              onClick={async () => {
                const result = await act(() => api.put(`/admin/users/${u.id}/quota`, quota), t('Quota saved'));

                if (result) setQuota(result);
              }}
            >
              {t('Save quota')}
            </button>
            {quota.custom && (
              <button
                className="btn"
                onClick={async () => {
                  const result = await act(
                    () => api.put(`/admin/users/${u.id}/quota`, { reset: true }),
                    t("The grade's limits apply again"),
                  );

                  if (result) setQuota(result);
                }}
              >
                {t("Use the grade's limits")}
              </button>
            )}
          </div>
        </>
      )}
      <hr />
      <h4>{t('Reset password')}</h4>
      <div className="row">
        <input
          type="password"
          placeholder={t('New password (min. 8 characters)')}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <button
          className="btn"
          disabled={password.length < 8}
          onClick={async () => {
            if (await act(() => api.put(`/admin/users/${u.id}`, { password }), t('Password changed'))) setPassword('');
          }}
        >
          {t('Set password')}
        </button>
      </div>
    </Modal>
  );
}

function CreateUserModal({ onClose }: { onClose: () => void }) {
  const { t } = useApp();
  const act = useAction();
  const [f, setF] = useState({ username: '', email: '', displayName: '', password: '', role: 'user' });

  return (
    <Modal
      title={t('Create user')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button
            className="btn primary"
            onClick={async () => {
              if (await act(() => api.post('/admin/users', f), t('User created'))) onClose();
            }}
          >
            {t('Create')}
          </button>
        </>
      }
    >
      <div className="grid c2">
        <div className="field">
          <label>{t('Username')}</label>
          <input value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} />
        </div>
        <div className="field">
          <label>{t('Display name')}</label>
          <input value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} />
        </div>
      </div>
      <div className="field">
        <label>{t('Email')}</label>
        <input value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
      </div>
      <div className="grid c2">
        <div className="field">
          <label>{t('Password')}</label>
          <input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
        </div>
        <div className="field">
          <label>{t('Role')}</label>
          <select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>
            {['user', 'admin', 'guest'].map((r) => (
              <option key={r} value={r}>
                {t(r)}
              </option>
            ))}
          </select>
        </div>
      </div>
    </Modal>
  );
}

function SettingsAdmin() {
  const { t, refreshSettings } = useApp();
  const act = useAction();
  const { data: s, setData: setS } = useApi('/admin/settings');
  const [ann, setAnn] = useState({ title: '', body: '' });

  if (!s) return <LoadingPage />;

  const save = async () => {
    if (await act(() => api.put('/admin/settings', s), t('Settings saved'))) refreshSettings();
  };

  return (
    <div className="grid c2" style={{ alignItems: 'start' }}>
      <Card title={t('General')} padded>
        <div className="field">
          <label>{t('Platform language')}</label>
          <select value={s.language} onChange={(e) => setS({ ...s, language: e.target.value })}>
            <option value="en">English</option>
            <option value="ru">Русский</option>
          </select>
          <div className="hint">{t('Applies to every user. Only administrators can change it.')}</div>
        </div>
        <div className="field">
          <label>{t('Platform name')}</label>
          <input value={s.siteName} onChange={(e) => setS({ ...s, siteName: e.target.value })} />
        </div>
        <div className="field">
          <label>{t('Announcement banner')}</label>
          <input
            value={s.announcement}
            onChange={(e) => setS({ ...s, announcement: e.target.value })}
            placeholder={t('Shown at the top of every page (empty = hidden)')}
          />
        </div>
        <label className="check mb">
          <input
            type="checkbox"
            checked={s.registrationOpen}
            onChange={(e) => setS({ ...s, registrationOpen: e.target.checked })}
          />{' '}
          {t('Allow self-registration')}
        </label>
        <label className="check mb">
          <input
            type="checkbox"
            checked={s.guestAccess}
            onChange={(e) => setS({ ...s, guestAccess: e.target.checked })}
          />{' '}
          {t('Allow guests (not logged in) to view public projects and the forum')}
        </label>
        <div className="field">
          <label>{t('Isolation of user code')}</label>
          {s.sandbox === 'bwrap' ? (
            <Alert kind="ok">
              {t(
                "On: the terminal, scripts, jobs and notebook kernels run in a sandbox (bubblewrap) that only sees the project's files.",
              )}
            </Alert>
          ) : (
            <Alert kind="warn">
              {t(
                "Off: this server cannot isolate user code (bubblewrap is only available on Linux). Scripts, notebooks and the terminal run with the platform's operating-system permissions.",
              )}
            </Alert>
          )}
        </div>
        {s.sandbox !== 'bwrap' && (
          <label className="check mb">
            <input
              type="checkbox"
              checked={!!s.allowUnsandboxedTerminal}
              onChange={(e) => setS({ ...s, allowUnsandboxedTerminal: e.target.checked })}
            />{' '}
            {t(
              'Allow the terminal without isolation (trusted users only: it can read and change every file on the server the platform can)',
            )}
          </label>
        )}
        <button className="btn primary" onClick={save}>
          {t('Save settings')}
        </button>
      </Card>
      <div className="col">
        <Card title={t('Send announcement')} icon={<Megaphone size={14} />} padded>
          <div className="field">
            <label>{t('Title')}</label>
            <input value={ann.title} onChange={(e) => setAnn({ ...ann, title: e.target.value })} />
          </div>
          <div className="field">
            <label>{t('Message')}</label>
            <textarea rows={3} value={ann.body} onChange={(e) => setAnn({ ...ann, body: e.target.value })} />
          </div>
          <button
            className="btn"
            disabled={!ann.title}
            onClick={async () => {
              if (
                confirm(t('Send this notification to all users?')) &&
                (await act(() => api.post('/admin/announce', ann), t('Announcement sent')))
              )
                setAnn({ title: '', body: '' });
            }}
          >
            {t('Notify all users')}
          </button>
        </Card>
      </div>
    </div>
  );
}

const GRADE_FIELDS: [string, string][] = [
  ['cpu', 'CPUs'],
  ['memoryMb', 'Memory (MB)'],
  ['gpus', 'GPUs'],
  ['storageMb', 'Storage (MB)'],
  ['maxConcurrentJobs', 'Concurrent jobs'],
  ['maxWorkspaces', 'Concurrent workspaces'],
  ['workspaceTimeLimitMin', 'Workspace time limit (min)'],
  ['jobTimeLimitMin', 'Job time limit (min)'],
];

/** The three resource grades and users' requests to move up */
function GradesAdmin() {
  const { t, lang } = useApp();
  const act = useAction();
  const [grades, setGrades] = useState<any[] | null>(null);
  const [status, setStatus] = useState('pending');
  const { data: requests, reload: loadRequests } = useApi<any[]>('/admin/grade-requests' + q({ status }), {
    fallback: [],
  });
  const [notes, setNotes] = useState<Record<string, string>>({});

  useEffect(() => {
    api
      .get('/admin/settings')
      .then((s) => setGrades(s.grades))
      .catch(() => undefined);
  }, []);

  const name = (id: string) => grades?.find((grade) => grade.id === id)?.name || id;
  const setField = (i: number, k: string, v: any) =>
    setGrades((gs) => gs!.map((g, j) => (j === i ? { ...g, [k]: v } : g)));

  const save = async () => {
    const result = await act(() => api.put('/admin/settings', { grades }), t('Grades saved'));

    if (result) setGrades(result.grades);
  };

  const decide = async (id: string, approve: boolean) => {
    if (
      await act(
        () => api.post(`/admin/grade-requests/${id}/${approve ? 'approve' : 'reject'}`, { note: notes[id] || '' }),
        approve ? t('Request approved') : t('Request declined'),
      )
    )
      loadRequests();
  };

  if (!grades) return <LoadingPage />;

  return (
    <div className="col">
      <Card title={t('Resource grades')} icon={<Layers size={14} />} padded>
        <p className="muted small">
          {t(
            'Every user has one of three grades. CPUs, memory and GPUs are what a user may hold at once across their kernel servers and jobs; storage is the total size of the projects they own. Users can ask for a higher grade.',
          )}
        </p>
        <div className="table-wrap">
          <table className="table grades-table">
            <thead>
              <tr>
                <th />
                {grades.map((grade, i) => (
                  <th key={grade.id}>
                    <input
                      value={grade.name}
                      onChange={(e) => setField(i, 'name', e.target.value)}
                      aria-label={t('Grade name')}
                    />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {GRADE_FIELDS.map(([k, l]) => (
                <tr key={k}>
                  <td className="nowrap">{t(l)}</td>
                  {grades.map((grade, i) => (
                    <td key={grade.id}>
                      <input
                        type="number"
                        min={k === 'gpus' ? 0 : k === 'cpu' ? 0.25 : 1}
                        step={k === 'cpu' ? 0.25 : 1}
                        value={grade[k]}
                        onChange={(e) => setField(i, k, Number(e.target.value))}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button className="btn primary mt" onClick={save}>
          {t('Save grades')}
        </button>
      </Card>
      <Card
        title={t('Upgrade requests')}
        actions={
          <>
            <select value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: 160 }}>
              {['pending', 'approved', 'rejected', 'cancelled', 'all'].map((x) => (
                <option key={x} value={x}>
                  {t(x === 'all' ? 'All' : x)}
                </option>
              ))}
            </select>
          </>
        }
      >
        {!requests ? (
          <LoadingPage />
        ) : !requests.length ? (
          <Empty title={status === 'pending' ? t('No pending requests') : t('No requests')} />
        ) : (
          <div className="grade-requests">
            {requests.map((request) => (
              <div key={request.id} className="grade-request">
                <div className="row between wrap">
                  <div>
                    <Link href={`/u/${request.user?.username}`}>
                      <b>{request.user?.username}</b>
                    </Link>
                    <span className="muted small"> · {ago(request.createdAt, lang)}</span>
                  </div>
                  <div className="row small">
                    <span className="badge">{name(request.fromGrade)}</span>
                    <ArrowRight size={13} />
                    <span className="badge accent">{name(request.toGrade)}</span>
                    {request.status !== 'pending' && <StatusBadge status={request.status} />}
                  </div>
                </div>
                <div className="grade-reason">{request.reason}</div>
                {request.status === 'pending' ? (
                  <div className="row wrap">
                    <input
                      className="grow"
                      placeholder={t('Note to the user (optional)')}
                      value={notes[request.id] || ''}
                      onChange={(e) => setNotes({ ...notes, [request.id]: e.target.value })}
                    />
                    <button className="btn primary sm" onClick={() => decide(request.id, true)}>
                      <Check size={13} /> {t('Approve')}
                    </button>
                    <button className="btn sm danger" onClick={() => decide(request.id, false)}>
                      <X size={13} /> {t('Decline')}
                    </button>
                  </div>
                ) : request.adminNote ? (
                  <div className="muted small">
                    {t('Note')}: {request.adminNote}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

function WorkspacesAdmin() {
  const { t, lang } = useApp();
  const act = useAction();
  const { data: rows, reload: load } = useApi<any[]>('/admin/workspaces', { fallback: [] });

  return (
    <div className="card">
      {!rows ? (
        <LoadingPage />
      ) : rows.length ? (
        <table className="table">
          <thead>
            <tr>
              <th>{t('User')}</th>
              <th>{t('Project')}</th>
              <th>{t('Status')}</th>
              <th>{t('Resources')}</th>
              <th>{t('Host')}</th>
              <th>{t('Started')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>{row.user}</td>
                <td>
                  <Link href={`/projects/${row.project.id}`}>{row.project.name}</Link>
                </td>
                <td>
                  <StatusBadge status={row.status} />
                </td>
                <td className="small">
                  {row.cpu} CPU · {row.memoryMb} MB
                </td>
                <td className="small mono">
                  {row.host}:{row.port}{' '}
                  <span className="muted">
                    ({row.provider} {row.externalId})
                  </span>
                </td>
                <td className="small muted">{ago(row.startedAt, lang)}</td>
                <td>
                  <button
                    className="btn sm danger"
                    onClick={async () => {
                      if (await act(() => api.post(`/workspaces/${row.id}/stop`), t('Workspace stopped'))) load();
                    }}
                  >
                    {t('Stop')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <Empty icon={<NotebookPen size={36} />} title={t('No running workspaces')} />
      )}
    </div>
  );
}

function StorageAdmin() {
  const { t } = useApp();
  const { data: rows } = useApi<any[]>('/admin/storage', { fallback: [] });

  return (
    <div className="card">
      {!rows ? (
        <LoadingPage />
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>{t('User')}</th>
              <th>{t('Used')}</th>
              <th>{t('Quota')}</th>
              <th style={{ width: '35%' }} />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>{row.username}</td>
                <td>{bytes(row.usedBytes)}</td>
                <td>{bytes(row.quotaMb * 1048576)}</td>
                <td>
                  <Meter value={row.usedBytes} max={row.quotaMb * 1048576} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Moderation() {
  const { t, lang } = useApp();
  const act = useAction();
  const [status, setStatus] = useState('open');
  const { data: rows, reload: load } = useApi<any[]>(`/forum/reports?status=${status}`, { fallback: [] });

  return (
    <div className="card">
      <div className="card-head">
        <div className="seg">
          {['open', 'resolved', 'dismissed', 'all'].map((s) => (
            <button key={s} className={status === s ? 'active' : ''} onClick={() => setStatus(s)}>
              {t(s)}
            </button>
          ))}
        </div>
      </div>
      {!rows ? (
        <LoadingPage />
      ) : rows.length ? (
        <table className="table">
          <thead>
            <tr>
              <th>{t('Content')}</th>
              <th>{t('Reason')}</th>
              <th>{t('Reporter')}</th>
              <th>{t('When')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>
                  <span className="badge">{t(row.targetType)}</span>{' '}
                  {row.postId ? <Link href={`/forum/${row.postId}`}>{row.excerpt}</Link> : row.excerpt}
                </td>
                <td className="small">{row.reason}</td>
                <td className="small">{row.reporter.username}</td>
                <td className="small muted">{ago(row.createdAt, lang)}</td>
                <td className="nowrap">
                  {row.status === 'open' ? (
                    <>
                      <button
                        className="btn sm danger"
                        onClick={async () => {
                          if (await act(() => api.post(`/forum/reports/${row.id}`, { removeContent: true }))) load();
                        }}
                      >
                        {t('Remove content')}
                      </button>{' '}
                      <button
                        className="btn sm"
                        onClick={async () => {
                          if (await act(() => api.post(`/forum/reports/${row.id}`, { status: 'dismissed' }))) load();
                        }}
                      >
                        {t('Dismiss')}
                      </button>
                    </>
                  ) : (
                    <StatusBadge status={row.status} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <Empty icon={<Flag size={36} />} title={t('No reports')} />
      )}
    </div>
  );
}

function Audit() {
  const { t, lang } = useApp();
  const [f, setF] = useState({ action: '', username: '' });
  const [page, setPage] = useState(1);
  const [data, setData] = useState<any>(null);

  useEffect(() => {
    const h = setTimeout(
      () =>
        api
          .get('/admin/audit' + q({ ...f, page }))
          .then(setData)
          .catch(() => undefined),
      250,
    );

    return () => clearTimeout(h);
  }, [f, page]);

  return (
    <div className="card">
      <div className="card-head">
        <input
          placeholder={t('Action (e.g. login, job, project)')}
          value={f.action}
          onChange={(e) => {
            setPage(1);
            setF({ ...f, action: e.target.value });
          }}
          style={{ width: 240, height: 30 }}
        />
        <input
          placeholder={t('Username')}
          value={f.username}
          onChange={(e) => {
            setPage(1);
            setF({ ...f, username: e.target.value });
          }}
          style={{ width: 160, height: 30 }}
        />
        <div className="actions">
          <a className="btn sm" href={'/api/admin/audit.csv' + q(f)}>
            {t('Export CSV')}
          </a>
        </div>
      </div>
      {!data ? (
        <LoadingPage />
      ) : (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{t('Time')}</th>
                  <th>{t('User')}</th>
                  <th>{t('Action')}</th>
                  <th>{t('Target')}</th>
                  <th>IP</th>
                  <th>{t('Details')}</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((item: any) => (
                  <tr key={item.id}>
                    <td className="small nowrap">{dateTime(item.createdAt, lang)}</td>
                    <td className="small">{item.username || '—'}</td>
                    <td>
                      <code>{item.action}</code>
                    </td>
                    <td className="small mono ellipsis" style={{ maxWidth: 220 }}>
                      {item.target}
                    </td>
                    <td className="small muted">{item.ip}</td>
                    <td className="small muted mono ellipsis" style={{ maxWidth: 300 }}>
                      {Object.keys(item.meta || {}).length ? JSON.stringify(item.meta) : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={page} total={data.total} pageSize={data.pageSize} onPage={setPage} />
        </>
      )}
    </div>
  );
}
