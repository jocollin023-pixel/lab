'use client';

import { Mail } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { Empty, LoadingPage } from '@/components/ui';
import { api } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useAction, useApp } from '@/lib/app-context';
import { ago } from '@/lib/format';

export default function InvitationsPage() {
  const { t, lang } = useApp();
  const act = useAction();
  const router = useRouter();
  const { data: items, reload: load } = useApi<any[]>('/invitations', { fallback: [] });

  return (
    <div className="page" style={{ maxWidth: 760 }}>
      <div className="card">
        {!items ? (
          <LoadingPage />
        ) : items.length ? (
          <div className="list">
            {items.map((item) => (
              <div key={item.id} className="list-item">
                <Mail size={16} className="muted" />
                <div className="grow">
                  <b>{item.project.name}</b>
                  <div className="muted small">
                    {t('Role')}: {t(item.role)} · {ago(item.createdAt, lang)}
                  </div>
                </div>
                <button
                  className="btn sm"
                  onClick={async () => {
                    if (await act(() => api.post(`/invitations/${item.id}/decline`))) load();
                  }}
                >
                  {t('Decline')}
                </button>
                <button
                  className="btn sm primary"
                  onClick={async () => {
                    const result = await act(() => api.post(`/invitations/${item.id}/accept`));

                    if (result) router.push(`/projects/${result.projectId}`);
                  }}
                >
                  {t('Accept')}
                </button>
              </div>
            ))}
          </div>
        ) : (
          <Empty icon={<Mail size={36} />} title={t('No pending invitations')} />
        )}
      </div>
    </div>
  );
}
