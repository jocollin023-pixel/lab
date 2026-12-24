'use client';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { LoadingPage } from '@/components/ui';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-context';

export default function JoinPage() {
  const { token } = useParams<{ token: string }>();
  const { t, user } = useApp();
  const router = useRouter();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!user) return;
    api.post(`/invitations/link/${token}`).then((r) => router.replace(`/projects/${r.projectId}`)).catch((e) => setError(e.message));
  }, [token, user, router]);
  if (error) return <div className="page"><div className="alert err">{t('This share link is invalid or has expired.')} ({error})</div></div>;
  return <LoadingPage />;
}
