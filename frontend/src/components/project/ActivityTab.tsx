'use client';

import { Activity, Cpu, FileText, GitBranch, GitPullRequest, Users, NotebookPen } from 'lucide-react';
import { useApp } from '@/lib/app-context';
import { ago } from '@/lib/format';
import { usePaged } from '@/lib/paged';
import { Card, Empty, Pager, UserLink } from '@/components/ui';

const ICON: Record<string, any> = {
  file: FileText,
  git: GitBranch,
  pr: GitPullRequest,
  job: Cpu,
  member: Users,
  link: Users,
  workspace: NotebookPen,
  run: Cpu,
};

export function ActivityTab({ project }: { project: any }) {
  const { t, lang } = useApp();
  const { data, page, setPage } = usePaged(`/projects/${project.id}/activity`);

  if (!data)
    return (
      <div className="center">
        <span className="spinner" />
      </div>
    );

  if (!data.total)
    return (
      <div className="card">
        <Empty icon={<Activity size={36} />} title={t('No activity yet')} />
      </div>
    );

  const items = data.items;
  const contributors: any[] = data.contributors || [];

  return (
    <div className="grid c3">
      <div className="card" style={{ gridColumn: 'span 2', alignSelf: 'start' }}>
        <div className="card-body">
          {items.map((item) => {
            const Icon = ICON[item.type.split('.')[0]] || Activity;

            return (
              <div key={item.id} className="timeline-item">
                <div className="icon">
                  <Icon size={13} />
                </div>
                <div className="grow">
                  <UserLink user={item.user} /> {item.message}
                  <div className="muted small">{ago(item.createdAt, lang)}</div>
                </div>
              </div>
            );
          })}
        </div>
        <Pager page={page} total={data.total} pageSize={data.pageSize} onPage={setPage} />
      </div>
      <Card title={t('Contributors')} style={{ alignSelf: 'start' }}>
        <div className="list">
          {contributors.map((contributor: any) => (
            <div key={contributor.username} className="list-item">
              <UserLink user={contributor} />
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
