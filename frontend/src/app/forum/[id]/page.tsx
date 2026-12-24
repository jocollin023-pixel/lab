'use client';
import { ArrowLeft, Check, ChevronDown, ChevronUp, Flag, FolderGit2, Lock, Pencil, Pin, Trash2, Unlock, NotebookPen } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Markdown, MarkdownEditor } from '@/components/Markdown';
import { NotebookView } from '@/components/NotebookView';
import { Avatar, LoadingPage, Modal } from '@/components/ui';
import { api, q } from '@/lib/api';
import { useAction, useApp } from '@/lib/app-context';
import { ago } from '@/lib/format';
import { PostForm } from '@/components/PostForm';

function Vote({ score, mine, onVote, disabled }: { score: number; mine: number; onVote: (v: number) => void; disabled: boolean }) {
  const { t } = useApp();
  return (
    <div className="vote">
      <button className={'up' + (mine === 1 ? ' on' : '')} disabled={disabled} title={t('Upvote')} aria-label={t('Upvote')}
        onClick={() => onVote(mine === 1 ? 0 : 1)}><ChevronUp size={18} strokeWidth={2.25} /></button>
      <span className={'score' + (score > 0 ? ' pos' : score < 0 ? ' neg' : '')}>{score}</span>
      <button className={'down' + (mine === -1 ? ' on' : '')} disabled={disabled} title={t('Downvote')} aria-label={t('Downvote')}
        onClick={() => onVote(mine === -1 ? 0 : -1)}><ChevronDown size={18} strokeWidth={2.25} /></button>
    </div>
  );
}

