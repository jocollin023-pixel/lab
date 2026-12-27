export function bytes(n: number) {
  if (!n) return '0 B';

  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));

  return `${(n / Math.pow(1024, i)).toFixed(i ? 1 : 0)} ${u[i]}`;
}

export function ago(d: string | number | Date, lang = 'en') {
  const t = new Date(d).getTime();
  const s = Math.round((Date.now() - t) / 1000);
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });

  if (Math.abs(s) < 60) return rtf.format(-s, 'second');

  if (Math.abs(s) < 3600) return rtf.format(-Math.round(s / 60), 'minute');

  if (Math.abs(s) < 86400) return rtf.format(-Math.round(s / 3600), 'hour');

  if (Math.abs(s) < 86400 * 30) return rtf.format(-Math.round(s / 86400), 'day');

  return new Date(d).toLocaleDateString(lang);
}

export function dateTime(d: string | Date | null | undefined, lang = 'en') {
  if (!d) return '—';

  return new Date(d).toLocaleString(lang);
}

export function duration(ms: number) {
  if (ms < 0 || !isFinite(ms)) return '—';

  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;

  return h ? `${h}h ${m}m` : m ? `${m}m ${sec}s` : `${sec}s`;
}

/** Strip ANSI escape codes (used for logs and notebook tracebacks) */
export function stripAnsi(s: string) {
  return s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
}

export function fileIcon(name: string) {
  const ext = name.split('.').pop()?.toLowerCase();

  return ext || '';
}

export function langOf(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase();

  return (
    (
      {
        py: 'python',
        md: 'markdown',
        json: 'json',
        ipynb: 'json',
        js: 'javascript',
        ts: 'javascript',
        jsx: 'javascript',
        tsx: 'javascript',
      } as any
    )[ext || ''] || 'text'
  );
}
