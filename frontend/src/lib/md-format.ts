/**
 * Markdown formatting commands for the editor toolbars (components/MarkdownToolbar.tsx). Each command reads the text
 * and the selection and returns one replacement plus the new selection, so the same commands work on a <textarea>
 * (Community, pull requests) and on a CodeMirror view (notebook text cells).
 */

export interface MdSelection {
  text: string;
  from: number;
  to: number;
}
export interface MdEdit {
  from: number;
  to: number;
  insert: string;
  selFrom: number;
  selTo: number;
}
export type MdCommand = (s: MdSelection) => MdEdit;

/** **bold**, *italic*, `code`, $math$: wraps the selection (or a placeholder), or unwraps it when already wrapped */
export const wrap =
  (left: string, right = left, placeholder = 'text'): MdCommand =>
  ({ text, from, to }) => {
    const sel = text.slice(from, to);

    // already wrapped (markers just outside or inside the selection): remove them
    if (text.slice(from - left.length, from) === left && text.slice(to, to + right.length) === right && sel) {
      return {
        from: from - left.length,
        to: to + right.length,
        insert: sel,
        selFrom: from - left.length,
        selTo: to - left.length,
      };
    }

    if (sel.length >= left.length + right.length && sel.startsWith(left) && sel.endsWith(right)) {
      const inner = sel.slice(left.length, sel.length - right.length);

      return { from, to, insert: inner, selFrom: from, selTo: from + inner.length };
    }

    const body = sel || placeholder;

    return {
      from,
      to,
      insert: left + body + right,
      selFrom: from + left.length,
      selTo: from + left.length + body.length,
    };
  };

/** The whole lines the selection touches */
function lines(text: string, from: number, to: number) {
  const start = text.lastIndexOf('\n', from - 1) + 1;
  let end = text.indexOf('\n', to > from && text[to - 1] === '\n' ? to - 1 : to);

  if (end < 0) end = text.length;

  return { start, end, rows: text.slice(start, end).split('\n') };
}

/** Rewrites each selected line; the selection then covers the rewritten lines (an empty one stays a cursor at its end) */
const perLine =
  (fn: (rows: string[]) => string[]): MdCommand =>
  ({ text, from, to }) => {
    const { start, end, rows } = lines(text, from, to);
    const insert = fn(rows).join('\n');
    const cursor = from === to;

    return {
      from: start,
      to: end,
      insert,
      selFrom: cursor ? start + insert.length : start,
      selTo: start + insert.length,
    };
  };

const QUOTE = /^>\s?/;
const BULLET = /^(\s*)[-*+]\s+/;
const NUMBER = /^(\s*)\d+[.)]\s+/;
const HEADING = /^(#{1,6})\s+/;

/** "> " in front of each line, or removed when every line has it */
export const quote: MdCommand = perLine((rows) =>
  rows.every((row) => QUOTE.test(row)) ? rows.map((row) => row.replace(QUOTE, '')) : rows.map((row) => '> ' + row),
);

/** "- " list, or back to plain lines; a numbered list becomes a bullet list */
export const bulletList: MdCommand = perLine((rows) =>
  rows.every((row) => BULLET.test(row) || !row.trim())
    ? rows.map((row) => row.replace(BULLET, '$1'))
    : rows.map((row) => (row.trim() ? row.replace(NUMBER, '$1').replace(/^(\s*)/, '$1- ') : row)),
);

/** "1. 2. 3." list, or back to plain lines; a bullet list becomes a numbered list */
export const numberedList: MdCommand = perLine((rows) => {
  if (rows.every((row) => NUMBER.test(row) || !row.trim())) return rows.map((row) => row.replace(NUMBER, '$1'));

  let n = 0;

  return rows.map((row) => (row.trim() ? row.replace(BULLET, '$1').replace(/^(\s*)/, `$1${++n}. `) : row));
});

/** Plain → # → ## → ### → plain, on the cursor's line(s) */
export const heading: MdCommand = perLine((rows) =>
  rows.map((row) => {
    const m = row.match(HEADING);
    const level = m ? m[1].length : 0;
    const rest = row.replace(HEADING, '');

    return level >= 3 ? rest : '#'.repeat(level + 1) + ' ' + rest;
  }),
);

/** [text](url) with "url" selected, ready to type over */
export const link: MdCommand = ({ text, from, to }) => {
  const label = text.slice(from, to) || 'text';
  const url = 'https://';
  const insert = `[${label}](${url})`;
  const at = from + label.length + 3;

  return { from, to, insert, selFrom: at, selTo: at + url.length };
};

/** ![alt](url) with "url" selected */
export const image: MdCommand = ({ text, from, to }) => {
  const alt = text.slice(from, to) || 'image';
  const url = 'https://';
  const insert = `![${alt}](${url})`;
  const at = from + alt.length + 4;

  return { from, to, insert, selFrom: at, selTo: at + url.length };
};

/** Text on its own line(s): adds the line breaks it needs before and after the cursor */
export const block =
  (body: string, selectInner?: [number, number]): MdCommand =>
  ({ text, from, to }) => {
    const before = from === 0 || text[from - 1] === '\n' ? '' : '\n';
    const after = to >= text.length || text[to] === '\n' ? '' : '\n';
    const insert = before + body + after;
    const base = from + before.length;
    const [a, b] = selectInner || [body.length, body.length];

    return { from, to, insert, selFrom: base + a, selTo: base + b };
  };

export const rule: MdCommand = block('---\n');

/** Math: $…$ around a selection on one line; a $$ … $$ block otherwise */
export const math: MdCommand = (s) => {
  const sel = s.text.slice(s.from, s.to);
  const body = sel || 'x^2';

  if (sel && !sel.includes('\n')) return wrap('$', '$', 'x')(s);

  return block(`$$\n${body}\n$$`, [3, 3 + body.length])(s);
};

/** Plain text at the cursor (an emoji) */
export const insertText =
  (value: string): MdCommand =>
  ({ from, to }) => ({ from, to, insert: value, selFrom: from + value.length, selTo: from + value.length });
