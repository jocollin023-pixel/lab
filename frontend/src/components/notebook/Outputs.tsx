'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/lib/app-context';
import { Markdown } from '../Markdown';

const text = (s: any) => (Array.isArray(s) ? s.join('') : String(s ?? ''));

/* ---------- ANSI colours (tracebacks, coloured logs) ---------- */
const ANSI_COLORS = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];

export function Ansi({ children }: { children: string }) {
  const parts = useMemo(() => {
    const out: { text: string; cls: string }[] = [];
    let fg = '';
    let bg = '';
    let bold = false;
    const re = /\x1b\[([0-9;]*)m/g;
    let last = 0;
    let m: RegExpExecArray | null;
    const src = children.replace(/\x1b\[[0-9;?]*[A-La-ln-z]/g, ''); // drop cursor movement etc.

    const push = (s: string) => {
      if (s)
        out.push({
          text: s,
          cls: [fg && `ansi-${fg}`, bg && `ansi-bg-${bg}`, bold && 'ansi-bold'].filter(Boolean).join(' '),
        });
    };

    while ((m = re.exec(src))) {
      push(src.slice(last, m.index));
      last = re.lastIndex;

      const codes = (m[1] || '0').split(';').map(Number);

      for (let i = 0; i < codes.length; i++) {
        const c = codes[i];

        if (c === 0) {
          fg = '';
          bg = '';
          bold = false;
        } else if (c === 1) bold = true;
        else if (c === 22) bold = false;
        else if (c >= 30 && c <= 37) fg = ANSI_COLORS[c - 30];
        else if (c >= 90 && c <= 97) fg = ANSI_COLORS[c - 90];
        else if (c === 39) fg = '';
        else if (c >= 40 && c <= 47) bg = ANSI_COLORS[c - 40];
        else if (c === 49) bg = '';
        else if (c === 38 || c === 48) i += codes[i + 1] === 5 ? 2 : 4; // 256/true colour: ignored
      }
    }

    push(src.slice(last));

    return out;
  }, [children]);

  return (
    <>
      {parts.map((part, i) =>
        part.cls ? (
          <span key={i} className={part.cls}>
            {part.text}
          </span>
        ) : (
          part.text
        ),
      )}
    </>
  );
}

/* ---------- HTML output in an isolated frame ---------- */
/**
 * Notebook HTML (pandas tables, styled output) is rendered in a sandboxed frame with an opaque origin:
 * scripts in it cannot reach the platform, its cookies or its API. The frame reports its height by postMessage.
 */
function HtmlOutput({ html }: { html: string }) {
  const { theme } = useApp();
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(40);
  const dark = theme === 'dark';
  const doc = useMemo(
    () => `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:2px 0;background:transparent;color:${dark ? '#d4d4d8' : '#1f2328'};font:13px -apple-system,"Segoe UI",Roboto,sans-serif}
    table{border-collapse:collapse;font-size:12px;font-variant-numeric:tabular-nums}
    th,td{border:none;border-bottom:1px solid ${dark ? '#3f3f46' : '#e4e4e7'};padding:4px 10px;text-align:right}
    thead th{border-bottom:1px solid ${dark ? '#71717a' : '#a1a1aa'}}
    tbody tr:hover{background:${dark ? '#27272a' : '#f4f4f5'}}
    a{color:${dark ? '#60a5fa' : '#2563eb'}} img,svg{max-width:100%}
  </style></head><body>${html}<script>
    const post=()=>parent.postMessage({labxFrameHeight:document.documentElement.scrollHeight},'*');
    new ResizeObserver(post).observe(document.documentElement);window.addEventListener('load',post);post();
  </script></body></html>`,
    [html, dark],
  );

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.source === ref.current?.contentWindow && typeof e.data?.labxFrameHeight === 'number') {
        setHeight(Math.min(Math.max(e.data.labxFrameHeight + 4, 20), 2000));
      }
    };

    window.addEventListener('message', onMsg);

    return () => window.removeEventListener('message', onMsg);
  }, []);

  return (
    <iframe ref={ref} className="nb-html" sandbox="allow-scripts" srcDoc={doc} style={{ height }} title="output" />
  );
}

export function Output({ o }: { o: any }) {
  if (o.output_type === 'stream') {
    return (
      <pre className={`nb-stream ${o.name === 'stderr' ? 'stderr' : ''}`}>
        <Ansi>{text(o.text)}</Ansi>
      </pre>
    );
  }

  if (o.output_type === 'error') {
    const tb = (o.traceback || []).join('\n');

    return (
      <pre className="nb-error">
        <Ansi>{tb || `${o.ename}: ${o.evalue}`}</Ansi>
      </pre>
    );
  }

  const d = o.data || {};

  if (d['image/png'])
    return (
      <img className="nb-img" alt="output" src={`data:image/png;base64,${text(d['image/png']).replace(/\n/g, '')}`} />
    );

  if (d['image/jpeg'])
    return (
      <img className="nb-img" alt="output" src={`data:image/jpeg;base64,${text(d['image/jpeg']).replace(/\n/g, '')}`} />
    );

  if (d['image/svg+xml'])
    return (
      <img
        className="nb-img"
        alt="output"
        src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(text(d['image/svg+xml']))}`}
      />
    );

  if (d['text/html']) return <HtmlOutput html={text(d['text/html'])} />;

  if (d['text/markdown'])
    return (
      <div className="nb-md-out">
        <Markdown mentions={false}>{text(d['text/markdown'])}</Markdown>
      </div>
    );

  if (d['text/latex']) return <pre className="nb-stream">{text(d['text/latex'])}</pre>;

  if (d['application/json']) return <pre className="nb-stream">{JSON.stringify(d['application/json'], null, 2)}</pre>;

  if (d['text/plain'])
    return (
      <pre className="nb-stream">
        <Ansi>{text(d['text/plain'])}</Ansi>
      </pre>
    );

  return null;
}

export function Outputs({ outputs }: { outputs: any[] }) {
  if (!outputs?.length) return null;

  return (
    <div className="nb-out">
      {outputs.map((output, i) => (
        <Output key={i} o={output} />
      ))}
    </div>
  );
}
