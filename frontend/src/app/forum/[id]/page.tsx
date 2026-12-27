'use client';

import {
  ArrowLeft,
  Check,
  Flag,
  FolderGit2,
  Lock,
  Pencil,
  Pin,
  ThumbsUp,
  Trash2,
  Unlock,
  NotebookPen,
} from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Markdown, MarkdownEditor } from '@/components/Markdown';
import { NotebookView } from '@/components/NotebookView';
import { Alert, Avatar, ErrorPage, LoadingPage, Modal, Pager } from '@/components/ui';
import { api, q } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useAction, useApp } from '@/lib/app-context';
import { ago } from '@/lib/format';
import { PostForm } from '@/components/PostForm';

function Like({
  score,
  mine,
  onVote,
  disabled,
}: {
  score: number;
  mine: number;
  onVote: (v: number) => void;
  disabled: boolean;
}) {
  const { t } = useApp();
  const on = mine === 1;

  return (
    <button
      className={'like' + (on ? ' on' : '')}
      disabled={disabled}
      title={t('Like')}
      aria-label={t('Like')}
      aria-pressed={on}
      onClick={() => onVote(on ? 0 : 1)}
    >
      <ThumbsUp size={14} fill={on ? 'currentColor' : 'none'} />
      <span>{Math.max(0, score)}</span>
    </button>
  );
}

const REPLIES_PER_PAGE = 10;

