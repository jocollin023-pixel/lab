'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api } from './api';
import { translate } from './i18n';
import { getSocket } from './socket';

export interface Me {
  id: string;
  username: string;
  displayName: string;
  email: string;
  role: 'admin' | 'user' | 'guest';
  reputation: number;
  /** profile picture version, null when none */
  avatar?: number | null;
  bio: string;
  hubLinked: boolean;
}

export interface PublicSettings {
  language: 'en' | 'ru';
  siteName: string;
  registrationOpen: boolean;
  announcement: string;
  guestAccess: boolean;
}

interface Ctx {
  user: Me | null;
  loading: boolean;
  settings: PublicSettings;
  lang: 'en' | 'ru';
  theme: 'light' | 'dark';
  unread: number;
  setUnread: (n: number | ((p: number) => number)) => void;
  toggleTheme: () => void;
  refreshUser: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  t: (s: string, vars?: Record<string, any>) => string;
  toast: (msg: string, kind?: 'ok' | 'error') => void;
}

const AppContext = createContext<Ctx>(null as any);

export const useApp = () => useContext(AppContext);

const DEFAULT_SETTINGS: PublicSettings = {
  language: 'en',
  siteName: 'LabX',
  registrationOpen: true,
  announcement: '',
  guestAccess: true,
};

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [settings, setSettings] = useState<PublicSettings>(DEFAULT_SETTINGS);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [unread, setUnread] = useState(0);
  const [toasts, setToasts] = useState<{ id: number; msg: string; kind: string }[]>([]);

  const refreshUser = useCallback(async () => {
    const r = await api.get('/auth/me').catch(() => ({ user: null }));

    setUser(r.user);
  }, []);
  const refreshSettings = useCallback(async () => {
    const s = await api.get('/settings/public').catch(() => DEFAULT_SETTINGS);

    setSettings(s);
    document.documentElement.lang = s.language;
  }, []);

  useEffect(() => {
    const saved =
      (localStorage.getItem('pylab-theme') as 'light' | 'dark') ||
      (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

    setTheme(saved);
    Promise.all([refreshUser(), refreshSettings()]).finally(() => setLoading(false));
  }, [refreshUser, refreshSettings]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  // Live notifications
  useEffect(() => {
    if (!user) return;

    api
      .get('/notifications?unread=1')
      .then((r) => setUnread(r.unreadCount))
      .catch(() => undefined);

    const s = getSocket();

    const onN = (n: any) => {
      setUnread((u) => u + 1);
      toast(n.title);
    };

    s.on('notification', onN);

    return () => {
      s.off('notification', onN);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const toggleTheme = useCallback(() => {
    setTheme((t) => {
      const next = t === 'dark' ? 'light' : 'dark';

      localStorage.setItem('pylab-theme', next);
      api.put('/me/settings', { theme: next }).catch(() => undefined);

      return next;
    });
  }, []);

  const toast = useCallback((msg: string, kind: 'ok' | 'error' = 'ok') => {
    const id = Date.now() + Math.random();

    setToasts((t) => [...t, { id, msg, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 6000 : 3500);
  }, []);

  const lang = settings.language;
  const t = useCallback((s: string, vars?: Record<string, any>) => translate(lang, s, vars), [lang]);

  const value = useMemo(
    () => ({
      user,
      loading,
      settings,
      lang,
      theme,
      unread,
      setUnread,
      toggleTheme,
      refreshUser,
      refreshSettings,
      t,
      toast,
    }),
    [user, loading, settings, lang, theme, unread, toggleTheme, refreshUser, refreshSettings, t, toast],
  );

  return (
    <AppContext.Provider value={value}>
      {children}
      <div className="toasts">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`toast ${toast.kind}`}
            onClick={() => setToasts((t) => t.filter((y) => y.id !== toast.id))}
          >
            {toast.msg}
          </div>
        ))}
      </div>
    </AppContext.Provider>
  );
}

/** Small helper for async actions with error toasts */
export function useAction() {
  const { toast, t } = useApp();

  return useCallback(
    async <T,>(fn: () => Promise<T>, ok?: string): Promise<T | undefined> => {
      try {
        const r = await fn();

        if (ok) toast(t(ok));

        return r;
      } catch (error: any) {
        toast(error.message || String(error), 'error');

        return undefined;
      }
    },
    [toast, t],
  );
}
