'use client';

import { CheckCircle2, MessagesSquare, Pin, Plus, Lock, ThumbsUp } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { Card, Empty, LoadingPage, Pager } from '@/components/ui';
import { api, q } from '@/lib/api';
import { useApp } from '@/lib/app-context';
import { ago } from '@/lib/format';

function Forum() {
  const { t, lang, user } = useApp();
  const params = useSearchParams();
  const router = useRouter();
  const category = params?.get('category') || '';
  const tag = params?.get('tag') || '';
  const [sort, setSort] = useState('activity');
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [page, setPage] = useState(1);
  const [cats, setCats] = useState<any[]>([]);
  const [tags, setTags] = useState<any[]>([]);
  const [data, setData] = useState<any>(null);

  useEffect(() => {
    api
      .get('/forum/categories')
      .then(setCats)
      .catch(() => undefined);
    api
      .get('/forum/tags')
      .then(setTags)
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    setData(null);
    api
      .get('/forum/posts' + q({ category, tag, sort, q: submitted, page }))
      .then(setData)
      .catch(() => setData({ items: [], total: 0 }));
  }, [category, tag, sort, submitted, page]);

  const catName = (c: any) => (lang === 'ru' ? c.nameRu : c.nameEn);
  const current = cats.find((c) => c.slug === category);

  const nav = (p: Record<string, string>) => {
    setPage(1);
    router.push('/forum' + q({ category, tag, ...p }));
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="slogan">{t('Create amazing things together')}</h1>
          <div className="sub">
            {current ? (
              <>
                <b>{catName(current)}</b> · {lang === 'ru' ? current.descriptionRu : current.descriptionEn}
              </>
            ) : (
              t('Ask questions, share knowledge and discuss technical results')
            )}
          </div>
        </div>
        <div className="actions">
          {user && (
            <Link href={`/forum/new${category ? `?category=${category}` : ''}`} className="btn primary">
              <Plus size={16} /> {t('New discussion')}
            </Link>
          )}
        </div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: '1fr 280px', alignItems: 'start' }}>
        <div className="card">
          <div className="card-head" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div className="seg">
              {[
                ['activity', t('Active')],
                ['new', t('Newest')],
                ['top', t('Top')],
                ['unanswered', t('Unanswered')],
              ].map(([v, l]) => (
                <button
                  key={v}
                  className={sort === v ? 'active' : ''}
                  onClick={() => {
                    setSort(v);
                    setPage(1);
                  }}
                >
                  {l}
                </button>
              ))}
            </div>
            {tag && (
              <span className="tag">
                #{tag}{' '}
                <a onClick={() => nav({ tag: '' })} style={{ cursor: 'pointer' }}>
                  ×
                </a>
              </span>
            )}
            <form
              className="row"
              style={{ marginLeft: 'auto' }}
              onSubmit={(e) => {
                e.preventDefault();
                setPage(1);
                setSubmitted(query);
              }}
            >
              <input
                placeholder={t('Search discussions…')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                style={{ width: 220, height: 30 }}
              />
            </form>
          </div>
          {!data ? (
            <LoadingPage />
          ) : data.items.length ? (
            <>
              {data.items.map((item: any) => (
                <div key={item.id} className="post-row">
                  <div className="num" title={t('Like')}>
                    <b>{Math.max(0, item.score)}</b>
                    <ThumbsUp size={12} />
                  </div>
                  <div className={`num ${item.acceptedReplyId ? 'answered' : ''}`}>
                    <b>{item.replyCount}</b>
                    {item.acceptedReplyId ? <CheckCircle2 size={11} /> : null} {t('replies')}
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <Link href={`/forum/${item.id}`} className="title">
                      {item.pinned && <Pin size={13} style={{ marginRight: 4 }} />}
                      {item.locked && <Lock size={13} style={{ marginRight: 4 }} />}
                      {item.title}
                    </Link>
                    <div className="excerpt">{item.body}</div>
                    <div className="row wrap small muted" style={{ gap: 6 }}>
                      <span className="badge">{catName(item.category)}</span>
                      {item.tags.map((tg: string) => (
                        <a key={tg} className="tag" onClick={() => nav({ tag: tg })} style={{ cursor: 'pointer' }}>
                          {tg}
                        </a>
                      ))}
                      <span className="grow" />
                      <Link href={`/u/${item.author.username}`}>{item.author.username}</Link> ·{' '}
                      {ago(item.lastActivityAt, lang)}
                    </div>
                  </div>
                </div>
              ))}
              <Pager
                page={page}
                total={data.total}
                pageSize={data.pageSize}
                onPage={(p) => {
                  setPage(p);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
              />
            </>
          ) : (
            <Empty icon={<MessagesSquare size={36} />} title={t('No discussions yet')} />
          )}
        </div>

        <div className="col">
          <Card title={t('Categories')}>
            <div className="list">
              <a
                className="list-item"
                style={{ cursor: 'pointer', fontWeight: !category ? 600 : 400 }}
                onClick={() => nav({ category: '' })}
              >
                <span className="grow">{t('All categories')}</span>
              </a>
              {cats.map((c) => (
                <a
                  key={c.id}
                  className="list-item"
                  style={{
                    cursor: 'pointer',
                    fontWeight: category === c.slug ? 600 : 400,
                    background: category === c.slug ? 'var(--bg-active)' : undefined,
                  }}
                  onClick={() => nav({ category: c.slug })}
                >
                  <span className="grow small">{catName(c)}</span>
                  <span className="badge">{c.postCount}</span>
                </a>
              ))}
            </div>
          </Card>
          {tags.length > 0 && (
            <Card title={t('Popular tags')}>
              <div className="card-body row wrap" style={{ gap: 6 }}>
                {tags.map((tg) => (
                  <a key={tg.name} className="tag" onClick={() => nav({ tag: tg.name })} style={{ cursor: 'pointer' }}>
                    {tg.name} <span className="muted">{tg.count}</span>
                  </a>
                ))}
              </div>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

export default function ForumPage() {
  return (
    <Suspense>
      <Forum />
    </Suspense>
  );
}
