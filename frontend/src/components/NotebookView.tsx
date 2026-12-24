'use client';
import { useMemo } from 'react';
import { useApp } from '@/lib/app-context';
import { stripAnsi } from '@/lib/format';
import { Markdown } from './Markdown';

const src = (s: any) => (Array.isArray(s) ? s.join('') : String(s ?? ''));

function Output({ o }: { o: any }) {
  if (o.output_type === 'stream') return <pre className={o.name === 'stderr' ? 'stderr' : ''}>{stripAnsi(src(o.text))}</pre>;
  if (o.output_type === 'error') return <pre className="stderr">{stripAnsi((o.traceback || []).join('\n')) || `${o.ename}: ${o.evalue}`}</pre>;
  const d = o.data || {};
  if (d['image/png']) return <img alt="output" src={`data:image/png;base64,${src(d['image/png']).replace(/\n/g, '')}`} />;
  if (d['image/jpeg']) return <img alt="output" src={`data:image/jpeg;base64,${src(d['image/jpeg']).replace(/\n/g, '')}`} />;
  if (d['image/svg+xml']) return <img alt="output" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(src(d['image/svg+xml']))}`} />;
  if (d['text/html']) {
    // Rendered in a sandboxed frame: notebook HTML (pandas tables, widgets) cannot run scripts against the platform
    const html = `<style>body{font:13px system-ui,sans-serif;margin:4px}table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:3px 8px}</style>${src(d['text/html'])}`;
    return <iframe sandbox="" srcDoc={html} onLoad={(e) => { const f = e.currentTarget; try { f.style.height = (f.contentWindow?.document.body.scrollHeight || 150) + 20 + 'px'; } catch { f.style.height = '300px'; } }} />;
  }
  if (d['text/markdown']) return <Markdown>{src(d['text/markdown'])}</Markdown>;
  if (d['text/plain']) return <pre>{stripAnsi(src(d['text/plain']))}</pre>;
  return null;
}

/**
 * Read-only notebook renderer (used for viewers, public projects, version history and forum links).
 * In `editable` mode cell sources can be edited without a kernel: editing and execution rights are separate.
 */
export function NotebookView({ content, editable, onChange }: { content: string; editable?: boolean; onChange?: (json: string) => void }) {
  const { t } = useApp();
  const nb = useMemo(() => {
    try { return JSON.parse(content); } catch { return null; }
  }, [content]);
  if (!nb) return <div className="alert err">{t('This notebook could not be parsed.')}</div>;
  const cells: any[] = nb.cells || [];

  const update = (i: number, source: string) => {
    const next = { ...nb, cells: cells.map((c, j) => (j === i ? { ...c, source: source.split(/(?<=\n)/) } : c)) };
    onChange?.(JSON.stringify(next, null, 1));
  };

  return (
    <div className="nb">
      {cells.map((c, i) => (
        <div key={i} className={`nb-cell ${editable ? 'editing' : ''}`}>
          <div className="nb-prompt">{c.cell_type === 'code' ? `[${c.execution_count ?? ' '}]:` : ''}</div>
          <div style={{ minWidth: 0 }}>
            {editable ? (
              <textarea value={src(c.source)} rows={Math.min(30, src(c.source).split('\n').length + 1)} onChange={(e) => update(i, e.target.value)} />
            ) : c.cell_type === 'markdown' ? (
              <div className="nb-md"><Markdown mentions={false}>{src(c.source)}</Markdown></div>
            ) : c.cell_type === 'code' ? (
              <div className="nb-src"><Markdown mentions={false}>{'```python\n' + src(c.source) + '\n```'}</Markdown></div>
            ) : (
              <pre>{src(c.source)}</pre>
            )}
            {c.cell_type === 'code' && c.outputs?.length > 0 && (
              <div className="nb-out">{c.outputs.map((o: any, k: number) => <Output key={k} o={o} />)}</div>
            )}
          </div>
        </div>
      ))}
      {!cells.length && <div className="muted">{t('Empty notebook')}</div>}
    </div>
  );
}
