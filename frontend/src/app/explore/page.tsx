'use client';

import { Compass, LayoutGrid, List } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { ProjectCard, ProjectRow } from '@/components/ProjectCard';
import { Empty, LoadingPage, Pager } from '@/components/ui';
import { api, q as qs } from '@/lib/api';
import { useApp } from '@/lib/app-context';

function Explore() {
  const { t } = useApp();
  const params = useSearchParams();
  const router = useRouter();
  const initial = params?.get('q') || '';
  const [query, setQuery] = useState(initial);
  const [sort, setSort] = useState('updated');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<any>(null);
  // list (default) or cards, remembered in this browser
  const [view, setView] = useState<'list' | 'grid'>('list');

  useEffect(() => {
    if (localStorage.getItem('labx.exploreView') === 'grid') setView('grid');
  }, []);

  const pickView = (v: 'list' | 'grid') => {
    setView(v);
    localStorage.setItem('labx.exploreView', v);
  };

  useEffect(() => setQuery(initial), [initial]);
  useEffect(() => {
    setData(null);
    api
      .get('/projects/explore' + qs({ q: initial, sort, page }))
      .then(setData)
      .catch(() => setData({ items: [], total: 0 }));
  }, [initial, sort, page]);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="slogan">{t('Create amazing things together')}</h1>
          <div className="sub">{t('Public projects and notebooks shared by the community')}</div>
        </div>
      </div>
      <form
        className="row mb"
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          router.push(`/explore?q=${encodeURIComponent(query)}`);
        }}
      >
        <input
          placeholder={t('Search by name, description or tag')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select value={sort} onChange={(e) => setSort(e.target.value)} style={{ width: 180 }}>
          <option value="updated">{t('Recently updated')}</option>
          <option value="stars">{t('Most stars')}</option>
          <option value="forks">{t('Most forks')}</option>
        </select>
        <button className="btn primary">{t('Search')}</button>
        <div className="seg" role="group" aria-label={t('View')}>
          <button
            type="button"
            className={view === 'list' ? 'active' : ''}
            title={t('List')}
            aria-label={t('List')}
            onClick={() => pickView('list')}
          >
            <List size={15} />
          </button>
          <button
            type="button"
            className={view === 'grid' ? 'active' : ''}
            title={t('Cards')}
            aria-label={t('Cards')}
            onClick={() => pickView('grid')}
          >
            <LayoutGrid size={15} />
          </button>
        </div>
      </form>
      {!data ? (
        <LoadingPage />
      ) : data.items.length ? (
        <>
          {view === 'list' ? (
            <div className="card">
              <div className="card-head">
                <span className="muted small">{t('{n} projects', { n: data.total })}</span>
              </div>
              <div className="project-list">
                {data.items.map((item: any) => (
                  <ProjectRow key={item.id} p={item} />
                ))}
              </div>
              <Pager page={page} total={data.total} pageSize={data.pageSize} onPage={setPage} />
            </div>
          ) : (
            <>
              <div className="grid cards">
                {data.items.map((item: any) => (
                  <ProjectCard key={item.id} p={item} />
                ))}
              </div>
              <Pager page={page} total={data.total} pageSize={data.pageSize} onPage={setPage} />
            </>
          )}
        </>
      ) : (
        <div className="card">
          <Empty icon={<Compass size={36} />} title={t('No public projects found')} />
        </div>
      )}
    </div>
  );
}

export default function ExplorePage() {
  return (
    <Suspense>
      <Explore />
    </Suspense>
  );
}
