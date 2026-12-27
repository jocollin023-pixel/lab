'use client';

import { ChevronDown, ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useApp } from '@/lib/app-context';

interface Line {
  type: 'add' | 'del' | 'ctx' | 'hunk';
  text: string;
  old?: number;
  new?: number;
}
interface FileDiff {
  path: string;
  lines: Line[];
  add: number;
  del: number;
  binary: boolean;
}

export function parseDiff(diff: string): FileDiff[] {
  const files: FileDiff[] = [];
  let cur: FileDiff | null = null;
  let o = 0;
  let n = 0;

  for (const raw of diff.split('\n')) {
    if (raw.startsWith('diff --git')) {
      const m = raw.match(/ b\/(.*)$/);

      cur = { path: m ? m[1] : raw, lines: [], add: 0, del: 0, binary: false };
      files.push(cur);
      continue;
    }

    if (!cur) continue;

    if (raw.startsWith('+++ ')) {
      const p = raw.slice(4).replace(/^b\//, '');

      if (p !== '/dev/null') cur.path = p;

      continue;
    }

    if (
      raw.startsWith('--- ') ||
      raw.startsWith('index ') ||
      raw.startsWith('new file') ||
      raw.startsWith('deleted file') ||
      raw.startsWith('similarity') ||
      raw.startsWith('rename ') ||
      raw.startsWith('old mode') ||
      raw.startsWith('new mode')
    )
      continue;

    if (raw.startsWith('Binary files')) {
      cur.binary = true;
      continue;
    }

    if (raw.startsWith('@@')) {
      const m = raw.match(/@@ -(\d+)(?:,\d+)? \+(\d+)/);

      o = m ? Number(m[1]) : 0;
      n = m ? Number(m[2]) : 0;
      cur.lines.push({ type: 'hunk', text: raw });
    } else if (raw.startsWith('+')) {
      cur.lines.push({ type: 'add', text: raw.slice(1), new: n++ });
      cur.add++;
    } else if (raw.startsWith('-')) {
      cur.lines.push({ type: 'del', text: raw.slice(1), old: o++ });
      cur.del++;
    } else if (raw.startsWith(' ')) {
      cur.lines.push({ type: 'ctx', text: raw.slice(1), old: o++, new: n++ });
    }
  }

  return files;
}

export function DiffView({ diff }: { diff: string }) {
  const { t } = useApp();
  const files = useMemo(() => parseDiff(diff || ''), [diff]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  if (!files.length) return <div className="muted small">{t('No changes')}</div>;

  return (
    <div className="diff">
      {files.map((file) => (
        <div key={file.path} className="diff-file">
          <div className="diff-file-head" onClick={() => setCollapsed((c) => ({ ...c, [file.path]: !c[file.path] }))}>
            {collapsed[file.path] ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
            {file.path}
            <span className="stats">
              <span className="ok-text">+{file.add}</span> <span className="err-text">−{file.del}</span>
            </span>
          </div>
          {!collapsed[file.path] && (
            <div className="diff-wrap">
              {file.binary ? (
                <div className="muted small" style={{ padding: 10 }}>
                  {t('Binary file')}
                </div>
              ) : (
                <table className="diff-table">
                  <tbody>
                    {file.lines.slice(0, 3000).map((l, i) =>
                      l.type === 'hunk' ? (
                        <tr key={i} className="hunk">
                          <td colSpan={3}>{l.text}</td>
                        </tr>
                      ) : (
                        <tr key={i} className={l.type}>
                          <td className="ln">{l.old ?? ''}</td>
                          <td className="ln">{l.new ?? ''}</td>
                          <td className="code">
                            {l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '}
                            {l.text}
                          </td>
                        </tr>
                      ),
                    )}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
