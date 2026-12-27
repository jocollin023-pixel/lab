'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-context';
import { Alert } from '@/components/ui';

function LoginForm() {
  const { t, refreshUser, settings } = useApp();
  const router = useRouter();
  const next = useSearchParams()?.get('next') || '/';
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');

    try {
      await api.post('/auth/login', { username, password });
      await refreshUser();
      router.replace(next.startsWith('/') ? next : '/');
    } catch (error: any) {
      setError(error.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-wrap">
      <div className="auth-card">
        <div className="brand">
          <span className="brand-logo">LX</span>
          {settings.siteName}
        </div>
        <p className="auth-tagline">{t('Create Amazing Things Together')}</p>
        <div className="card card-body">
          <h2>{t('Log in')}</h2>
          <p className="muted">{t('Collaborative Python development and scientific computing')}</p>
          {error && <Alert kind="err">{error}</Alert>}
          <form onSubmit={submit}>
            <div className="field">
              <label>{t('Username or email')}</label>
              <input autoFocus value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
            </div>
            <div className="field">
              <label>{t('Password')}</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
              />
            </div>
            <button className="btn primary" style={{ width: '100%' }} disabled={busy || !username || !password}>
              {busy ? t('Signing in…') : t('Log in')}
            </button>
          </form>
        </div>
        <p className="center mt small">
          {settings.registrationOpen && (
            <>
              {t('No account?')} <Link href="/register">{t('Create one')}</Link> ·{' '}
            </>
          )}
          {settings.guestAccess && <Link href="/explore">{t('Browse as guest')}</Link>}
        </p>
        <p className="auth-motto">{t('Keep Thinking. Keep Trying')}</p>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
