import * as Y from 'yjs';

/**
 * Shared document layout (identical on server and browser):
 *   meta   : Y.Map   { kind: 'text' | 'notebook', metadata, nbformat_minor }
 *   source : Y.Text  (text files)
 *   cells  : Y.Array<Y.Map> (notebooks) — each cell: { id, cell_type, source: Y.Text, outputs, execution_count, metadata, attachments? }
 */
export type DocKind = 'text' | 'notebook';

export const kindOf = (rel: string): DocKind => (rel.toLowerCase().endsWith('.ipynb') ? 'notebook' : 'text');

const text = (s: any) => (Array.isArray(s) ? s.join('') : String(s ?? ''));
const lines = (s: string) => (s ? s.split(/(?<=\n)/) : []);
const newId = () => Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);

interface PlainCell {
  id: string;
  cell_type: string;
  source: string;
  outputs: any[];
  execution_count: number | null;
  metadata: any;
  attachments?: any;
}

function parseNotebook(content: string): { cells: PlainCell[]; metadata: any; nbformat_minor: number } {
  const raw = content.trim() ? JSON.parse(content) : {};
  const seen = new Set<string>();
  const cells: PlainCell[] = (raw.cells || []).map((c: any) => {
    let id = typeof c.id === 'string' && c.id && !seen.has(c.id) ? c.id : newId();

    while (seen.has(id)) id = newId();

    seen.add(id);

    const type = c.cell_type === 'markdown' || c.cell_type === 'raw' ? c.cell_type : 'code';

    return {
      id,
      cell_type: type,
      source: text(c.source),
      outputs: type === 'code' ? c.outputs || [] : [],
      execution_count: type === 'code' ? (c.execution_count ?? null) : null,
      metadata: c.metadata || {},
      ...(c.attachments ? { attachments: c.attachments } : {}),
    };
  });

  return {
    cells,
    metadata: raw.metadata || { kernelspec: { name: 'python3', display_name: 'Python 3', language: 'python' } },
    nbformat_minor: Math.max(5, Number(raw.nbformat_minor) || 0),
  };
}

function cellToY(c: PlainCell): Y.Map<any> {
  const m = new Y.Map<any>();
  const src = new Y.Text();

  src.insert(0, c.source);
  m.set('id', c.id);
  m.set('cell_type', c.cell_type);
  m.set('source', src);
  m.set('outputs', c.outputs || []);
  m.set('execution_count', c.execution_count ?? null);
  m.set('metadata', c.metadata || {});

  if (c.attachments) m.set('attachments', c.attachments);

  return m;
}

/** Fill an empty doc from file content (throws on an unparsable notebook) */
export function loadContent(doc: Y.Doc, kind: DocKind, content: string) {
  const parsed = kind === 'notebook' ? parseNotebook(content) : null;

  doc.transact(() => {
    const meta = doc.getMap('meta');

    meta.set('kind', kind);

    if (kind === 'text') {
      doc.getText('source').insert(0, content);
    } else {
      meta.set('metadata', parsed!.metadata);
      meta.set('nbformat_minor', parsed!.nbformat_minor);
      doc.getArray('cells').insert(0, parsed!.cells.map(cellToY));
    }
  }, 'load');
}

function cleanOutput(o: any) {
  if (o.output_type === 'stream') return { output_type: 'stream', name: o.name, text: lines(text(o.text)) };

  if (o.output_type === 'error')
    return { output_type: 'error', ename: o.ename, evalue: o.evalue, traceback: o.traceback || [] };

  const data: any = {};

  for (const [k, v] of Object.entries(o.data || {})) {
    data[k] = typeof v === 'string' && (k.startsWith('text/') || k === 'image/svg+xml') ? lines(v) : v;
  }

  const out: any = { output_type: o.output_type, data, metadata: o.metadata || {} };

  if (o.output_type === 'execute_result') out.execution_count = o.execution_count ?? null;

  return out;
}

/** Serialize the shared doc to file content */
export function docContent(doc: Y.Doc, kind: DocKind): string {
  if (kind === 'text') return doc.getText('source').toString();

  const meta = doc.getMap('meta');
  const cells = doc
    .getArray<Y.Map<any>>('cells')
    .toArray()
    .map((m) => {
      const type = m.get('cell_type') || 'code';
      const base: any = {
        cell_type: type,
        id: m.get('id'),
        metadata: m.get('metadata') || {},
        source: lines(String(m.get('source')?.toString() ?? '')),
      };

      if (type === 'code') {
        base.execution_count = m.get('execution_count') ?? null;
        base.outputs = (m.get('outputs') || []).map(cleanOutput);
      }

      if (m.get('attachments')) base.attachments = m.get('attachments');

      return base;
    });

  return (
    JSON.stringify(
      { cells, metadata: meta.get('metadata') || {}, nbformat: 4, nbformat_minor: meta.get('nbformat_minor') || 5 },
      null,
      1,
    ) + '\n'
  );
}

/** Replace the text of a Y.Text with minimal edits (keeps collaborators' cursors where possible) */
function setText(yt: Y.Text, next: string) {
  const cur = yt.toString();

  if (cur === next) return;

  let start = 0;
  const max = Math.min(cur.length, next.length);

  while (start < max && cur.charCodeAt(start) === next.charCodeAt(start)) start++;

  let endCur = cur.length;
  let endNext = next.length;

  while (endCur > start && endNext > start && cur.charCodeAt(endCur - 1) === next.charCodeAt(endNext - 1)) {
    endCur--;
    endNext--;
  }

  if (endCur > start) yt.delete(start, endCur - start);

  if (endNext > start) yt.insert(start, next.slice(start, endNext));
}

const same = (a: any, b: any) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Bring the doc in line with content changed outside the editor (git checkout, pull, terminal, upload) */
export function applyExternal(doc: Y.Doc, kind: DocKind, content: string) {
  if (kind === 'text') {
    doc.transact(() => setText(doc.getText('source'), content), 'reload');

    return;
  }

  const nb = parseNotebook(content);
  const arr = doc.getArray<Y.Map<any>>('cells');
  const meta = doc.getMap('meta');

  doc.transact(() => {
    if (!same(meta.get('metadata'), nb.metadata)) meta.set('metadata', nb.metadata);

    const ids = arr.toArray().map((m) => m.get('id'));

    if (ids.length === nb.cells.length && ids.every((id, i) => id === nb.cells[i].id)) {
      nb.cells.forEach((cell, i) => {
        const m = arr.get(i);

        if (m.get('cell_type') !== cell.cell_type) m.set('cell_type', cell.cell_type);

        setText(m.get('source'), cell.source);

        if (!same(m.get('outputs'), cell.outputs)) m.set('outputs', cell.outputs);

        if ((m.get('execution_count') ?? null) !== cell.execution_count) m.set('execution_count', cell.execution_count);

        if (!same(m.get('metadata'), cell.metadata)) m.set('metadata', cell.metadata);
      });
    } else {
      arr.delete(0, arr.length);
      arr.insert(0, nb.cells.map(cellToY));
    }
  }, 'reload');
}
