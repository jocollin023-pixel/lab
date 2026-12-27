'use client';

import { FileCode2, Send, Trash2, X } from 'lucide-react';
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useApp } from '@/lib/app-context';
import type { ChatMessage, ProjectChat } from '@/lib/chat';
import { Markdown } from '../Markdown';
import { Alert } from '@/components/ui';

const GROUP_MS = 5 * 60_000;

/** Chat keeps the author's line breaks (Markdown would join single lines); code blocks stay as they are */
const keepBreaks = (s: string) =>
  s
    .split(/(```[\s\S]*?```)/g)
    .map((part, i) => (i % 2 ? part : part.replace(/\n/g, '  \n')))
    .join('');

/** Project chat drawer: messages, who is online, who is typing */
export function ChatPanel({
  chat,
  onClose,
  currentFile,
  onOpenFile,
  canModerate,
}: {
  chat: ProjectChat;
  onClose: () => void;
  currentFile: string | null;
  onOpenFile: (path: string) => void;
  canModerate: boolean;
}) {
  const { t, lang } = useApp();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const atBottom = useRef(true);
  const prevCount = useRef(0);
  const prevFirst = useRef<string | null>(null);
  const prevHeight = useRef(0);

  useEffect(() => {
    chat.setOpen(true);
    inputRef.current?.focus();
    document.body.classList.add('chat-open'); // wide screens make room for the panel

    return () => {
      chat.setOpen(false);
      document.body.classList.remove('chat-open');
    };
  }, [chat]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };

    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // keep the view at the bottom for new messages (if it was there), and in place when older ones are loaded above
  useLayoutEffect(() => {
    const el = listRef.current;

    if (!el) return;

    const first = chat.messages[0]?.id || null;

    if (prevFirst.current && first !== prevFirst.current && chat.messages.length > prevCount.current) {
      el.scrollTop = el.scrollHeight - prevHeight.current + el.scrollTop;
    } else if (atBottom.current || chat.messages[chat.messages.length - 1]?.user.id === chat.you?.id) {
      el.scrollTop = el.scrollHeight;
    }

    prevFirst.current = first;
    prevCount.current = chat.messages.length;
    prevHeight.current = el.scrollHeight;
  });

  const send = async () => {
    const body = text.trim();

    if (!body || sending) return;

    setSending(true);
    setError('');

    try {
      await chat.send(body, currentFile);
      setText('');
      atBottom.current = true;
    } catch (error: any) {
      setError(error.message);
    }

    setSending(false);
    inputRef.current?.focus();
  };

  const day = (d: string) =>
    new Date(d).toLocaleDateString(lang === 'ru' ? 'ru-RU' : 'en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'long',
    });
  const time = (d: string) =>
    new Date(d).toLocaleTimeString(lang === 'ru' ? 'ru-RU' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
  const today = day(new Date().toISOString());
  const typing = chat.typing
    .filter((x) => x.until > Date.now() && x.user.id !== chat.you?.id)
    .map((x) => x.user.username);
  const others = chat.online.filter((u) => u.id !== chat.you?.id);

  return (
    <aside className="chat-panel" aria-label={t('Project chat')}>
      <div className="chat-head">
        <b>{t('Project chat')}</b>
        <div className="chat-online" title={chat.online.map((u) => u.username).join(', ')}>
          {chat.online.slice(0, 5).map((u) => (
            <span key={u.id} className="chat-dot-avatar" style={{ background: u.color }}>
              {u.username.slice(0, 2)}
            </span>
          ))}
          {chat.online.length > 5 && <span className="small muted">+{chat.online.length - 5}</span>}
          <span className="small muted">
            {others.length ? t('{n} online', { n: chat.online.length }) : t('only you here')}
          </span>
        </div>
        <button className="btn ghost icon sm" onClick={onClose} title={t('Close')}>
          <X size={15} />
        </button>
      </div>

      <div
        className="chat-list"
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget;

          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {chat.hasMore && (
          <button className="btn sm ghost chat-more" onClick={() => chat.loadOlder()}>
            {t('Load earlier messages')}
          </button>
        )}
        {chat.status === 'error' && (
          <Alert kind="err" className="small">
            {chat.error}
          </Alert>
        )}
        {chat.status === 'ready' && !chat.messages.length && (
          <div className="chat-empty muted small">{t('No messages yet. Say hello to your collaborators.')}</div>
        )}
        {chat.messages.map((m, i) => {
          const prev: ChatMessage | undefined = chat.messages[i - 1];
          const newDay = !prev || day(prev.createdAt) !== day(m.createdAt);
          const grouped =
            !newDay &&
            prev &&
            prev.user.id === m.user.id &&
            !prev.deleted &&
            new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() < GROUP_MS;
          const mine = m.user.id === chat.you?.id;

          return (
            <Fragment key={m.id}>
              {newDay && (
                <div className="chat-day">
                  <span>{day(m.createdAt) === today ? t('Today') : day(m.createdAt)}</span>
                </div>
              )}
              <div className={`chat-msg ${grouped ? 'grouped' : ''} ${mine ? 'mine' : ''}`}>
                {!grouped && (
                  <div className="chat-meta">
                    <span className="chat-dot-avatar" style={{ background: m.user.color }}>
                      {m.user.username.slice(0, 2)}
                    </span>
                    <b style={{ color: m.user.color }}>{m.user.username}</b>
                    <span className="muted small">{time(m.createdAt)}</span>
                  </div>
                )}
                <div className="chat-body" title={grouped ? time(m.createdAt) : undefined}>
                  {m.deleted ? (
                    <span className="muted small">
                      <i>{t('Message deleted')}</i>
                    </span>
                  ) : (
                    <Markdown>{keepBreaks(m.body)}</Markdown>
                  )}
                  {m.file && !m.deleted && (
                    <button
                      className="chat-file"
                      onClick={() => onOpenFile(m.file!)}
                      title={t('Open {file}', { file: m.file })}
                    >
                      <FileCode2 size={11} /> {m.file}
                    </button>
                  )}
                </div>
                {!m.deleted && (mine || canModerate) && (
                  <button
                    className="chat-del btn ghost icon sm"
                    title={t('Delete message')}
                    onClick={() => {
                      if (confirm(t('Delete this message?'))) chat.remove(m.id).catch((e) => setError(e.message));
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                )}
              </div>
            </Fragment>
          );
        })}
      </div>

      <div className="chat-typing small muted">
        {typing.length === 1
          ? t('{name} is typing…', { name: typing[0] })
          : typing.length > 1
            ? t('{names} are typing…', { names: typing.join(', ') })
            : ''}
      </div>
      {error && (
        <Alert kind="err" className="small chat-error">
          {error}
        </Alert>
      )}
      <div className="chat-compose">
        {currentFile && (
          <div className="chat-context small muted">
            <FileCode2 size={11} /> {t('in {file}', { file: currentFile })}
          </div>
        )}
        <div className="row">
          <textarea
            ref={inputRef}
            rows={Math.min(5, Math.max(1, text.split('\n').length))}
            value={text}
            placeholder={
              chat.status === 'ready'
                ? t('Message…')
                : chat.status === 'offline'
                  ? t('Reconnecting…')
                  : t('Connecting…')
            }
            title={t('Enter to send, Shift+Enter for a new line')}
            disabled={chat.status !== 'ready'}
            onChange={(e) => {
              setText(e.target.value);

              if (e.target.value) chat.typingPing();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
            maxLength={4000}
          />
          <button
            className="btn primary icon"
            onClick={send}
            disabled={!text.trim() || sending || chat.status !== 'ready'}
            title={t('Send')}
          >
            <Send size={15} />
          </button>
        </div>
      </div>
    </aside>
  );
}
