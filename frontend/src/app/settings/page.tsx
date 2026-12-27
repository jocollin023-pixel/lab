'use client';

import { KeyRound, Moon, Sun, UserRound, Lock, Gauge, Camera, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Avatar, Card, CodeBlock } from '@/components/ui';
import { api } from '@/lib/api';
import { useAction, useApp } from '@/lib/app-context';
import { bytes } from '@/lib/format';

export default function SettingsPage() {
  const { t, user, refreshUser, theme, toggleTheme, settings, toast } = useApp();
  const act = useAction();
  const [profile, setProfile] = useState({ displayName: '', email: '', bio: '' });
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [hubToken, setHubToken] = useState('');
  const [registry, setRegistry] = useState<any>(null);
  const [quota, setQuota] = useState<any>(null);
  const [picBusy, setPicBusy] = useState(false);
  const picRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (user) setProfile({ displayName: user.displayName, email: user.email, bio: user.bio || '' });

    api
      .get('/registry/status')
      .then(setRegistry)
      .catch(() => undefined);
    api
      .get('/me/quota')
      .then(setQuota)
      .catch(() => undefined);
  }, [user]);

  if (!user) return null;

  const uploadPicture = async (file: File) => {
    setPicBusy(true);

    try {
      const blob = await squarePicture(file);
      const fd = new FormData();

      fd.append('file', blob, 'avatar.png');

      if (await act(() => api.upload('/me/avatar', fd), t('Profile picture updated'))) await refreshUser();
    } catch {
      toast(t('This file is not an image the browser can read'), 'error');
    } finally {
      setPicBusy(false);
    }
  };

  return (
    <div className="page" style={{ maxWidth: 860 }}>
      <div className="col">
        <Card title={t('Profile')} icon={<UserRound size={14} />} padded>
          <div className="row profile-pic mb">
            <Avatar name={user.username} avatar={user.avatar} size="xl" />
            <div className="col" style={{ gap: 6 }}>
              <b>{t('Profile picture')}</b>
              <div className="muted small">{t('PNG, JPEG, WebP or GIF. It is cropped to a square.')}</div>
              <div className="row">
                <button className="btn sm" disabled={picBusy} onClick={() => picRef.current?.click()}>
                  <Camera size={13} />{' '}
                  {picBusy ? t('Uploading…') : user.avatar ? t('Change picture') : t('Upload picture')}
                </button>
                {user.avatar && (
                  <button
                    className="btn sm ghost danger"
                    disabled={picBusy}
                    onClick={async () => {
                      if (await act(() => api.del('/me/avatar'), t('Profile picture removed'))) refreshUser();
                    }}
                  >
                    <Trash2 size={13} /> {t('Remove')}
                  </button>
                )}
              </div>
              <input
                ref={picRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];

                  e.target.value = '';

                  if (f) uploadPicture(f);
                }}
              />
            </div>
          </div>
          <div className="grid c2">
            <div className="field">
              <label>{t('Username')}</label>
              <input value={user.username} disabled />
            </div>
            <div className="field">
              <label>{t('Display name')}</label>
              <input
                value={profile.displayName}
                onChange={(e) => setProfile({ ...profile, displayName: e.target.value })}
              />
            </div>
          </div>
          <div className="field">
            <label>{t('Email')}</label>
            <input
              type="email"
              value={profile.email}
              onChange={(e) => setProfile({ ...profile, email: e.target.value })}
            />
          </div>
          <div className="field">
            <label>{t('About you')}</label>
            <textarea rows={3} value={profile.bio} onChange={(e) => setProfile({ ...profile, bio: e.target.value })} />
          </div>
          <button
            className="btn primary"
            onClick={async () => {
              if (await act(() => api.put('/me', profile), t('Profile saved'))) refreshUser();
            }}
          >
            {t('Save profile')}
          </button>
        </Card>

        <Card
          title={
            <>
              {theme === 'dark' ? <Moon size={14} /> : <Sun size={14} />} {t('Appearance')}
            </>
          }
          padded
        >
          <div className="row">
            <div className="grow">
              <b>{t('Theme')}</b>
              <div className="muted small">{t('Choose light or dark mode for your account.')}</div>
            </div>
            <div className="seg">
              <button className={theme === 'light' ? 'active' : ''} onClick={() => theme !== 'light' && toggleTheme()}>
                <Sun size={13} /> {t('Light')}
              </button>
              <button className={theme === 'dark' ? 'active' : ''} onClick={() => theme !== 'dark' && toggleTheme()}>
                <Moon size={13} /> {t('Dark')}
              </button>
            </div>
          </div>
          <div className="row mt">
            <div className="grow">
              <b>{t('Language')}</b>
              <div className="muted small">
                {t('The interface language is set for the whole platform by an administrator.')}
              </div>
            </div>
            <span className="badge">{settings.language === 'ru' ? 'Русский' : 'English'}</span>
          </div>
        </Card>

        <Card title={t('Package registry')} icon={<KeyRound size={14} />} padded>
          <p className="muted small">
            {t(
              'Create an API key in the package registry (API keys page) and paste it here. It is stored encrypted and used for pip installs inside your workspaces, terminals and jobs, and for publishing packages.',
            )}
          </p>
          {registry && (
            <p className="small">
              {t('Registry')}:{' '}
              <a href={registry.url + '/account/tokens/'} target="_blank" rel="noreferrer">
                {registry.url}
              </a>{' '}
              ·{' '}
              {registry.linked ? (
                <span className="badge ok">{t('key linked')}</span>
              ) : (
                <span className="badge">{t('no key')}</span>
              )}
            </p>
          )}
          <div className="row">
            <input
              type="password"
              placeholder={t('Paste API key')}
              value={hubToken}
              onChange={(e) => setHubToken(e.target.value)}
            />
            <button
              className="btn primary"
              disabled={!hubToken}
              onClick={async () => {
                if (await act(() => api.put('/me/hub-token', { token: hubToken }), t('Registry key saved'))) {
                  setHubToken('');
                  refreshUser();
                  api.get('/registry/status').then(setRegistry);
                }
              }}
            >
              {t('Save key')}
            </button>
            {user.hubLinked && (
              <button
                className="btn danger"
                onClick={async () => {
                  if (await act(() => api.put('/me/hub-token', { token: '' }), t('Registry key removed'))) {
                    refreshUser();
                    api.get('/registry/status').then(setRegistry);
                  }
                }}
              >
                {t('Remove')}
              </button>
            )}
          </div>
          {registry && (
            <>
              <p className="muted small mt">{t('Outside LabX you can configure pip like this:')}</p>
              <CodeBlock
                code={`pip config set global.index-url ${registry.url}/python/${registry.defaultRepo}/simple/`}
              />
            </>
          )}
        </Card>

        <Card title={t('Password')} icon={<Lock size={14} />} padded>
          <div className="grid c3">
            <div className="field">
              <label>{t('Current password')}</label>
              <input
                type="password"
                value={pw.currentPassword}
                onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })}
              />
            </div>
            <div className="field">
              <label>{t('New password')}</label>
              <input
                type="password"
                value={pw.newPassword}
                onChange={(e) => setPw({ ...pw, newPassword: e.target.value })}
              />
            </div>
            <div className="field">
              <label>{t('Confirm password')}</label>
              <input type="password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} />
            </div>
          </div>
          <button
            className="btn primary"
            disabled={!pw.currentPassword || pw.newPassword.length < 8 || pw.newPassword !== pw.confirm}
            onClick={async () => {
              if (await act(() => api.put('/me/password', pw), t('Password changed')))
                setPw({ currentPassword: '', newPassword: '', confirm: '' });
            }}
          >
            {t('Change password')}
          </button>
        </Card>

        {quota && (
          <Card title={t('Resources')} icon={<Gauge size={14} />}>
            <div className="card-body row between wrap">
              <div>
                <b>{t('{grade} grade', { grade: quota.gradeName })}</b>
                {quota.custom && (
                  <span className="badge accent" style={{ marginLeft: 8 }}>
                    {t('custom')}
                  </span>
                )}
                <div className="muted small">
                  {quota.cpu} CPU · {bytes(quota.memoryMb * 1048576)} RAM · {quota.gpus} GPU ·{' '}
                  {bytes(quota.storageMb * 1048576)} {t('storage')}
                </div>
              </div>
              <Link href="/resources" className="btn">
                {t('Usage and upgrades')}
              </Link>
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}

/** The picture's centre square, scaled to 256×256 PNG (small enough to upload, sharp on high-density screens) */
async function squarePicture(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();

      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    const side = Math.min(img.naturalWidth, img.naturalHeight);

    if (!side) throw new Error('empty image');

    const canvas = document.createElement('canvas');

    canvas.width = canvas.height = 256;

    const ctx = canvas.getContext('2d')!;

    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 256, 256);

    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('encode'))), 'image/png'),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}
