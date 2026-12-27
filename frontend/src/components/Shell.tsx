'use client';

import {
  Bell,
  BookOpen,
  Boxes,
  Compass,
  Cpu,
  FolderGit2,
  Gauge,
  LayoutDashboard,
  LogOut,
  MessagesSquare,
  Moon,
  Pin,
  PinOff,
  Settings,
  Shield,
  Sun,
  UserRound,
  Mail,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-context';
import { Avatar, Dropdown, LoadingPage } from '@/components/ui';

const PUBLIC_PATHS = ['/login', '/register'];

export function Shell({ children }: { children: React.ReactNode }) {
  const { user, loading, settings, t, theme, toggleTheme, unread, refreshUser } = useApp();
  const path = usePathname() || '/';
  const router = useRouter();
  // The sidebar is a slim icon rail that opens over the page on hover or keyboard focus; it can be pinned open
  const [pinned, setPinned] = useState(false);

  useEffect(() => {
    setPinned(localStorage.getItem('pylab.sidebarPinned') === '1');
  }, []);

  // Pages can add rows to the top bar (project tabs): publish its real height for full-height layouts
  const topbarRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const el = topbarRef.current;

    if (!el || typeof ResizeObserver === 'undefined') return;

    const ro = new ResizeObserver(() =>
      document.documentElement.style.setProperty('--topbar-h', `${el.offsetHeight}px`),
    );

    ro.observe(el);

    return () => ro.disconnect();
  }, [user, loading]);

  const togglePin = () =>
    setPinned((p) => {
      localStorage.setItem('pylab.sidebarPinned', p ? '0' : '1');

      return !p;
    });

  const isAuthPage = PUBLIC_PATHS.includes(path);
  const guestAllowed =
    path.startsWith('/explore') || path.startsWith('/forum') || path.startsWith('/u/') || path.startsWith('/projects/');

  useEffect(() => {
    if (loading || isAuthPage) return;

    if (!user && !(guestAllowed && settings.guestAccess)) {
      router.replace(`/login?next=${encodeURIComponent(path)}`);
    }
  }, [loading, user, isAuthPage, guestAllowed, settings.guestAccess, path, router]);

  // The page's name, shown on the left of the top bar. A project page shows its own header there instead.
  const projectPage = /^\/projects\/[^/]+/.test(path);
  const sections: [string, string, React.ReactNode][] = [
    ['/projects', t('Projects'), <FolderGit2 size={18} />],
    ['/explore', t('Explore'), <Compass size={18} />],
    ['/jobs', t('Jobs'), <Cpu size={18} />],
    ['/packages', t('Packages'), <Boxes size={18} />],
    ['/forum', t('Community'), <MessagesSquare size={18} />],
    ['/notifications', t('Notifications'), <Bell size={18} />],
    ['/invitations', t('Invitations'), <Mail size={18} />],
    ['/resources', t('Resources'), <Gauge size={18} />],
    ['/settings', t('Settings'), <Settings size={18} />],
    ['/admin', t('Admin console'), <Shield size={18} />],
    ['/u/', t('Profile'), <UserRound size={18} />],
    ['/join', t('Invitations'), <Mail size={18} />],
  ];
  const section =
    path === '/'
      ? (['/', t('Dashboard'), <LayoutDashboard size={18} key="d" />] as const)
      : sections.find(([p]) => path.startsWith(p));
  const pageTitle = projectPage ? null : section;
  const pageName = pageTitle?.[1];

  useEffect(() => {
    document.title = pageName ? `${pageName} · ${settings.siteName}` : settings.siteName;
  }, [settings.siteName, pageName]);

  if (isAuthPage) return <>{children}</>;

  if (loading) return <LoadingPage />;

  if (!user && !(guestAllowed && settings.guestAccess)) return <LoadingPage />;

  const nav = [
    { href: '/', label: t('Dashboard'), icon: <LayoutDashboard size={17} />, auth: true },
    { href: '/projects', label: t('Projects'), icon: <FolderGit2 size={17} />, auth: true },
    { href: '/explore', label: t('Explore'), icon: <Compass size={17} /> },
    { href: '/jobs', label: t('Jobs'), icon: <Cpu size={17} />, auth: true },
    { href: '/packages', label: t('Packages'), icon: <Boxes size={17} />, auth: true },
    { href: '/forum', label: t('Community'), icon: <MessagesSquare size={17} /> },
  ];
  const isActive = (href: string) => (href === '/' ? path === '/' : path.startsWith(href));

  const logout = async () => {
    await api.post('/auth/logout');
    await refreshUser();
    router.push('/login');
  };

  return (
    <div className={`app ${pinned ? 'pinned' : ''}`}>
      <aside className="sidebar">
        <Link href={user ? '/' : '/explore'} className="brand" title={settings.siteName}>
          <span className="brand-logo">LX</span>
          <span className="nav-label">{settings.siteName}</span>
        </Link>
        <nav className="nav">
          {nav
            .filter((n) => !n.auth || user)
            .map((n) => (
              <Link key={n.href} href={n.href} className={isActive(n.href) ? 'active' : ''} title={n.label}>
                {n.icon}
                <span className="nav-label">{n.label}</span>
              </Link>
            ))}
          {user && (
            <>
              <div className="nav-section">{t('Personal')}</div>
              <Link
                href="/notifications"
                className={isActive('/notifications') ? 'active' : ''}
                title={t('Notifications')}
              >
                <Bell size={17} />
                <span className="nav-label">{t('Notifications')}</span>
                {unread > 0 && <span className="count">{unread}</span>}
              </Link>
              <Link href="/invitations" className={isActive('/invitations') ? 'active' : ''} title={t('Invitations')}>
                <Mail size={17} />
                <span className="nav-label">{t('Invitations')}</span>
              </Link>
              <Link href="/resources" className={isActive('/resources') ? 'active' : ''} title={t('Resources')}>
                <Gauge size={17} />
                <span className="nav-label">{t('Resources')}</span>
              </Link>
              <Link href="/settings" className={isActive('/settings') ? 'active' : ''} title={t('Settings')}>
                <Settings size={17} />
                <span className="nav-label">{t('Settings')}</span>
              </Link>
            </>
          )}
          {user?.role === 'admin' && (
            <>
              <div className="nav-section">{t('Administration')}</div>
              <Link href="/admin" className={isActive('/admin') ? 'active' : ''} title={t('Admin console')}>
                <Shield size={17} />
                <span className="nav-label">{t('Admin console')}</span>
              </Link>
            </>
          )}
        </nav>
        <div className="sidebar-foot">
          <button
            className="btn ghost icon sm sidebar-pin"
            onClick={togglePin}
            title={pinned ? t('Unpin sidebar') : t('Keep sidebar open')}
            aria-pressed={pinned}
          >
            {pinned ? <PinOff size={14} /> : <Pin size={14} />}
          </button>
          <span className="nav-label">
            <BookOpen size={12} style={{ verticalAlign: -1 }} /> {t('Python {v} platform', { v: '3.12' })}
          </span>
        </div>
      </aside>

      <header className="topbar" ref={topbarRef}>
        {/* pages put their own header here (see TopbarPortal) */}
        {pageTitle && (
          <div className="topbar-title">
            {pageTitle[2]}
            <h1>{pageTitle[1]}</h1>
          </div>
        )}
        <div id="topbar-slot" className="topbar-slot" />
        <div className="topbar-right">
          {user ? (
            <>
              <Dropdown
                trigger={
                  <button
                    className="btn ghost user-menu-btn"
                    style={{ paddingLeft: 4 }}
                    title={unread > 0 ? t('{n} unread notifications', { n: unread }) : undefined}
                  >
                    <span className="user-avatar">
                      <Avatar name={user.username} avatar={user.avatar} />
                      {unread > 0 && <span className="dot err user-unread-dot" />}
                    </span>
                    <span className="username">{user.username}</span>
                  </button>
                }
              >
                <Link href={`/u/${user.username}`}>
                  <UserRound size={15} /> {t('Profile')}
                </Link>
                <Link href="/notifications">
                  <Bell size={15} /> {t('Notifications')}
                  {unread > 0 && <span className="menu-count">{unread > 99 ? '99+' : unread}</span>}
                </Link>
                <Link href="/settings">
                  <Settings size={15} /> {t('Settings')}
                </Link>
                <button onClick={toggleTheme}>
                  {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}{' '}
                  {theme === 'dark' ? t('Light theme') : t('Dark theme')}
                </button>
                <div className="sep" />
                <button onClick={logout} className="danger">
                  <LogOut size={15} /> {t('Log out')}
                </button>
              </Dropdown>
            </>
          ) : (
            <>
              <button
                className="btn ghost icon"
                onClick={toggleTheme}
                title={theme === 'dark' ? t('Light theme') : t('Dark theme')}
              >
                {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
              </button>
              <Link href="/login" className="btn">
                {t('Log in')}
              </Link>
              {settings.registrationOpen && (
                <Link href="/register" className="btn primary">
                  {t('Sign up')}
                </Link>
              )}
            </>
          )}
        </div>
      </header>

      <main className="main">
        {settings.announcement && <div className="announcement">{settings.announcement}</div>}
        {children}
      </main>
    </div>
  );
}
