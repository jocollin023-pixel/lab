'use client';
import { GitFork, Lock, Globe, Star } from 'lucide-react';
import Link from 'next/link';
import { useApp } from '@/lib/app-context';
import { ago } from '@/lib/format';

export function ProjectCard({ p }: { p: any }) {
  const { t, lang } = useApp();
  return (
    <Link href={`/projects/${p.id}`} className="card link card-body" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="row">
        {p.visibility === 'public' ? <Globe size={15} className="muted" /> : <Lock size={15} className="muted" />}
        <b className="grow ellipsis">{p.name}</b>
        {p.myRole && <span className="badge">{t(p.myRole)}</span>}
        {p.archived && <span className="badge warn">{t('archived')}</span>}
      </div>
      <div className="muted small" style={{ minHeight: 38, overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>
        {p.description || t('No description')}
      </div>
      {p.tags?.length > 0 && <div className="row wrap" style={{ gap: 4 }}>{p.tags.map((tg: string) => <span key={tg} className="tag">{tg}</span>)}</div>}
      <div className="row muted small" style={{ marginTop: 'auto' }}>
        {p.owner && <span>{p.owner.username}</span>}
        <span className="grow" />
        <span title={t('Stars')}><Star size={12} /> {p.starCount}</span>
        <span title={t('Forks')}><GitFork size={12} /> {p.forkCount}</span>
        <span>{ago(p.updatedAt, lang)}</span>
      </div>
    </Link>
  );
}
