'use client';
import { Mail } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Empty, LoadingPage } from '@/components/ui';
import { api } from '@/lib/api';
import { useAction, useApp } from '@/lib/app-context';
import { ago } from '@/lib/format';

export default function InvitationsPage() {
  const { t, lang } = useApp();
  const act = useAction();
  const router = useRouter();
  const [items, setItems] = useState<any[] | null>(null);
  const load = useCallback(() => api.get('/invitations').then(setItems).catch(() => setItems([])), []);
  useEffect(() => { load(); }, [load]);
  return (
    <div className="page" style={{ maxWidth: 760 }}>
      <div className="page-head"><h1>{t('Invitations')}</h1></div>
      <div className="card">
        {!items ? <LoadingPage /> : items.length ? (
          <div className="list">
            {items.map((i) => (
              <div key={i.id} className="list-item">
                <Mail size={16} className="muted" />
                <div className="grow"><b>{i.project.name}</b><div className="muted small">{t('Role')}: {t(i.role)} · {ago(i.createdAt, lang)}</div></div>
                <button className="btn sm" onClick={async () => { if (await act(() => api.post(`/invitations/${i.id}/decline`))) load(); }}>{t('Decline')}</button>
                <button className="btn sm primary" onClick={async () => { const r = await act(() => api.post(`/invitations/${i.id}/accept`)); if (r) router.push(`/projects/${r.projectId}`); }}>{t('Accept')}</button>
              </div>
            ))}
          </div>
        ) : <Empty icon={<Mail size={36} />} title={t('No pending invitations')} />}
      </div>
    </div>
  );
}
