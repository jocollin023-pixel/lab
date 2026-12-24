'use client';
import { ImagePlus } from 'lucide-react';
import { useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-context';

/** Turn @username into profile links (outside code) */
function linkMentions(src: string) {
  return src
    .split(/(```[\s\S]*?```|`[^`]*`)/g)
    .map((part, i) => (i % 2 ? part : part.replace(/(^|[^\w@/])@([a-zA-Z0-9_.-]{2,64})/g, '$1[@$2](/u/$2)')))
    .join('');
}

/** Safe markdown: raw HTML is not rendered; code is highlighted locally */
export function Markdown({ children, mentions = true }: { children: string; mentions?: boolean }) {
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeHighlight, { detect: true, ignoreMissing: true }]]}
        components={{ a: ({ node, ...p }) => <a {...p} target={p.href?.startsWith('/') ? undefined : '_blank'} rel="noreferrer" /> }}
      >
        {mentions ? linkMentions(children || '') : children || ''}
      </ReactMarkdown>
    </div>
  );
}

/** Markdown editor with Write/Preview and attachment upload (images and files) */
export function MarkdownEditor({ value, onChange, rows = 8, placeholder }: { value: string; onChange: (v: string) => void; rows?: number; placeholder?: string }) {
  const { t, toast } = useApp();
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);

  const insert = (text: string) => {
    const ta = taRef.current;
    if (!ta) return onChange(value + text);
    const s = ta.selectionStart, e = ta.selectionEnd;
    onChange(value.slice(0, s) + text + value.slice(e));
  };

  const upload = async (file: File) => {
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const r = await api.upload('/forum/attachments', fd);
      insert(r.image ? `![${r.name}](${r.url})` : `[${r.name}](${r.url})`);
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div>
      <div className="row between" style={{ marginBottom: 6 }}>
        <div className="seg">
          <button type="button" className={tab === 'write' ? 'active' : ''} onClick={() => setTab('write')}>{t('Write')}</button>
          <button type="button" className={tab === 'preview' ? 'active' : ''} onClick={() => setTab('preview')}>{t('Preview')}</button>
        </div>
        <button type="button" className="btn sm ghost" onClick={() => fileRef.current?.click()} disabled={uploading}>
          <ImagePlus size={14} /> {uploading ? t('Uploading…') : t('Attach file')}
        </button>
        <input ref={fileRef} type="file" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
      </div>
      {tab === 'write' ? (
        <textarea
          ref={taRef}
          rows={rows}
          value={value}
          placeholder={placeholder || t('Markdown supported. Use ``` for code blocks and @username to mention.')}
          onChange={(e) => onChange(e.target.value)}
          onPaste={(e) => {
            const f = e.clipboardData.files?.[0];
            if (f) { e.preventDefault(); upload(f); }
          }}
          onDrop={(e) => {
            const f = e.dataTransfer.files?.[0];
            if (f) { e.preventDefault(); upload(f); }
          }}
          style={{ fontFamily: 'var(--mono)', fontSize: 13 }}
        />
      ) : (
        <div className="card card-body" style={{ minHeight: rows * 22 }}>
          {value.trim() ? <Markdown>{value}</Markdown> : <span className="muted">{t('Nothing to preview')}</span>}
        </div>
      )}
    </div>
  );
}
