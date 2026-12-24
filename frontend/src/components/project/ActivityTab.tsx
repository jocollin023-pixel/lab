'use client';
import { Activity, Cpu, FileText, GitBranch, GitPullRequest, Users, NotebookPen } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-context';
import { ago } from '@/lib/format';
import { Empty, UserLink } from '../ui';

const ICON: Record<string, any> = { file: FileText, git: GitBranch, pr: GitPullRequest, job: Cpu, member: Users, link: Users, workspace: NotebookPen, run: Cpu };

export function ActivityTab({ project }: { project: any }) {
  const { t, lang } = useApp();
  const [items, setItems] = useState<any[] | null>(null);
  useEffect(() => { api.get(`/projects/${project.id}/activity`).then(setItems).catch(() => setItems([])); }, [project.id]);
  if (!items) return <div className="center"><span className="spinner" /></div>;
  if (!items.length) return <div className="card"><Empty icon={<Activity size={36} />} title={t('No activity yet')} /></div>;
  const contributors = Array.from(new Map(items.filter((i) => i.user).map((i) => [i.user.username, i.user])).values());
  return (
    <div className="grid c3">
      <div className="card card-body" style={{ gridColumn: 'span 2' }}>
        {items.map((a) => {
          const Icon = ICON[a.type.split('.')[0]] || Activity;
          return (
            <div key={a.id} className="timeline-item">
              <div className="icon"><Icon size={13} /></div>
              <div className="grow"><UserLink user={a.user} /> {a.message}<div className="muted small">{ago(a.createdAt, lang)}</div></div>
            </div>
          );
        })}
      </div>
      <div className="card">
        <div className="card-head"><h3>{t('Contributors')}</h3></div>
        <div className="list">{contributors.map((u: any) => <div key={u.username} className="list-item"><UserLink user={u} /></div>)}</div>
      </div>
    </div>
  );
}
