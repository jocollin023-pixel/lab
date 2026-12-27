'use client';

import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Alert, LoadingPage } from '@/components/ui';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-context';

export default function JoinPage() {
  const { token } = useParams<{ token: string }>();
  const { t, user } = useApp();
  const router = useRouter();
  const [error, setError] = useState('');

  useEffect(() => {
    if (!user) return;

    api
      .post(`/invitations/link/${token}`)
      .then((r) => router.replace(`/projects/${r.projectId}`))
      .catch((e) => setError(e.message));
  }, [token, user, router]);

  if (error)
    return (
      <div className="page">
        <Alert kind="err">
          {t('This share link is invalid or has expired.')} ({error})
        </Alert>
      </div>
    );

  return <LoadingPage />;
}
