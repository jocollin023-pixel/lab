'use client';

import { useMemo } from 'react';
import { useApp } from '@/lib/app-context';
import { Markdown } from './Markdown';
import { Outputs } from './notebook/Outputs';
import { Alert } from '@/components/ui';

const src = (s: any) => (Array.isArray(s) ? s.join('') : String(s ?? ''));

/**
 * Read-only notebook renderer (used for viewers, public projects, version history and forum links).
 * In `editable` mode cell sources can be edited without a kernel: editing and execution rights are separate.
 */
export function NotebookView({
  content,
  editable,
  onChange,
}: {
  content: string;
  editable?: boolean;
  onChange?: (json: string) => void;
}) {
  const { t } = useApp();
  const nb = useMemo(() => {
    try {
      return JSON.parse(content);
    } catch {
      return null;
    }
  }, [content]);

  if (!nb) return <Alert kind="err">{t('This notebook could not be parsed.')}</Alert>;

  const cells: any[] = nb.cells || [];

  const update = (i: number, source: string) => {
    const next = {
      ...nb,
      cells: cells.map((cell, j) => (j === i ? { ...cell, source: source.split(/(?<=\n)/) } : cell)),
    };

    onChange?.(JSON.stringify(next, null, 1));
  };

  return (
    <div className="nb">
      {cells.map((cell, i) => (
        <div key={i} className={`nb-cell ${editable ? 'editing' : ''}`}>
          <div className="nb-prompt">{cell.cell_type === 'code' ? `[${cell.execution_count ?? ' '}]:` : ''}</div>
          <div style={{ minWidth: 0 }}>
            {editable ? (
              <textarea
                value={src(cell.source)}
                rows={Math.min(30, src(cell.source).split('\n').length + 1)}
                onChange={(e) => update(i, e.target.value)}
              />
            ) : cell.cell_type === 'markdown' ? (
              <div className="nb-md">
                <Markdown mentions={false}>{src(cell.source)}</Markdown>
              </div>
            ) : cell.cell_type === 'code' ? (
              <div className="nb-src">
                <Markdown mentions={false}>{'```python\n' + src(cell.source) + '\n```'}</Markdown>
              </div>
            ) : (
              <pre>{src(cell.source)}</pre>
            )}
            {cell.cell_type === 'code' && <Outputs outputs={cell.outputs || []} />}
          </div>
        </div>
      ))}
      {!cells.length && <div className="muted">{t('Empty notebook')}</div>}
    </div>
  );
}
