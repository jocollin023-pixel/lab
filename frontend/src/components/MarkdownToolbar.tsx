'use client';

import type { EditorView } from '@codemirror/view';
import {
  Bold,
  Code,
  Columns2,
  Heading,
  Image as ImageIcon,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  Quote,
  Sigma,
  Smile,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useApp } from '@/lib/app-context';
import * as md from '@/lib/md-format';

const EMOJI = [
  '😀',
  '😄',
  '😊',
  '😉',
  '😍',
  '🤔',
  '😅',
  '😂',
  '😎',
  '🙂',
  '😢',
  '😮',
  '🙏',
  '👍',
  '👎',
  '👏',
  '🙌',
  '💪',
  '👀',
  '🎉',
  '🔥',
  '✨',
  '⭐',
  '❤️',
  '💡',
  '📌',
  '📈',
  '📊',
  '📝',
  '📎',
  '🔍',
  '🧪',
  '🧠',
  '🐍',
  '💻',
  '⚙️',
  '🚀',
  '✅',
  '❌',
  '⚠️',
  '❓',
  '❗',
  '➡️',
  '⬅️',
  '⏱️',
  '🗂️',
  '📦',
  '🔗',
];

/** Runs a formatting command on a CodeMirror view (notebook text cells) */
export function applyToView(view: EditorView, cmd: md.MdCommand) {
  const s = view.state.selection.main;
  const e = cmd({ text: view.state.doc.toString(), from: s.from, to: s.to });

  view.dispatch({
    changes: { from: e.from, to: e.to, insert: e.insert },
    selection: { anchor: e.selFrom, head: e.selTo },
    scrollIntoView: true,
  });
  view.focus();
}

/**
 * Runs a formatting command on a <textarea> whose value is controlled by React. Returns the new selection: the caller
 * sets it once React has written the new value (useLayoutEffect), so nothing typed meanwhile lands outside it.
 */
export function applyToTextarea(
  ta: HTMLTextAreaElement,
  value: string,
  onChange: (v: string) => void,
  cmd: md.MdCommand,
): [number, number] {
  const e = cmd({ text: value, from: ta.selectionStart, to: ta.selectionEnd });

  onChange(value.slice(0, e.from) + e.insert + value.slice(e.to));

  return [e.selFrom, e.selTo];
}

/** Ctrl/⌘+B, I, K, E (code) → the command, or null */
export function shortcut(e: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): md.MdCommand | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return null;

  switch (e.key.toLowerCase()) {
    case 'b':
      return md.wrap('**', '**', 'bold text');
    case 'i':
      return md.wrap('*', '*', 'italic text');
    case 'k':
      return md.link;
    case 'e':
      return md.wrap('`', '`', 'code');
    default:
      return null;
  }
}

/**
 * The formatting bar above a markdown editor: heading, bold, italic, code, link, image, quote, lists, rule, math,
 * emoji, the preview switch and (optionally) Close. `run` applies a command to the editor it belongs to.
 * Buttons never take the focus, so the editor keeps its selection.
 */
export function MarkdownToolbar({
  run,
  onImage,
  preview,
  onPreview,
  onClose,
  busy,
}: {
  run: (cmd: md.MdCommand) => void;
  /** replaces the default ![image](url) template (e.g. upload a file) */
  onImage?: () => void;
  preview: boolean;
  onPreview: () => void;
  onClose?: () => void;
  busy?: boolean;
}) {
  const { t } = useApp();
  const [emoji, setEmoji] = useState(false);
  const pop = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!emoji) return;

    const close = (e: MouseEvent) => {
      if (!pop.current?.contains(e.target as Node)) setEmoji(false);
    };

    document.addEventListener('mousedown', close);

    return () => document.removeEventListener('mousedown', close);
  }, [emoji]);

  const B = ({
    title,
    icon,
    cmd,
    onClick,
    active,
    disabled,
  }: {
    title: string;
    icon: React.ReactNode;
    cmd?: md.MdCommand;
    onClick?: () => void;
    active?: boolean;
    disabled?: boolean;
  }) => (
    <button
      type="button"
      className={`md-tool ${active ? 'active' : ''}`}
      title={title}
      aria-label={title}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => (cmd ? run(cmd) : onClick?.())}
    >
      {icon}
    </button>
  );

  return (
    <div className="md-toolbar" role="toolbar" aria-label={t('Formatting')}>
      <B title={t('Heading')} icon={<Heading size={16} />} cmd={md.heading} />
      <B title={`${t('Bold')} (Ctrl+B)`} icon={<Bold size={16} />} cmd={md.wrap('**', '**', t('bold text'))} />
      <B title={`${t('Italic')} (Ctrl+I)`} icon={<Italic size={16} />} cmd={md.wrap('*', '*', t('italic text'))} />
      <B title={`${t('Code')} (Ctrl+E)`} icon={<Code size={16} />} cmd={md.wrap('`', '`', 'code')} />
      <B title={`${t('Link')} (Ctrl+K)`} icon={<Link2 size={16} />} cmd={md.link} />
      {onImage ? (
        <B
          title={busy ? t('Uploading…') : t('Image or file')}
          icon={<ImageIcon size={16} />}
          onClick={onImage}
          disabled={busy}
        />
      ) : (
        <B title={t('Image')} icon={<ImageIcon size={16} />} cmd={md.image} />
      )}
      <B title={t('Quote')} icon={<Quote size={16} />} cmd={md.quote} />
      <B title={t('Numbered list')} icon={<ListOrdered size={16} />} cmd={md.numberedList} />
      <B title={t('Bulleted list')} icon={<List size={16} />} cmd={md.bulletList} />
      <B title={t('Horizontal rule')} icon={<Minus size={16} />} cmd={md.rule} />
      <B title={t('Math (LaTeX)')} icon={<Sigma size={16} />} cmd={md.math} />
      <div className="md-emoji-wrap" ref={pop}>
        <B title={t('Emoji')} icon={<Smile size={16} />} onClick={() => setEmoji((v) => !v)} active={emoji} />
        {emoji && (
          <div className="md-emoji" role="listbox" aria-label={t('Emoji')}>
            {EMOJI.map((e) => (
              <button
                type="button"
                key={e}
                onMouseDown={(ev) => ev.preventDefault()}
                onClick={() => {
                  run(md.insertText(e));
                  setEmoji(false);
                }}
              >
                {e}
              </button>
            ))}
          </div>
        )}
      </div>
      <B
        title={preview ? t('Hide preview') : t('Show preview')}
        icon={<Columns2 size={16} />}
        onClick={onPreview}
        active={preview}
      />
      {onClose && (
        <button type="button" className="md-close" onMouseDown={(e) => e.preventDefault()} onClick={onClose}>
          {t('Close')}
        </button>
      )}
    </div>
  );
}
