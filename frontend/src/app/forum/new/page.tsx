'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { PostForm } from '@/components/PostForm';
import { api } from '@/lib/api';
import { useAction, useApp } from '@/lib/app-context';

function NewPost() {
  const { t } = useApp();
  const act = useAction();
  const router = useRouter();
  const params = useSearchParams();

  return (
    <div className="page">
      <div className="page-head">
        <h1>{t('New discussion')}</h1>
      </div>
      <PostForm
        initial={{
          title: '',
          body: '',
          tags: '',
          isQuestion: true,
          categoryId: '',
          categorySlug: params?.get('category') || '',
          projectId: params?.get('projectId') || null,
          notebookPath: '',
        }}
        submitLabel={t('Publish')}
        onSubmit={async (f) => {
          const result = await act(() => api.post('/forum/posts', { ...f, tags: f.tags }));

          if (result) router.push(`/forum/${result.id}`);
        }}
      />
    </div>
  );
}

export default function Page() {
  return (
    <Suspense>
      <NewPost />
    </Suspense>
  );
}
