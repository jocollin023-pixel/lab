'use client';

import { Award, MessagesSquare, ThumbsUp } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ProjectCard } from '@/components/ProjectCard';
import { Avatar, Empty, ErrorPage, LoadingPage } from '@/components/ui';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-context';
import { ago } from '@/lib/format';

export default function ProfilePage() {
  const { username } = useParams<{ username: string }>();
  const { t, lang } = useApp();
  const [data, setData] = useState<any>(null);
  const [posts, setPosts] = useState<any[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .get(`/users/${username}`)
      .then(setData)
      .catch((e) => setError(e.message));
    api
      .get(`/forum/posts?author=${encodeURIComponent(username)}&sort=new`)
      .then((r) => setPosts(r.items))
      .catch(() => undefined);
  }, [username]);

  if (error) return <ErrorPage message={error} />;

  if (!data) return <LoadingPage />;

  const u = data.user;

  return (
    <div className="page">
      <div className="page-head">
        <Avatar name={u.username} avatar={u.avatar} size="lg" />
        <div>
          <h1>{u.displayName || u.username}</h1>
          <div className="sub">
            @{u.username} · {t('member since {d}', { d: new Date(u.createdAt).toLocaleDateString(lang) })}
          </div>
        </div>
        <div className="actions">
          <span className="badge accent" style={{ height: 28, fontSize: 13 }}>
            <Award size={14} /> {u.reputation} {t('reputation')}
          </span>
          {u.role === 'admin' && <span className="badge">{t('administrator')}</span>}
        </div>
      </div>
      {u.bio && <div className="card card-body mb">{u.bio}</div>}
      <div className="grid c3">
        <div style={{ gridColumn: 'span 2' }}>
          <h3>{t('Public projects')}</h3>
          {data.projects.length ? (
            <div className="grid cards">
              {data.projects.map((project: any) => (
                <ProjectCard key={project.id} p={project} />
              ))}
            </div>
          ) : (
            <div className="card">
              <Empty title={t('No public projects')} />
            </div>
          )}
        </div>
        <div>
          <h3>
            <MessagesSquare size={14} /> {t('Forum posts')}
          </h3>
          <div className="card list">
            {posts.length ? (
              posts.map((post) => (
                <Link key={post.id} href={`/forum/${post.id}`} className="list-item">
                  <div className="grow">
                    <div className="small title ellipsis">{post.title}</div>
                    <div className="muted small">
                      <ThumbsUp size={11} style={{ verticalAlign: -1 }} /> {Math.max(0, post.score)} ·{' '}
                      {ago(post.createdAt, lang)}
                    </div>
                  </div>
                </Link>
              ))
            ) : (
              <div className="card-body muted small">{t('No posts yet.')}</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