export default function PostPage() {
  const { id } = useParams<{ id: string }>();
  const { t, lang, user } = useApp();
  const act = useAction();
  const router = useRouter();
  const [post, setPost] = useState<any>(null);
  const [error, setError] = useState('');
  const [reply, setReply] = useState('');
  const [editing, setEditing] = useState(false);
  const [editReply, setEditReply] = useState<{ id: string; body: string } | null>(null);
  const [report, setReport] = useState<{ type: string; id: string } | null>(null);
  const [nb, setNb] = useState<string | null>(null);

  const load = useCallback(() => api.get(`/forum/posts/${id}`).then(setPost).catch((e) => setError(e.message)), [id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (post?.project && post.notebookPath) {
      api.get(`/projects/${post.project.id}/files/content` + q({ path: post.notebookPath })).then((r) => setNb(r.content)).catch(() => setNb(null));
    }
  }, [post?.project, post?.notebookPath]);

  if (error) return <div className="page"><div className="alert err">{error}</div></div>;
  if (!post) return <LoadingPage />;

  const isAdmin = user?.role === 'admin';
  const isAuthor = user?.id === post.authorId;
  const vote = async (targetType: string, targetId: string, value: number) => {
    const r = await act(() => api.post('/forum/vote', { targetType, targetId, value }));
    if (r) load();
  };
  const sortedReplies = [...post.replies].sort((a, b) => (a.id === post.acceptedReplyId ? -1 : b.id === post.acceptedReplyId ? 1 : 0));

  return (
    <div className="page" style={{ maxWidth: 1000 }}>
      <Link href="/forum" className="btn sm ghost mb"><ArrowLeft size={14} /> {t('Forum')}</Link>
      {editing ? (
        <PostForm
          initial={{ title: post.title, body: post.body, tags: post.tags.join(', '), isQuestion: post.isQuestion, categoryId: post.categoryId, projectId: post.projectId, notebookPath: post.notebookPath || '' }}
          submitLabel={t('Save changes')}
          onSubmit={async (f) => { if (await act(() => api.put(`/forum/posts/${id}`, f))) { setEditing(false); load(); } }}
        />
      ) : (
        <>
          <h1 style={{ fontSize: 24 }}>{post.pinned && <Pin size={18} />} {post.locked && <Lock size={18} />} {post.title}</h1>
          <div className="row small muted mb wrap">
            <span className="badge">{lang === 'ru' ? post.category.nameRu : post.category.nameEn}</span>
            {post.isQuestion && <span className={`badge ${post.acceptedReplyId ? 'ok' : 'warn'}`}>{post.acceptedReplyId ? t('answered') : t('question')}</span>}
            {post.tags.map((tg: string) => <Link key={tg} href={`/forum?tag=${tg}`} className="tag">{tg}</Link>)}
            <span className="grow" />
            {t('{n} views', { n: post.viewCount })}
          </div>
          {post.deleted && <div className="alert err">{t('This discussion was removed.')}</div>}

          <div className="answer" style={{ borderTop: '1px solid var(--border)' }}>
            <Vote score={post.score} mine={post.myVotes[post.id] || 0} onVote={(v) => vote('post', post.id, v)} disabled={!user || isAuthor} />
            <div className="grow" style={{ minWidth: 0 }}>
              <Markdown>{post.body}</Markdown>
              {post.project && (
                <div className="card card-body mt">
                  <div className="row"><FolderGit2 size={16} /><Link href={`/projects/${post.project.id}${post.notebookPath ? `?file=${encodeURIComponent(post.notebookPath)}` : ''}`}><b>{post.project.name}</b></Link>
                    {post.notebookPath && <span className="muted small"><NotebookPen size={12} /> {post.notebookPath}</span>}
                    <span className="grow" /><Link className="btn sm" href={`/projects/${post.project.id}`}>{t('Open project')}</Link></div>
                  {post.project.description && <div className="muted small mt-s">{post.project.description}</div>}
                  {nb && <div className="mt" style={{ maxHeight: 500, overflow: 'auto', borderTop: '1px solid var(--border)', paddingTop: 10 }}><NotebookView content={nb} /></div>}
                </div>
              )}
              <div className="row small mt">
                {user && (isAuthor || isAdmin) && <button className="btn sm ghost" onClick={() => setEditing(true)}><Pencil size={12} /> {t('Edit')}</button>}
                {user && (isAuthor || isAdmin) && <button className="btn sm ghost danger" onClick={async () => { if (confirm(t('Delete this discussion?')) && await act(() => api.del(`/forum/posts/${id}`))) router.push('/forum'); }}><Trash2 size={12} /> {t('Delete')}</button>}
                {isAdmin && <button className="btn sm ghost" onClick={async () => { if (await act(() => api.post(`/forum/posts/${id}/moderate`, { pinned: !post.pinned }))) load(); }}><Pin size={12} /> {post.pinned ? t('Unpin') : t('Pin')}</button>}
                {isAdmin && <button className="btn sm ghost" onClick={async () => { if (await act(() => api.post(`/forum/posts/${id}/moderate`, { locked: !post.locked }))) load(); }}>{post.locked ? <Unlock size={12} /> : <Lock size={12} />} {post.locked ? t('Unlock') : t('Lock')}</button>}
                {user && !isAuthor && <button className="btn sm ghost" onClick={() => setReport({ type: 'post', id: post.id })}><Flag size={12} /> {t('Report')}</button>}
                <span className="grow" />
                <div className="card" style={{ padding: '6px 10px', background: 'var(--accent-soft)', border: 0 }}>
                  <div className="row small"><Avatar name={post.author.username} /><div><Link href={`/u/${post.author.username}`}><b>{post.author.username}</b></Link> <span className="muted">· {post.author.reputation} {t('rep')}</span><div className="muted">{t('asked {t}', { t: ago(post.createdAt, lang) })}</div></div></div>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      <h3 className="mt">{t('{n} replies', { n: post.replies.filter((r: any) => !r.deleted).length })}</h3>
      {sortedReplies.map((r: any) => (
        <div key={r.id} id={`reply-${r.id}`} className={`answer ${r.id === post.acceptedReplyId ? 'accepted' : ''}`}>
          <div className="col" style={{ alignItems: 'center', gap: 6 }}>
            <Vote score={r.score} mine={post.myVotes[r.id] || 0} onVote={(v) => vote('reply', r.id, v)} disabled={!user || user.id === r.authorId || r.deleted} />
            {r.id === post.acceptedReplyId && <Check size={26} className="accepted-mark" />}
          </div>
          <div className="grow" style={{ minWidth: 0 }}>
            {r.deleted ? <span className="muted">{t('This reply was removed.')}</span> : editReply?.id === r.id ? (
              <>
                <MarkdownEditor value={editReply!.body} onChange={(v) => setEditReply({ id: r.id, body: v })} />
                <div className="row mt-s"><button className="btn sm primary" onClick={async () => { if (await act(() => api.put(`/forum/replies/${r.id}`, { body: editReply!.body }))) { setEditReply(null); load(); } }}>{t('Save')}</button><button className="btn sm" onClick={() => setEditReply(null)}>{t('Cancel')}</button></div>
              </>
            ) : <Markdown>{r.body}</Markdown>}
            <div className="row small mt-s muted">
              {!r.deleted && post.isQuestion && user && (isAuthor || isAdmin) && (
                <button className="btn sm ghost" onClick={async () => { if (await act(() => api.post(`/forum/posts/${id}/accept`, { replyId: r.id === post.acceptedReplyId ? null : r.id }))) load(); }}>
                  <Check size={12} /> {r.id === post.acceptedReplyId ? t('Unaccept') : t('Accept answer')}
                </button>
              )}
              {!r.deleted && user && (user.id === r.authorId || isAdmin) && <button className="btn sm ghost" onClick={() => setEditReply({ id: r.id, body: r.body })}><Pencil size={12} /></button>}
              {!r.deleted && user && (user.id === r.authorId || isAdmin) && <button className="btn sm ghost danger" onClick={async () => { if (confirm(t('Delete this reply?')) && await act(() => api.del(`/forum/replies/${r.id}`))) load(); }}><Trash2 size={12} /></button>}
              {!r.deleted && user && user.id !== r.authorId && <button className="btn sm ghost" onClick={() => setReport({ type: 'reply', id: r.id })}><Flag size={12} /></button>}
              <span className="grow" />
              <Avatar name={r.author.username} /><Link href={`/u/${r.author.username}`}>{r.author.username}</Link> · {r.author.reputation} {t('rep')} · {ago(r.createdAt, lang)}
            </div>
          </div>
        </div>
      ))}

      {user && !post.deleted && (!post.locked || isAdmin) ? (
        <div className="mt">
          <h3>{t('Your reply')}</h3>
          <MarkdownEditor value={reply} onChange={setReply} rows={6} />
          <button className="btn primary mt-s" disabled={!reply.trim()} onClick={async () => { if (await act(() => api.post(`/forum/posts/${id}/replies`, { body: reply }))) { setReply(''); load(); } }}>{t('Post reply')}</button>
        </div>
      ) : post.locked ? <div className="alert info mt">{t('This discussion is locked.')}</div> : !user && <div className="alert info mt"><Link href={`/login?next=/forum/${id}`}>{t('Log in')}</Link> {t('to reply.')}</div>}

      {report && <ReportModal target={report} onClose={() => setReport(null)} />}
    </div>
  );
}

function ReportModal({ target, onClose }: { target: { type: string; id: string }; onClose: () => void }) {
  const { t } = useApp();
  const act = useAction();
  const [reason, setReason] = useState('');
  return (
    <Modal title={t('Report content')} onClose={onClose} footer={<><button className="btn" onClick={onClose}>{t('Cancel')}</button><button className="btn primary" disabled={!reason.trim()} onClick={async () => { if (await act(() => api.post('/forum/report', { targetType: target.type, targetId: target.id, reason }), t('Thank you. Moderators will review it.'))) onClose(); }}>{t('Send report')}</button></>}>
      <label>{t('What is wrong with this content?')}</label>
      <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={4} />
    </Modal>
  );
}
