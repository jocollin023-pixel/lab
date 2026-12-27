'use client';

import { FolderGit2, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { NewProjectModal } from '@/components/NewProjectModal';
import { ProjectCard } from '@/components/ProjectCard';
import { Empty, LoadingPage } from '@/components/ui';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-context';

export default function ProjectsPage() {
  const { t } = useApp();
  const [items, setItems] = useState<any[] | null>(null);
  const [archived, setArchived] = useState(false);
  const [filter, setFilter] = useState('');
  const [newOpen, setNewOpen] = useState(false);

  useEffect(() => {
    setItems(null);
    api
      .get(`/projects${archived ? '?archived=1' : ''}`)
      .then(setItems)
      .catch(() => setItems([]));
  }, [archived]);

  const shown = (items || []).filter((p) => !filter || p.name.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="page">
      <div className="page-head">
        <h1 className="slogan">{t('Keep thinking, Keep trying')}</h1>
        <div className="actions">
          <input
            placeholder={t('Filter projects…')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            style={{ width: 220 }}
          />
          <div className="seg">
            <button className={!archived ? 'active' : ''} onClick={() => setArchived(false)}>
              {t('Active')}
            </button>
            <button className={archived ? 'active' : ''} onClick={() => setArchived(true)}>
              {t('Archived')}
            </button>
          </div>
          <button className="btn primary" onClick={() => setNewOpen(true)}>
            <Plus size={16} /> {t('New project')}
          </button>
        </div>
      </div>
      {!items ? (
        <LoadingPage />
      ) : shown.length ? (
        <div className="grid cards">
          {shown.map((p) => (
            <ProjectCard key={p.id} p={p} />
          ))}
        </div>
      ) : (
        <div className="card">
          <Empty icon={<FolderGit2 size={36} />} title={archived ? t('No archived projects') : t('No projects yet')}>
            {!archived && <p>{t('Projects hold your scripts, notebooks, data and Git history.')}</p>}
          </Empty>
        </div>
      )}
      {newOpen && <NewProjectModal onClose={() => setNewOpen(false)} />}
    </div>
  );
}
