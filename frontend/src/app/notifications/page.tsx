'use client';
import { Bell, CheckCheck } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Empty, LoadingPage } from '@/components/ui';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-context';
import { ago } from '@/lib/format';

export default function NotificationsPage() {
  const { t, lang, setUnread } = useApp();
  const [data, setData] = useState<any>(null);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const load = useCallback(() => api.get(`/notifications${unreadOnly ? '?unread=1' : ''}`).then((d) => { setData(d); setUnread(d.unreadCount); }).catch(() => setData({ items: [] })), [unreadOnly, setUnread]);
  useEffect(() => { load(); }, [load]);

  const markAll = async () => { await api.post('/notifications/read'); load(); };
  const markOne = (id: string) => api.post('/notifications/read', { ids: [id] }).then(load);

  return (
    <div className="page" style={{ maxWidth: 860 }}>
      <div className="page-head">
        <h1>{t('Notifications')}</h1>
        <div className="actions">
          <div className="seg">
            <button className={!unreadOnly ? 'active' : ''} onClick={() => setUnreadOnly(false)}>{t('All')}</button>
            <button className={unreadOnly ? 'active' : ''} onClick={() => setUnreadOnly(true)}>{t('Unread')}</button>
          </div>
          <button className="btn" onClick={markAll}><CheckCheck size={15} /> {t('Mark all as read')}</button>
        </div>
      </div>
      <div className="card">
        {!data ? <LoadingPage /> : data.items.length ? (
          <div className="list">
            {data.items.map((n: any) => (
              <Link key={n.id} href={n.link || '#'} className="list-item" onClick={() => !n.read && markOne(n.id)} style={{ background: n.read ? undefined : 'var(--accent-soft)' }}>
                {!n.read && <span className="dot info" />}
                <div className="grow">
                  <div className={n.read ? '' : 'title'}>{n.title}</div>
                  {n.body && <div className="muted small ellipsis">{n.body}</div>}
                </div>
                <span className="badge">{t(n.type.split('.')[0])}</span>
                <span className="muted small nowrap">{ago(n.createdAt, lang)}</span>
              </Link>
            ))}
          </div>
        ) : <Empty icon={<Bell size={36} />} title={t('No notifications')} />}
      </div>
    </div>
  );
}
