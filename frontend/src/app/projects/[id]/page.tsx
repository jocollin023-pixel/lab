'use client';

import {
  Activity,
  Boxes,
  Code2,
  Cpu,
  GitBranch,
  GitFork,
  Globe,
  Lock,
  MessageCircle,
  MessagesSquare,
  Settings,
  Star,
  TerminalSquare,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { ActivityTab } from '@/components/project/ActivityTab';
import { ChatPanel } from '@/components/project/ChatPanel';
import { CodeTab } from '@/components/project/CodeTab';
import { EnvTab } from '@/components/project/EnvTab';
import { GitTab, GitSection } from '@/components/project/GitTab';
import { JobsTab } from '@/components/project/JobsTab';
import { MembersTab } from '@/components/project/MembersTab';
import { SettingsTab } from '@/components/project/SettingsTab';
import { TerminalView } from '@/components/Terminal';
import { Empty, LoadingPage, PromptModal, Tabs, TopbarPortal } from '@/components/ui';
import { api } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useAction, useApp } from '@/lib/app-context';
import { useProjectChat } from '@/lib/chat';

type Tab = 'code' | 'terminal' | 'git' | 'jobs' | 'environment' | 'activity' | 'members' | 'settings';

function ProjectPage() {
  const { id } = useParams<{ id: string }>();
  const search = useSearchParams();
  const router = useRouter();
  const { t, user } = useApp();
  const act = useAction();
  const { data: project, setData: setProject, error, reload: load } = useApi(`/projects/${id}`);
  const TABS: Tab[] = ['code', 'terminal', 'git', 'jobs', 'environment', 'activity', 'members', 'settings'];
  // pull requests live in the Git tab (old links: ?tab=pulls&pr=N)
  const [gitSection] = useState<GitSection | undefined>(() =>
    search?.get('tab') === 'pulls' || search?.get('pr') ? 'pulls' : undefined,
  );
  const [tab, setTabState] = useState<Tab>(() => {
    const q = search?.get('tab');

    if (q === 'pulls') return 'git';

    return TABS.includes(q as Tab) ? (q as Tab) : 'code';
  });
  const [openFile, setOpenFile] = useState<string | null>(search?.get('file') || null);
  const [forking, setForking] = useState(false);
  const [codeKey, setCodeKey] = useState(0);
  const [chatOpen, setChatOpen] = useState(search?.get('chat') === '1');
  const [activeFile, setActiveFile] = useState<string | null>(null);

  const chat = useProjectChat(project?.canChat ? project.id : null);

  // Tabs show their names when the top bar has room, otherwise only icons (the bar never scrolls).
  // Measured, because the room depends on the project and user names: collapse when the row overflows,
  // expand again once it has the width the labelled tabs needed.
  // (callback ref: the bar is rendered through a portal that mounts after this page)
  const [barEl, setBarEl] = useState<HTMLDivElement | null>(null);
  const [compactTabs, setCompactTabs] = useState(false);
  const neededRef = useRef(0);
  const checkBar = useCallback(() => {
    if (!barEl) return;

    setCompactTabs((compact) => {
      if (!compact && barEl.scrollWidth > barEl.clientWidth + 1) {
        neededRef.current = barEl.scrollWidth;

        return true;
      }

      if (compact && neededRef.current && barEl.clientWidth >= neededRef.current) return false;

      return compact;
    });
  }, [barEl]);

  useLayoutEffect(() => {
    if (!barEl || typeof ResizeObserver === 'undefined') return;

    const ro = new ResizeObserver(checkBar);

    ro.observe(barEl);

    return () => ro.disconnect();
  }, [barEl, checkBar]);
  // the tabs or names can change without the bar resizing
  useLayoutEffect(() => {
    checkBar();
  });

  const setTab = (tb: Tab) => {
    setTabState(tb);

    const params = new URLSearchParams(window.location.search);

    params.set('tab', tb);
    params.delete('pr');
    window.history.replaceState(null, '', `?${params.toString()}`);
  };

  if (error)
    return (
      <div className="page">
        <div className="card">
          <Empty title={t('Project not available')}>
            <p>{error}</p>
            <Link href="/explore">{t('Explore public projects')}</Link>
          </Empty>
        </div>
      </div>
    );

  if (!project) return <LoadingPage />;

  const role = project.myRole;
  const member = ['owner', 'admin', 'editor', 'viewer'].includes(role) && user;
  const isAdmin = ['owner', 'admin'].includes(role);

  const tabs: { id: Tab; label: string; icon: React.ReactNode }[] = [
    { id: 'code', label: t('Code'), icon: <Code2 size={15} /> },
    ...(project.canExecute
      ? [{ id: 'terminal' as Tab, label: t('Terminal'), icon: <TerminalSquare size={15} /> }]
      : []),
    { id: 'git', label: t('Git'), icon: <GitBranch size={15} /> },
    ...(member
      ? [
          { id: 'jobs' as Tab, label: t('Jobs'), icon: <Cpu size={15} /> },
          { id: 'environment' as Tab, label: t('Environment'), icon: <Boxes size={15} /> },
        ]
      : []),
    { id: 'activity', label: t('Activity'), icon: <Activity size={15} /> },
    ...(member ? [{ id: 'members' as Tab, label: t('Sharing'), icon: <Users size={15} /> }] : []),
    ...(isAdmin ? [{ id: 'settings' as Tab, label: t('Settings'), icon: <Settings size={15} /> }] : []),
  ];

  return (
    <div className="page wide">
      <TopbarPortal>
        <div className="proj-bar" ref={setBarEl}>
          {project.visibility === 'public' ? (
            <Globe size={18} className="muted" />
          ) : (
            <Lock size={18} className="muted" />
          )}
          <div
            className="proj-bar-title"
            title={[
              `${project.owner?.username} / ${project.name}`,
              project.description,
              project.forkedFrom && `${t('forked from')} ${project.forkedFrom.name}`,
            ]
              .filter(Boolean)
              .join('\n')}
          >
            <h1>
              {project.name}
              {project.archived && (
                <span className="badge warn" style={{ marginLeft: 8 }}>
                  {t('archived')}
                </span>
              )}
            </h1>
            <div className="proj-role">{t(role || 'viewer')}</div>
          </div>
          <div className="proj-bar-tabs">
            <Tabs tabs={tabs} value={tab} onChange={setTab} iconOnly={compactTabs} />
          </div>
          {chat && (
            <button
              className={`btn sm chat-toggle ${chatOpen ? 'active' : ''}`}
              onClick={() => setChatOpen((o) => !o)}
              title={t('Project chat')}
              aria-label={t('Project chat')}
              aria-pressed={chatOpen}
            >
              <MessageCircle size={14} />
              {!compactTabs && <span>{t('Chat')}</span>}
              {chat.unread > 0 && !chatOpen && (
                <span className="chat-unread">{chat.unread > 99 ? '99+' : chat.unread}</span>
              )}
              {!(chat.unread > 0 && !chatOpen) && chat.online.length > 1 && (
                <span className="chat-online-count" title={chat.online.map((u) => u.username).join(', ')}>
                  {chat.online.length}
                </span>
              )}
            </button>
          )}
          <div className="proj-bar-actions">
            {project.visibility === 'public' && (
              <Link className="btn sm" href={`/forum/new?projectId=${project.id}`}>
                <MessagesSquare size={14} /> <span className="btn-label">{t('Discuss')}</span>
              </Link>
            )}
            {user && (
              <button
                className="btn sm"
                onClick={async () => {
                  const result = await act(() => api.post(`/projects/${id}/star`));

                  if (result)
                    setProject({
                      ...project,
                      starred: result.starred,
                      starCount: project.starCount + (result.starred ? 1 : -1),
                    });
                }}
              >
                <Star size={14} fill={project.starred ? 'currentColor' : 'none'} /> {project.starCount}
              </button>
            )}
            {user && (project.visibility === 'public' || member) && (
              <button className="btn sm" onClick={() => setForking(true)} title={t('Fork')}>
                <GitFork size={14} /> <span className="btn-label">{t('Fork')} · </span>
                {project.forkCount}
              </button>
            )}
          </div>
        </div>
      </TopbarPortal>

      {tab === 'code' && (
        <CodeTab key={codeKey} project={project} initialFile={openFile} onActiveFile={setActiveFile} />
      )}
      {chat && chatOpen && (
        <ChatPanel
          chat={chat}
          onClose={() => setChatOpen(false)}
          currentFile={tab === 'code' ? activeFile : null}
          onOpenFile={(p) => {
            setOpenFile(p);
            setTab('code');
          }}
          canModerate={isAdmin}
        />
      )}
      {tab === 'terminal' && <TerminalView projectId={project.id} />}
      {tab === 'git' && (
        <GitTab
          project={project}
          onChanged={() => setCodeKey((k) => k + 1)}
          initialSection={gitSection}
          initialPr={search?.get('pr') ? Number(search.get('pr')) : null}
        />
      )}
      {tab === 'jobs' && <JobsTab project={project} />}
      {tab === 'environment' && <EnvTab project={project} />}
      {tab === 'activity' && <ActivityTab project={project} />}
      {tab === 'members' && <MembersTab project={project} />}
      {tab === 'settings' && <SettingsTab project={project} onSaved={load} />}

      {forking && (
        <PromptModal
          title={t('Fork project')}
          label={t('Name of your copy')}
          initial={project.name}
          submitLabel={t('Fork')}
          onClose={() => setForking(false)}
          onSubmit={async (name) => {
            setForking(false);

            const result = await act(() => api.post(`/projects/${id}/fork`, { name }), t('Project forked'));

            if (result) router.push(`/projects/${result.id}`);
          }}
        />
      )}
    </div>
  );
}

export default function Page() {
  return (
    <Suspense>
      <ProjectPage />
    </Suspense>
  );
}
