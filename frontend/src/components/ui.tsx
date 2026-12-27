'use client';

import { X, Copy, Check, Inbox } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '@/lib/app-context';

export function Spinner() {
  return <span className="spinner" />;
}

export function LoadingPage() {
  return (
    <div className="loading-page">
      <Spinner />
    </div>
  );
}

export function Modal({
  title,
  onClose,
  children,
  footer,
  size,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  size?: 'lg';
}) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();

    window.addEventListener('keydown', h);

    return () => window.removeEventListener('keydown', h);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${size || ''}`} role="dialog" aria-label={title}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="btn ghost icon sm" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function Empty({
  icon,
  title,
  children,
}: {
  icon?: React.ReactNode;
  title: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="empty">
      {icon || <Inbox size={36} />}
      <h3>{title}</h3>
      {children}
    </div>
  );
}

type AlertKind = 'err' | 'warn' | 'ok' | 'info';

/** A colored message box: errors, warnings, confirmations and notes */
export function Alert({
  kind = 'info',
  className = '',
  style,
  children,
}: {
  kind?: AlertKind;
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}) {
  return (
    <div className={`alert ${kind} ${className}`.trim()} style={style} role={kind === 'err' ? 'alert' : undefined}>
      {children}
    </div>
  );
}

/** A whole page that only shows an error (e.g. "Project not found") */
export function ErrorPage({ message }: { message: React.ReactNode }) {
  return (
    <div className="page">
      <Alert kind="err">{message}</Alert>
    </div>
  );
}

/**
 * A card with an optional header.
 *  - `title` (with an `icon`) is shown as the heading; `head` replaces the heading with custom content (filters, search);
 *  - `actions` go on the right of the header;
 *  - `padded` wraps the children in the standard body padding (leave it off for lists and tables).
 */
export function Card({
  title,
  icon,
  head,
  actions,
  padded,
  className = '',
  style,
  children,
}: {
  title?: React.ReactNode;
  icon?: React.ReactNode;
  head?: React.ReactNode;
  actions?: React.ReactNode;
  padded?: boolean;
  className?: string;
  style?: React.CSSProperties;
  children?: React.ReactNode;
}) {
  const hasHeader = title !== undefined || head !== undefined || actions !== undefined;

  return (
    <div className={`card ${className}`.trim()} style={style}>
      {hasHeader && (
        <div className="card-head">
          {title !== undefined && (
            <h3>
              {icon}
              {icon && ' '}
              {title}
            </h3>
          )}
          {head}
          {actions !== undefined && <div className="actions">{actions}</div>}
        </div>
      )}
      {padded ? <div className="card-body">{children}</div> : children}
    </div>
  );
}

/** A labelled form row: label above the control, with an optional hint below */
export function Field({
  label,
  hint,
  className = '',
  children,
}: {
  label: React.ReactNode;
  hint?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`field ${className}`.trim()}>
      <label>{label}</label>
      {children}
      {hint && <div className="muted small">{hint}</div>}
    </div>
  );
}

const COLORS = [
  '#3b5bdb',
  '#0ca678',
  '#e8590c',
  '#ae3ec9',
  '#1098ad',
  '#f03e3e',
  '#5c940d',
  '#d6336c',
  '#7048e8',
  '#f59f00',
];

/** A user's profile picture (`avatar`: its version from the API), or their initials on a color of their own */
export function Avatar({ name, size, avatar }: { name: string; size?: 'lg' | 'xl'; avatar?: number | null }) {
  const [broken, setBroken] = useState(false);
  let h = 0;

  for (const c of name || '?') h = (h * 31 + c.charCodeAt(0)) >>> 0;

  if (avatar && !broken) {
    return (
      <img
        className={`avatar ${size || ''}`}
        src={`/api/users/${encodeURIComponent(name)}/avatar?v=${avatar}`}
        alt={name}
        title={name}
        onError={() => setBroken(true)}
      />
    );
  }

  return (
    <span className={`avatar ${size || ''}`} style={{ background: COLORS[h % COLORS.length] }} title={name}>
      {(name || '?').slice(0, 2)}
    </span>
  );
}

export function UserLink({ user }: { user: { username: string } | null | undefined }) {
  if (!user) return <span className="muted">—</span>;

  return <Link href={`/u/${user.username}`}>{user.username}</Link>;
}

const STATUS: Record<string, string> = {
  running: 'info',
  queued: 'warn',
  starting: 'warn',
  completed: 'ok',
  failed: 'err',
  error: 'err',
  timeout: 'err',
  cancelled: '',
  stopped: '',
  open: 'ok',
  merged: 'accent',
  closed: '',
  pending: 'warn',
  active: 'ok',
  suspended: 'err',
  approved: 'ok',
  rejected: 'err',
};

export function StatusBadge({ status }: { status: string }) {
  const { t } = useApp();
  const kind = STATUS[status] ?? '';

  return (
    <span className={`badge ${kind}`}>
      {(status === 'running' || status === 'starting' || status === 'queued') && (
        <span className={`dot ${kind} pulse`} />
      )}
      {t(status)}
    </span>
  );
}

/** Render children in the application's top bar (next to the user menu) instead of in the page */
export function TopbarPortal({ children }: { children: React.ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  useEffect(() => {
    setSlot(document.getElementById('topbar-slot'));
  }, []);

  return slot ? createPortal(children, slot) : null;
}

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  iconOnly,
}: {
  tabs: { id: T; label: string; icon?: React.ReactNode; count?: number }[];
  value: T;
  onChange: (v: T) => void;
  iconOnly?: boolean;
}) {
  return (
    <div className={`tabs${iconOnly ? ' icon-only' : ''}`} role="tablist">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          role="tab"
          aria-selected={value === tab.id}
          className={value === tab.id ? 'active' : ''}
          onClick={() => onChange(tab.id)}
          title={iconOnly ? tab.label : undefined}
          aria-label={iconOnly ? tab.label : undefined}
        >
          {tab.icon}
          {!iconOnly && tab.label}
          {tab.count ? <span className="badge">{tab.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function CopyButton({ text, small }: { text: string; small?: boolean }) {
  const [done, setDone] = useState(false);
  const { t } = useApp();

  return (
    <button
      className={`btn ${small ? 'sm' : ''} icon ghost copy`}
      title={t('Copy')}
      onClick={() => {
        const ta = document.createElement('textarea');

        ta.value = text;
        document.body.appendChild(ta);
        ta.select();

        try {
          navigator.clipboard?.writeText(text).catch(() => document.execCommand('copy'));
        } catch {
          document.execCommand('copy');
        }

        ta.remove();
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
}

export function CodeBlock({ code }: { code: string }) {
  return (
    <div className="code-block">
      <pre>{code}</pre>
      <CopyButton text={code} small />
    </div>
  );
}

/** Dropdown menu anchored to a trigger button */
export function Dropdown({
  trigger,
  children,
  align = 'right',
}: {
  trigger: React.ReactNode;
  children: React.ReactNode;
  align?: 'left' | 'right';
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);

    document.addEventListener('mousedown', h);

    return () => document.removeEventListener('mousedown', h);
  }, [open]);

  return (
    <div ref={ref} style={{ position: 'relative', display: 'inline-block' }}>
      <span
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
      >
        {trigger}
      </span>
      {open && (
        <div className="menu" style={{ [align]: 0, top: '100%', marginTop: 4 }} onClick={() => setOpen(false)}>
          {children}
        </div>
      )}
    </div>
  );
}

export function Meter({ value, max }: { value: number; max: number }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;

  return (
    <div className={`meter ${pct > 90 ? 'err' : pct > 75 ? 'warn' : ''}`}>
      <div style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Pager({
  page,
  total,
  pageSize,
  onPage,
}: {
  page: number;
  total: number;
  pageSize: number;
  onPage: (p: number) => void;
}) {
  const { t } = useApp();
  const pages = Math.max(1, Math.ceil(total / pageSize));

  if (pages <= 1) return null;

  return (
    <div className="pager">
      <button className="btn sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        {t('Previous')}
      </button>
      <span className="muted small">{t('Page {p} of {n}', { p: page, n: pages })}</span>
      <button className="btn sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        {t('Next')}
      </button>
    </div>
  );
}

/** Prompt-style modal returning a string */
export function PromptModal({
  title,
  label,
  initial = '',
  onSubmit,
  onClose,
  submitLabel,
}: {
  title: string;
  label: string;
  initial?: string;
  onSubmit: (v: string) => void;
  onClose: () => void;
  submitLabel?: string;
}) {
  const [v, setV] = useState(initial);
  const { t } = useApp();

  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button className="btn primary" disabled={!v.trim()} onClick={() => onSubmit(v.trim())}>
            {submitLabel || t('OK')}
          </button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();

          if (v.trim()) onSubmit(v.trim());
        }}
      >
        <label>{label}</label>
        <input
          autoFocus
          value={v}
          onChange={(e) => setV(e.target.value)}
          onFocus={(e) => {
            const dot = e.target.value.lastIndexOf('.');

            if (dot > 0) e.target.setSelectionRange(0, dot);
          }}
        />
      </form>
    </Modal>
  );
}
