'use client';
import { KeyRound, Moon, Sun, UserRound, Lock, Gauge } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CodeBlock } from '@/components/ui';
import { api } from '@/lib/api';
import { useAction, useApp } from '@/lib/app-context';
import { bytes } from '@/lib/format';

export default function SettingsPage() {
  const { t, user, refreshUser, theme, toggleTheme, settings } = useApp();
  const act = useAction();
  const [profile, setProfile] = useState({ displayName: '', email: '', bio: '' });
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [hubToken, setHubToken] = useState('');
  const [registry, setRegistry] = useState<any>(null);
  const [quota, setQuota] = useState<any>(null);

  useEffect(() => {
    if (user) setProfile({ displayName: user.displayName, email: user.email, bio: user.bio || '' });
    api.get('/registry/status').then(setRegistry).catch(() => undefined);
    api.get('/me/quota').then(setQuota).catch(() => undefined);
  }, [user]);

  if (!user) return null;

  return (
    <div className="page" style={{ maxWidth: 860 }}>
      <div className="page-head"><h1>{t('Settings')}</h1></div>
      <div className="col">
        <div className="card">
          <div className="card-head"><h3><UserRound size={14} /> {t('Profile')}</h3></div>
          <div className="card-body">
            <div className="grid c2">
              <div className="field"><label>{t('Username')}</label><input value={user.username} disabled /></div>
              <div className="field"><label>{t('Display name')}</label><input value={profile.displayName} onChange={(e) => setProfile({ ...profile, displayName: e.target.value })} /></div>
            </div>
            <div className="field"><label>{t('Email')}</label><input type="email" value={profile.email} onChange={(e) => setProfile({ ...profile, email: e.target.value })} /></div>
            <div className="field"><label>{t('About you')}</label><textarea rows={3} value={profile.bio} onChange={(e) => setProfile({ ...profile, bio: e.target.value })} /></div>
            <button className="btn primary" onClick={async () => { if (await act(() => api.put('/me', profile), t('Profile saved'))) refreshUser(); }}>{t('Save profile')}</button>
          </div>
        </div>

        <div className="card">
          <div className="card-head"><h3>{theme === 'dark' ? <Moon size={14} /> : <Sun size={14} />} {t('Appearance')}</h3></div>
          <div className="card-body">
            <div className="row">
              <div className="grow"><b>{t('Theme')}</b><div className="muted small">{t('Choose light or dark mode for your account.')}</div></div>
              <div className="seg">
                <button className={theme === 'light' ? 'active' : ''} onClick={() => theme !== 'light' && toggleTheme()}><Sun size={13} /> {t('Light')}</button>
                <button className={theme === 'dark' ? 'active' : ''} onClick={() => theme !== 'dark' && toggleTheme()}><Moon size={13} /> {t('Dark')}</button>
              </div>
            </div>
            <div className="row mt">
              <div className="grow"><b>{t('Language')}</b><div className="muted small">{t('The interface language is set for the whole platform by an administrator.')}</div></div>
              <span className="badge">{settings.language === 'ru' ? 'Русский' : 'English'}</span>
            </div>
          </div>
        </div>

        <div className="card">
          <div className="card-head"><h3><KeyRound size={14} /> {t('Package registry')}</h3></div>
          <div className="card-body">
            <p className="muted small">{t('Create an API key in the package registry (API keys page) and paste it here. It is stored encrypted and used for pip installs inside your workspaces, terminals and jobs, and for publishing packages.')}</p>
            {registry && (
              <p className="small">{t('Registry')}: <a href={registry.url + '/account/tokens/'} target="_blank" rel="noreferrer">{registry.url}</a> · {registry.linked ? <span className="badge ok">{t('key linked')}</span> : <span className="badge">{t('no key')}</span>}</p>
            )}
            <div className="row">
              <input type="password" placeholder={t('Paste API key')} value={hubToken} onChange={(e) => setHubToken(e.target.value)} />
              <button className="btn primary" disabled={!hubToken} onClick={async () => { if (await act(() => api.put('/me/hub-token', { token: hubToken }), t('Registry key saved'))) { setHubToken(''); refreshUser(); api.get('/registry/status').then(setRegistry); } }}>{t('Save key')}</button>
              {user.hubLinked && <button className="btn danger" onClick={async () => { if (await act(() => api.put('/me/hub-token', { token: '' }), t('Registry key removed'))) { refreshUser(); api.get('/registry/status').then(setRegistry); } }}>{t('Remove')}</button>}
            </div>
            {registry && (
              <>
                <p className="muted small mt">{t('Outside PyLab you can configure pip like this:')}</p>
                <CodeBlock code={`pip config set global.index-url ${registry.url}/python/${registry.defaultRepo}/simple/`} />
              </>
            )}
          </div>
        </div>

        <div className="card">
          <div className="card-head"><h3><Lock size={14} /> {t('Password')}</h3></div>
          <div className="card-body">
            <div className="grid c3">
              <div className="field"><label>{t('Current password')}</label><input type="password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} /></div>
              <div className="field"><label>{t('New password')}</label><input type="password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} /></div>
              <div className="field"><label>{t('Confirm password')}</label><input type="password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} /></div>
            </div>
            <button className="btn primary" disabled={!pw.currentPassword || pw.newPassword.length < 8 || pw.newPassword !== pw.confirm}
              onClick={async () => { if (await act(() => api.put('/me/password', pw), t('Password changed'))) setPw({ currentPassword: '', newPassword: '', confirm: '' }); }}>{t('Change password')}</button>
          </div>
        </div>

        {quota && (
          <div className="card">
            <div className="card-head"><h3><Gauge size={14} /> {t('Your resource quota')}</h3>{quota.custom && <span className="badge accent">{t('custom')}</span>}</div>
            <div className="card-body">
              <dl className="kv">
                <dt>{t('CPUs per workspace / job')}</dt><dd>{quota.cpu}</dd>
                <dt>{t('Memory per workspace / job')}</dt><dd>{bytes(quota.memoryMb * 1048576)}</dd>
                <dt>{t('Storage')}</dt><dd>{bytes(quota.storageMb * 1048576)}</dd>
                <dt>{t('Concurrent jobs')}</dt><dd>{quota.maxConcurrentJobs}</dd>
                <dt>{t('Concurrent workspaces')}</dt><dd>{quota.maxWorkspaces}</dd>
                <dt>{t('Workspace time limit')}</dt><dd>{quota.workspaceTimeLimitMin} min</dd>
                <dt>{t('Job time limit')}</dt><dd>{quota.jobTimeLimitMin} min</dd>
              </dl>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
