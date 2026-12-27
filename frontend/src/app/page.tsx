'use client';

import { Activity, Bell, Cpu, FolderGit2, HardDrive, MessagesSquare, Plus, Rocket, TerminalSquare } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { NewProjectModal } from '@/components/NewProjectModal';
import { Alert, Card, Empty, LoadingPage, Meter, Pager, StatusBadge } from '@/components/ui';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-context';
import { ago, bytes } from '@/lib/format';
import { usePaged } from '@/lib/paged';

export default function Dashboard() {
  const { t, user, lang } = useApp();
  const [d, setD] = useState<any>(null);
  const [newOpen, setNewOpen] = useState(false);
  const activity = usePaged(user ? '/dashboard/activity' : null);

  useEffect(() => {
    if (user)
      api
        .get('/dashboard')
        .then(setD)
        .catch(() => setD({}));
  }, [user]);

  if (!user || !d) return <LoadingPage />;

  const q = d.usage?.quota || {};

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="slogan">{t('Think Deep, Try New, Build More')}</h1>
        </div>
        <div className="actions">
          <Link href="/explore" className="btn">
            {t('Explore projects')}
          </Link>
          <button className="btn primary" onClick={() => setNewOpen(true)}>
            <Plus size={16} /> {t('New project')}
          </button>
        </div>
      </div>

      {d.invitations > 0 && (
        <Alert kind="info" className="row between">
          <span>{t('You have {n} pending project invitation(s).', { n: d.invitations })}</span>
          <Link href="/invitations" className="btn sm">
            {t('Review')}
          </Link>
        </Alert>
      )}

      <div className="grid c4 mb">
        <div className="card stat">
          <div className="label">
            <FolderGit2 size={12} /> {t('Projects')}
          </div>
          <div className="value">{d.recentProjects?.length ?? 0}</div>
          <div className="meta">{t('recently active')}</div>
        </div>
        <div className="card stat">
          <div className="label">
            <TerminalSquare size={12} /> {t('Workspaces')}
          </div>
          <div className="value">
            {d.workspaces?.length ?? 0} <span className="muted small">/ {q.maxWorkspaces}</span>
          </div>
          <div className="meta">{t('running')}</div>
        </div>
        <div className="card stat">
          <div className="label">
            <Cpu size={12} /> {t('Active jobs')}
          </div>
          <div className="value">
            {d.usage?.activeJobs ?? 0} <span className="muted small">/ {q.maxConcurrentJobs}</span>
          </div>
          <div className="meta">
            {t('{cpu} CPU · {mem} memory per job', { cpu: q.cpu, mem: bytes((q.memoryMb || 0) * 1048576) })}
          </div>
        </div>
        <div className="card stat">
          <div className="label">
            <HardDrive size={12} /> {t('Storage')}
          </div>
          <div className="value" style={{ fontSize: 20 }}>
            {bytes(d.usage?.storageBytes || 0)}
          </div>
          <Meter value={d.usage?.storageBytes || 0} max={(q.storageMb || 1) * 1048576} />
          <div className="meta">{t('of {q}', { q: bytes((q.storageMb || 0) * 1048576) })}</div>
        </div>
      </div>

      <div className="grid c3">
        <Card
          title={t('Recent projects')}
          actions={
            <>
              <Link href="/projects" className="btn sm ghost">
                {t('View all')}
              </Link>
            </>
          }
          style={{ gridColumn: 'span 2' }}
        >
          <div className="list">
            {d.recentProjects?.length ? (
              d.recentProjects.map((recentProject: any) => (
                <Link key={recentProject.id} href={`/projects/${recentProject.id}`} className="list-item">
                  <FolderGit2 size={18} className="muted" />
                  <div className="grow">
                    <div className="title">{recentProject.name}</div>
                    <div className="muted small ellipsis">{recentProject.description || t('No description')}</div>
                  </div>
                  <span className={`badge ${recentProject.visibility === 'public' ? 'info' : ''}`}>
                    {t(recentProject.visibility)}
                  </span>
                  <span className="muted small nowrap">{ago(recentProject.updatedAt, lang)}</span>
                </Link>
              ))
            ) : (
              <Empty icon={<Rocket size={36} />} title={t('No projects yet')}>
                <button className="btn primary mt-s" onClick={() => setNewOpen(true)}>
                  <Plus size={16} /> {t('Create your first project')}
                </button>
              </Empty>
            )}
          </div>
        </Card>

        <Card title={t('Running kernel servers')}>
          <div className="list">
            {d.workspaces?.length ? (
              d.workspaces.map((workspace: any) => (
                <Link key={workspace.id} href={`/projects/${workspace.project.id}`} className="list-item">
                  <StatusBadge status={workspace.status} />
                  <div className="grow ellipsis">{workspace.project.name}</div>
                  <span className="muted small">{workspace.cpu} CPU</span>
                </Link>
              ))
            ) : (
              <div className="card-body muted small">
                {t('No running kernel servers. Open a notebook in a project and run a cell.')}
              </div>
            )}
          </div>
        </Card>

        <Card
          title={t('Recent jobs')}
          icon={<Cpu size={14} />}
          actions={
            <>
              <Link href="/jobs" className="btn sm ghost">
                {t('View all')}
              </Link>
            </>
          }
          style={{ gridColumn: 'span 2' }}
        >
          <div className="table-wrap">
            {d.jobs?.length ? (
              <table className="table">
                <tbody>
                  {d.jobs.map((job: any) => (
                    <tr key={job.id}>
                      <td>
                        <Link href={`/jobs/${job.id}`}>{job.name}</Link>
                        <div className="muted small mono ellipsis" style={{ maxWidth: 340 }}>
                          {job.command}
                        </div>
                      </td>
                      <td className="muted small">{job.project.name}</td>
                      <td>
                        <StatusBadge status={job.status} />
                      </td>
                      <td className="muted small nowrap">{ago(job.createdAt, lang)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="card-body muted small">
                {t('No jobs yet. Submit long-running scripts from a project’s Jobs tab.')}
              </div>
            )}
          </div>
        </Card>

        <Card
          title={t('Notifications')}
          icon={<Bell size={14} />}
          actions={
            <>
              <Link href="/notifications" className="btn sm ghost">
                {t('All')}
              </Link>
            </>
          }
        >
          <div className="list">
            {d.notifications?.length ? (
              d.notifications.map((notification: any) => (
                <Link key={notification.id} href={notification.link || '/notifications'} className="list-item">
                  <div className="grow">
                    <div className="small">{notification.title}</div>
                    <div className="muted small">{ago(notification.createdAt, lang)}</div>
                  </div>
                </Link>
              ))
            ) : (
              <div className="card-body muted small">{t('You are all caught up.')}</div>
            )}
          </div>
        </Card>

        <Card title={t('Activity in your projects')} icon={<Activity size={14} />} style={{ gridColumn: 'span 2' }}>
          <div className="card-body">
            {activity.data?.items.length ? (
              activity.data.items.map((item: any) => (
                <div key={item.id} className="timeline-item">
                  <div className="icon">
                    <Activity size={13} />
                  </div>
                  <div className="grow">
                    <b>{item.user?.username || t('system')}</b> {item.message}{' '}
                    <Link href={`/projects/${item.projectId}`} className="small">
                      {item.projectName}
                    </Link>
                    <div className="muted small">{ago(item.createdAt, lang)}</div>
                  </div>
                </div>
              ))
            ) : activity.data ? (
              <div className="muted small">{t('No activity yet.')}</div>
            ) : (
              <div className="center">
                <span className="spinner" />
              </div>
            )}
          </div>
          {activity.data && (
            <Pager
              page={activity.page}
              total={activity.data.total}
              pageSize={activity.data.pageSize}
              onPage={activity.setPage}
            />
          )}
        </Card>

        <Card
          title={t('Community')}
          icon={<MessagesSquare size={14} />}
          actions={
            <>
              <Link href="/forum" className="btn sm ghost">
                {t('Forum')}
              </Link>
            </>
          }
        >
          <div className="list">
            {d.forum?.length ? (
              d.forum.map((p: any) => (
                <Link key={p.id} href={`/forum/${p.id}`} className="list-item">
                  <div className="grow">
                    <div className="small title ellipsis">{p.title}</div>
                    <div className="muted small">
                      {t('{n} replies', { n: p.replyCount })} · {ago(p.lastActivityAt, lang)}
                    </div>
                  </div>
                </Link>
              ))
            ) : (
              <div className="card-body muted small">{t('No discussions yet.')}</div>
            )}
          </div>
        </Card>
      </div>

      {newOpen && <NewProjectModal onClose={() => setNewOpen(false)} />}
    </div>
  );
}
