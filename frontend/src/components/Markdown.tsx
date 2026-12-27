'use client';

import 'katex/dist/katex.min.css';
import { useLayoutEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-context';
import { applyToTextarea, MarkdownToolbar, shortcut } from './MarkdownToolbar';

/** Turn @username into profile links (outside code) */
function linkMentions(src: string) {
  return src
    .split(/(```[\s\S]*?```|`[^`]*`)/g)
    .map((part, i) => (i % 2 ? part : part.replace(/(^|[^\w@/])@([a-zA-Z0-9_.-]{2,64})/g, '$1[@$2](/u/$2)')))
    .join('');
}

/** Safe markdown: raw HTML is not rendered; code is highlighted and $math$ typeset locally (KaTeX) */
export function Markdown({ children, mentions = true }: { children: string; mentions?: boolean }) {
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[
          [rehypeKatex, { throwOnError: false, strict: false }],
          [rehypeHighlight, { detect: true, ignoreMissing: true }],
        ]}
        components={{
          a: ({ node, ...p }) => <a {...p} target={p.href?.startsWith('/') ? undefined : '_blank'} rel="noreferrer" />,
        }}
      >
        {mentions ? linkMentions(children || '') : children || ''}
      </ReactMarkdown>
    </div>
  );
}

/**
 * Markdown editor: a formatting toolbar, the text on the left and a live preview on the right (the toolbar's preview
 * button hides it). Images and files are uploaded by the image button, pasting or dropping.
 */
export function MarkdownEditor({
  value,
  onChange,
  rows = 8,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  rows?: number;
  placeholder?: string;
}) {
  const { t, toast } = useApp();
  const [preview, setPreview] = useState(true);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const valueRef = useRef(value);

  valueRef.current = value;

  // the selection a command chose, set as soon as React has written the new text
  const pendingSel = useRef<[number, number] | null>(null);

  useLayoutEffect(() => {
    const sel = pendingSel.current;
    const ta = taRef.current;

    if (!sel || !ta) return;

    pendingSel.current = null;
    ta.focus();
    ta.setSelectionRange(sel[0], sel[1]);
  }, [value]);

  const run = (cmd: Parameters<typeof applyToTextarea>[3]) => {
    if (taRef.current) pendingSel.current = applyToTextarea(taRef.current, valueRef.current, onChange, cmd);
  };

  const insert = (text: string) =>
    run(({ from, to }) => ({ from, to, insert: text, selFrom: from + text.length, selTo: from + text.length }));

  const upload = async (file: File) => {
    setUploading(true);

    try {
      const fd = new FormData();

      fd.append('file', file);

      const r = await api.upload('/forum/attachments', fd);

      insert(r.image ? `![${r.name}](${r.url})` : `[${r.name}](${r.url})`);
    } catch (error: any) {
      toast(error.message, 'error');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="md-editor">
      <MarkdownToolbar
        run={run}
        onImage={() => fileRef.current?.click()}
        busy={uploading}
        preview={preview}
        onPreview={() => setPreview((p) => !p)}
      />
      <input
        ref={fileRef}
        type="file"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];

          e.target.value = '';

          if (f) upload(f);
        }}
      />
      <div className={`md-split ${preview ? 'with-preview' : ''}`} style={{ minHeight: rows * 22 + 16 }}>
        <textarea
          ref={taRef}
          className="md-input"
          value={value}
          placeholder={placeholder || t('Markdown supported. Use ``` for code blocks and @username to mention.')}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            const cmd = shortcut(e);

            if (cmd) {
              e.preventDefault();
              run(cmd);
            }
          }}
          onPaste={(e) => {
            const f = e.clipboardData.files?.[0];

            if (f) {
              e.preventDefault();
              upload(f);
            }
          }}
          onDrop={(e) => {
            const f = e.dataTransfer.files?.[0];

            if (f) {
              e.preventDefault();
              upload(f);
            }
          }}
        />
        {preview && (
          <div className="md-preview">
            {value.trim() ? (
              <Markdown>{value}</Markdown>
            ) : (
              <span className="muted small">{t('Nothing to preview')}</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
