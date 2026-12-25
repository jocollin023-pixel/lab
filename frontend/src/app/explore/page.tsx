'use client';
import { Compass } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { ProjectCard } from '@/components/ProjectCard';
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

  useEffect(() => setQuery(initial), [initial]);
  useEffect(() => {
    setData(null);
    api.get('/projects/explore' + qs({ q: initial, sort, page })).then(setData).catch(() => setData({ items: [], total: 0 }));
  }, [initial, sort, page]);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="slogan">{t('Create amazing things together')}</h1>
          <div className="sub">{t('Public projects and notebooks shared by the community')}</div>
        </div>
      </div>
      <form className="row mb" onSubmit={(e) => { e.preventDefault(); setPage(1); router.push(`/explore?q=${encodeURIComponent(query)}`); }}>
        <input placeholder={t('Search by name, description or tag')} value={query} onChange={(e) => setQuery(e.target.value)} />
        <select value={sort} onChange={(e) => setSort(e.target.value)} style={{ width: 180 }}>
          <option value="updated">{t('Recently updated')}</option>
          <option value="stars">{t('Most stars')}</option>
          <option value="forks">{t('Most forks')}</option>
        </select>
        <button className="btn primary">{t('Search')}</button>
      </form>
      {!data ? <LoadingPage /> : data.items.length ? (
        <>
          <div className="grid cards">{data.items.map((p: any) => <ProjectCard key={p.id} p={p} />)}</div>
          <Pager page={page} total={data.total} pageSize={data.pageSize} onPage={setPage} />
        </>
      ) : (
        <div className="card"><Empty icon={<Compass size={36} />} title={t('No public projects found')} /></div>
      )}
    </div>
  );
}

export default function ExplorePage() {
  return <Suspense><Explore /></Suspense>;
}
