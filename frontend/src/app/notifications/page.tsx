'use client';

import { Bell, CheckCheck } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Empty, LoadingPage } from '@/components/ui';
import { api } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useApp } from '@/lib/app-context';
import { ago } from '@/lib/format';

export default function NotificationsPage() {
  const { t, lang, setUnread } = useApp();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const { data, reload: load } = useApi(`/notifications${unreadOnly ? '?unread=1' : ''}`, {
    fallback: { items: [] },
    onData: (answer: any) => setUnread(answer.unreadCount),
  });

  const markAll = async () => {
    await api.post('/notifications/read');
    load();
  };

  const markOne = (id: string) => api.post('/notifications/read', { ids: [id] }).then(load);

  return (
    <div className="page" style={{ maxWidth: 860 }}>
      <div className="page-head">
        <div className="actions">
          <div className="seg">
            <button className={!unreadOnly ? 'active' : ''} onClick={() => setUnreadOnly(false)}>
              {t('All')}
            </button>
            <button className={unreadOnly ? 'active' : ''} onClick={() => setUnreadOnly(true)}>
              {t('Unread')}
            </button>
          </div>
          <button className="btn" onClick={markAll}>
            <CheckCheck size={15} /> {t('Mark all as read')}
          </button>
        </div>
      </div>
      <div className="card">
        {!data ? (
          <LoadingPage />
        ) : data.items.length ? (
          <div className="list">
            {data.items.map((item: any) => (
              <Link
                key={item.id}
                href={item.link || '#'}
                className="list-item"
                onClick={() => !item.read && markOne(item.id)}
                style={{ background: item.read ? undefined : 'var(--accent-soft)' }}
              >
                {!item.read && <span className="dot info" />}
                <div className="grow">
                  <div className={item.read ? '' : 'title'}>{item.title}</div>
                  {item.body && <div className="muted small ellipsis">{item.body}</div>}
                </div>
                <span className="badge">{t(item.type.split('.')[0])}</span>
                <span className="muted small nowrap">{ago(item.createdAt, lang)}</span>
              </Link>
            ))}
          </div>
        ) : (
          <Empty icon={<Bell size={36} />} title={t('No notifications')} />
        )}
      </div>
    </div>
  );
}
