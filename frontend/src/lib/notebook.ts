/** nbformat 4 model used by the notebook editor */

export type CellType = 'code' | 'markdown' | 'raw';

export interface Cell {
  id: string;
  cell_type: CellType;
  source: string;
  outputs: any[];
  execution_count: number | null;
  metadata: any;
  attachments?: any;
}

export interface Notebook {
  cells: Cell[];
  metadata: any;
  nbformat: number;
  nbformat_minor: number;
}

const text = (s: any) => (Array.isArray(s) ? s.join('') : String(s ?? ''));

export const newCellId = () => Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);

export function newCell(type: CellType = 'code', source = ''): Cell {
  return { id: newCellId(), cell_type: type, source, outputs: [], execution_count: null, metadata: {} };
}

export const DEFAULT_KERNELSPEC = { name: 'python3', display_name: 'Python 3', language: 'python' };

export function emptyNotebook(): string {
  return serializeNotebook({
    cells: [newCell('code')],
    metadata: { kernelspec: DEFAULT_KERNELSPEC, language_info: { name: 'python' } },
    nbformat: 4,
    nbformat_minor: 5,
  });
}

export function parseNotebook(json: string): Notebook {
  const raw = JSON.parse(json || '{}');
  const seen = new Set<string>();
  const cells: Cell[] = (raw.cells || []).map((c: any) => {
    let id = typeof c.id === 'string' && c.id && !seen.has(c.id) ? c.id : newCellId();

    while (seen.has(id)) id = newCellId();

    seen.add(id);

    const type: CellType = c.cell_type === 'markdown' || c.cell_type === 'raw' ? c.cell_type : 'code';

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
    metadata: raw.metadata || { kernelspec: DEFAULT_KERNELSPEC },
    nbformat: 4,
    nbformat_minor: Math.max(5, Number(raw.nbformat_minor) || 0),
  };
}

/** nbformat stores multi-line strings as lists of lines that keep their "\n" */
const lines = (s: string) => (s ? s.split(/(?<=\n)/) : []);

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

export function serializeNotebook(nb: Notebook): string {
  const cells = nb.cells.map((cell) => {
    const base: any = {
      cell_type: cell.cell_type,
      id: cell.id,
      metadata: cell.metadata || {},
      source: lines(cell.source),
    };

    if (cell.cell_type === 'code') {
      base.execution_count = cell.execution_count ?? null;
      base.outputs = (cell.outputs || []).map(cleanOutput);
    }

    if (cell.attachments) base.attachments = cell.attachments;

    return base;
  });

  return (
    JSON.stringify(
      { cells, metadata: nb.metadata || {}, nbformat: 4, nbformat_minor: nb.nbformat_minor || 5 },
      null,
      1,
    ) + '\n'
  );
}

/** Apply one iopub message to a cell's output list (returns a new list) */
export function applyOutput(
  outputs: any[],
  msg: { header: { msg_type: string }; content: any },
  state: { clearPending: boolean },
): any[] {
  const type = msg.header.msg_type;
  const c = msg.content;
  let next = outputs;

  if (type === 'clear_output') {
    if (c.wait) {
      state.clearPending = true;

      return outputs;
    }

    return [];
  }

  if (!['stream', 'display_data', 'execute_result', 'error', 'update_display_data'].includes(type)) return outputs;

  if (state.clearPending) {
    next = [];
    state.clearPending = false;
  }

  if (type === 'stream') {
    const last = next[next.length - 1];

    if (last && last.output_type === 'stream' && last.name === c.name) {
      return [...next.slice(0, -1), { ...last, text: applyCarriageReturns(text(last.text) + c.text) }];
    }

    return [...next, { output_type: 'stream', name: c.name, text: applyCarriageReturns(c.text) }];
  }

  if (type === 'update_display_data') {
    const id = c.transient?.display_id;

    if (!id) return next;

    return next.map((o) => (o.transient?.display_id === id ? { ...o, data: c.data, metadata: c.metadata || {} } : o));
  }

  if (type === 'error')
    return [...next, { output_type: 'error', ename: c.ename, evalue: c.evalue, traceback: c.traceback || [] }];

  const out: any = { output_type: type, data: c.data || {}, metadata: c.metadata || {} };

  if (type === 'execute_result') out.execution_count = c.execution_count;

  if (c.transient?.display_id) out.transient = { display_id: c.transient.display_id };

  return [...next, out];
}

/** Progress bars (tqdm) rewrite the current line with "\r" */
function applyCarriageReturns(s: string) {
  if (!s.includes('\r')) return s;

  const out = s
    .split('\n')
    .map((line) => {
      const parts = line.split('\r');
      let cur = '';

      for (const p of parts) cur = p + cur.slice(p.length);

      return cur;
    })
    .join('\n');

  // A trailing "\r" means the next chunk overwrites the current line: keep it for the next merge
  return s.endsWith('\r') ? out + '\r' : out;
}