export default function PostPage() {
  const { id } = useParams<{ id: string }>();
  const { t, lang, user } = useApp();
  const act = useAction();
  const router = useRouter();
  const { data: post, error, reload: load } = useApi(`/forum/posts/${id}`);
  const [reply, setReply] = useState('');
  const [editing, setEditing] = useState(false);
  const [editReply, setEditReply] = useState<{ id: string; body: string } | null>(null);
  const [report, setReport] = useState<{ type: string; id: string } | null>(null);
  const [nb, setNb] = useState<string | null>(null);
  const [rpage, setRpage] = useState(1);

  useEffect(() => {
    if (post?.project && post.notebookPath) {
      api
        .get(`/projects/${post.project.id}/files/content` + q({ path: post.notebookPath }))
        .then((r) => setNb(r.content))
        .catch(() => setNb(null));
    }
  }, [post?.project, post?.notebookPath]);

  if (error && !post) return <ErrorPage message={error} />;

  if (!post) return <LoadingPage />;

  const isAdmin = user?.role === 'admin';
  const isAuthor = user?.id === post.authorId;

  const vote = async (targetType: string, targetId: string, value: number) => {
    const result = await act(() => api.post('/forum/vote', { targetType, targetId, value }));

    if (result) load();
  };

  const sortedReplies = [...post.replies].sort((a, b) =>
    a.id === post.acceptedReplyId ? -1 : b.id === post.acceptedReplyId ? 1 : 0,
  );
  // replies in pages of REPLIES_PER_PAGE (the accepted answer first)
  const rpages = Math.max(1, Math.ceil(sortedReplies.length / REPLIES_PER_PAGE));
  const shownPage = Math.min(rpage, rpages);
  const pageReplies = sortedReplies.slice((shownPage - 1) * REPLIES_PER_PAGE, shownPage * REPLIES_PER_PAGE);

  const toPage = (p: number) => {
    setRpage(p);
    requestAnimationFrame(() =>
      document.getElementById('replies')?.scrollIntoView({ block: 'start', behavior: 'smooth' }),
    );
  };

  return (
    <div className="page" style={{ maxWidth: 1000 }}>
      <Link href="/forum" className="btn sm ghost mb">
        <ArrowLeft size={14} /> {t('Forum')}
      </Link>
      {editing ? (
        <PostForm
          initial={{
            title: post.title,
            body: post.body,
            tags: post.tags.join(', '),
            isQuestion: post.isQuestion,
            categoryId: post.categoryId,
            projectId: post.projectId,
            notebookPath: post.notebookPath || '',
          }}
          submitLabel={t('Save changes')}
          onSubmit={async (f) => {
            if (await act(() => api.put(`/forum/posts/${id}`, f))) {
              setEditing(false);
              load();
            }
          }}
        />
      ) : (
        <>
          <h1 style={{ fontSize: 24 }}>
            {post.pinned && <Pin size={18} />} {post.locked && <Lock size={18} />} {post.title}
          </h1>
          <div className="row small muted mb wrap">
            <span className="badge">{lang === 'ru' ? post.category.nameRu : post.category.nameEn}</span>
            {post.isQuestion && (
              <span className={`badge ${post.acceptedReplyId ? 'ok' : 'warn'}`}>
                {post.acceptedReplyId ? t('answered') : t('question')}
              </span>
            )}
            {post.tags.map((tag: string) => (
              <Link key={tag} href={`/forum?tag=${tag}`} className="tag">
                {tag}
              </Link>
            ))}
            <span className="grow" />
            {t('{n} views', { n: post.viewCount })}
          </div>
          {post.deleted && <Alert kind="err">{t('This discussion was removed.')}</Alert>}

          <div className="answer post">
            <div className="grow" style={{ minWidth: 0 }}>
              <Markdown>{post.body}</Markdown>
              {post.project && (
                <div className="card card-body mt">
                  <div className="row">
                    <FolderGit2 size={16} />
                    <Link
                      href={`/projects/${post.project.id}${post.notebookPath ? `?file=${encodeURIComponent(post.notebookPath)}` : ''}`}
                    >
                      <b>{post.project.name}</b>
                    </Link>
                    {post.notebookPath && (
                      <span className="muted small">
                        <NotebookPen size={12} /> {post.notebookPath}
                      </span>
                    )}
                    <span className="grow" />
                    <Link className="btn sm" href={`/projects/${post.project.id}`}>
                      {t('Open project')}
                    </Link>
                  </div>
                  {post.project.description && <div className="muted small mt-s">{post.project.description}</div>}
                  {nb && (
                    <div
                      className="mt"
                      style={{ maxHeight: 500, overflow: 'auto', borderTop: '1px solid var(--border)', paddingTop: 10 }}
                    >
                      <NotebookView content={nb} />
                    </div>
                  )}
                </div>
              )}
              <div className="row small mt">
                <Like
                  score={post.score}
                  mine={post.myVotes[post.id] || 0}
                  onVote={(v) => vote('post', post.id, v)}
                  disabled={!user || isAuthor || post.deleted}
                />
                {user && (isAuthor || isAdmin) && (
                  <button className="btn sm ghost" onClick={() => setEditing(true)}>
                    <Pencil size={12} /> {t('Edit')}
                  </button>
                )}
                {user && (isAuthor || isAdmin) && (
                  <button
                    className="btn sm ghost danger"
                    onClick={async () => {
                      if (confirm(t('Delete this discussion?')) && (await act(() => api.del(`/forum/posts/${id}`))))
                        router.push('/forum');
                    }}
                  >
                    <Trash2 size={12} /> {t('Delete')}
                  </button>
                )}
                {isAdmin && (
                  <button
                    className="btn sm ghost"
                    onClick={async () => {
                      if (await act(() => api.post(`/forum/posts/${id}/moderate`, { pinned: !post.pinned }))) load();
                    }}
                  >
                    <Pin size={12} /> {post.pinned ? t('Unpin') : t('Pin')}
                  </button>
                )}
                {isAdmin && (
                  <button
                    className="btn sm ghost"
                    onClick={async () => {
                      if (await act(() => api.post(`/forum/posts/${id}/moderate`, { locked: !post.locked }))) load();
                    }}
                  >
                    {post.locked ? <Unlock size={12} /> : <Lock size={12} />} {post.locked ? t('Unlock') : t('Lock')}
                  </button>
                )}
                {user && !isAuthor && (
                  <button className="btn sm ghost" onClick={() => setReport({ type: 'post', id: post.id })}>
                    <Flag size={12} /> {t('Report')}
                  </button>
                )}
                <span className="grow" />
                <div className="card" style={{ padding: '6px 10px', background: 'var(--accent-soft)', border: 0 }}>
                  <div className="row small">
                    <Avatar name={post.author.username} avatar={post.author.avatar} />
                    <div>
                      <Link href={`/u/${post.author.username}`}>
                        <b>{post.author.username}</b>
                      </Link>{' '}
                      <span className="muted">
                        · {post.author.reputation} {t('rep')}
                      </span>
                      <div className="muted">{t('asked {t}', { t: ago(post.createdAt, lang) })}</div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      <h3 className="mt" id="replies">
        {t('{n} replies', { n: post.replies.filter((reply: any) => !reply.deleted).length })}
      </h3>
      {pageReplies.map((pageReply: any) => (
        <div
          key={pageReply.id}
          id={`reply-${pageReply.id}`}
          className={`answer ${pageReply.id === post.acceptedReplyId ? 'accepted' : ''}`}
        >
          <div className="grow" style={{ minWidth: 0 }}>
            {pageReply.deleted ? (
              <span className="muted">{t('This reply was removed.')}</span>
            ) : editReply?.id === pageReply.id ? (
              <>
                <MarkdownEditor value={editReply!.body} onChange={(v) => setEditReply({ id: pageReply.id, body: v })} />
                <div className="row mt-s">
                  <button
                    className="btn sm primary"
                    onClick={async () => {
                      if (await act(() => api.put(`/forum/replies/${pageReply.id}`, { body: editReply!.body }))) {
                        setEditReply(null);
                        load();
                      }
                    }}
                  >
                    {t('Save')}
                  </button>
                  <button className="btn sm" onClick={() => setEditReply(null)}>
                    {t('Cancel')}
                  </button>
                </div>
              </>
            ) : (
              <Markdown>{pageReply.body}</Markdown>
            )}
            <div className="row small mt-s muted">
              {!pageReply.deleted && (
                <Like
                  score={pageReply.score}
                  mine={post.myVotes[pageReply.id] || 0}
                  onVote={(v) => vote('reply', pageReply.id, v)}
                  disabled={!user || user.id === pageReply.authorId}
                />
              )}
              {pageReply.id === post.acceptedReplyId && (
                <span className="badge ok">
                  <Check size={12} /> {t('Accepted answer')}
                </span>
              )}
              {!pageReply.deleted && post.isQuestion && user && (isAuthor || isAdmin) && (
                <button
                  className="btn sm ghost"
                  onClick={async () => {
                    if (
                      await act(() =>
                        api.post(`/forum/posts/${id}/accept`, {
                          replyId: pageReply.id === post.acceptedReplyId ? null : pageReply.id,
                        }),
                      )
                    )
                      load();
                  }}
                >
                  <Check size={12} /> {pageReply.id === post.acceptedReplyId ? t('Unaccept') : t('Accept answer')}
                </button>
              )}
              {!pageReply.deleted && user && (user.id === pageReply.authorId || isAdmin) && (
                <button
                  className="btn sm ghost"
                  onClick={() => setEditReply({ id: pageReply.id, body: pageReply.body })}
                >
                  <Pencil size={12} />
                </button>
              )}
              {!pageReply.deleted && user && (user.id === pageReply.authorId || isAdmin) && (
                <button
                  className="btn sm ghost danger"
                  onClick={async () => {
                    if (
                      confirm(t('Delete this reply?')) &&
                      (await act(() => api.del(`/forum/replies/${pageReply.id}`)))
                    )
                      load();
                  }}
                >
                  <Trash2 size={12} />
                </button>
              )}
              {!pageReply.deleted && user && user.id !== pageReply.authorId && (
                <button className="btn sm ghost" onClick={() => setReport({ type: 'reply', id: pageReply.id })}>
                  <Flag size={12} />
                </button>
              )}
              <span className="grow" />
              <Avatar name={pageReply.author.username} avatar={pageReply.author.avatar} />
              <Link href={`/u/${pageReply.author.username}`}>{pageReply.author.username}</Link> ·{' '}
              {pageReply.author.reputation} {t('rep')} · {ago(pageReply.createdAt, lang)}
            </div>
          </div>
        </div>
      ))}
      <Pager page={shownPage} total={sortedReplies.length} pageSize={REPLIES_PER_PAGE} onPage={toPage} />

      {user && !post.deleted && (!post.locked || isAdmin) ? (
        <div className="mt">
          <h3>{t('Your reply')}</h3>
          <MarkdownEditor value={reply} onChange={setReply} rows={6} />
          <button
            className="btn primary mt-s"
            disabled={!reply.trim()}
            onClick={async () => {
              if (await act(() => api.post(`/forum/posts/${id}/replies`, { body: reply }))) {
                setReply('');
                await load();
                setRpage(Number.MAX_SAFE_INTEGER);
              }
            }}
          >
            {t('Post reply')}
          </button>
        </div>
      ) : post.locked ? (
        <Alert kind="info" className="mt">
          {t('This discussion is locked.')}
        </Alert>
      ) : (
        !user && (
          <Alert kind="info" className="mt">
            <Link href={`/login?next=/forum/${id}`}>{t('Log in')}</Link> {t('to reply.')}
          </Alert>
        )
      )}

      {report && <ReportModal target={report} onClose={() => setReport(null)} />}
    </div>
  );
}

function ReportModal({ target, onClose }: { target: { type: string; id: string }; onClose: () => void }) {
  const { t } = useApp();
  const act = useAction();
  const [reason, setReason] = useState('');

  return (
    <Modal
      title={t('Report content')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button
            className="btn primary"
            disabled={!reason.trim()}
            onClick={async () => {
              if (
                await act(
                  () => api.post('/forum/report', { targetType: target.type, targetId: target.id, reason }),
                  t('Thank you. Moderators will review it.'),
                )
              )
                onClose();
            }}
          >
            {t('Send report')}
          </button>
        </>
      }
    >
      <label>{t('What is wrong with this content?')}</label>
      <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={4} />
    </Modal>
  );
}
