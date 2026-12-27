'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-context';
import { Alert } from '@/components/ui';

export default function RegisterPage() {
  const { t, refreshUser, settings } = useApp();
  const router = useRouter();
  const [f, setF] = useState({ username: '', email: '', displayName: '', password: '', confirm: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (f.password !== f.confirm) return setError(t('Passwords do not match'));

    setBusy(true);
    setError('');

    try {
      await api.post('/auth/register', f);
      await refreshUser();
      router.replace('/');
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
          <h2>{t('Create account')}</h2>
          {!settings.registrationOpen && (
            <Alert kind="warn">{t('Registration is closed. Ask an administrator for an account.')}</Alert>
          )}
          {error && <Alert kind="err">{error}</Alert>}
          <form onSubmit={submit}>
            <div className="field">
              <label>{t('Username')}</label>
              <input autoFocus value={f.username} onChange={set('username')} autoComplete="username" />
              <div className="hint">{t('3–32 characters: letters, digits, _ . -')}</div>
            </div>
            <div className="field">
              <label>{t('Display name')}</label>
              <input value={f.displayName} onChange={set('displayName')} />
            </div>
            <div className="field">
              <label>{t('Email')}</label>
              <input type="email" value={f.email} onChange={set('email')} autoComplete="email" />
            </div>
            <div className="field">
              <label>{t('Password')}</label>
              <input type="password" value={f.password} onChange={set('password')} autoComplete="new-password" />
              <div className="hint">{t('At least 8 characters')}</div>
            </div>
            <div className="field">
              <label>{t('Confirm password')}</label>
              <input type="password" value={f.confirm} onChange={set('confirm')} autoComplete="new-password" />
            </div>
            <button className="btn primary" style={{ width: '100%' }} disabled={busy || !settings.registrationOpen}>
              {busy ? t('Creating…') : t('Create account')}
            </button>
          </form>
        </div>
        <p className="center mt small">
          {t('Already have an account?')} <Link href="/login">{t('Log in')}</Link>
        </p>
        <p className="auth-motto">{t('Keep Thinking. Keep Trying')}</p>
      </div>
    </div>
  );
}
