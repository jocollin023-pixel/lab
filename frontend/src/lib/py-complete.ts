'use client';

import { autocompletion, Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { localCompletionSource } from '@codemirror/lang-python';
import { EditorState, Extension, Prec, StateEffect, StateField } from '@codemirror/state';
import { EditorView, keymap, showTooltip, Tooltip, ViewPlugin, ViewUpdate } from '@codemirror/view';
import { api } from './api';

/** jedi's kinds → CodeMirror's icons */
const KIND: Record<string, string> = {
  module: 'namespace',
  class: 'class',
  function: 'function',
  instance: 'variable',
  statement: 'variable',
  param: 'variable',
  property: 'property',
  keyword: 'keyword',
  path: 'text',
};

/** Notebook magics and shell lines (%time, !pip …) are not Python: blank them out for the analysis */
const plain = (code: string) =>
  code
    .split('\n')
    .map((l) => (/^\s*[%!]/.test(l) ? '' : l))
    .join('\n');

/**
 * Python completion from the server (POST /projects/:id/complete, jedi resolved against the project's
 * environment): typing `numpy.arr` offers array, array_equal… It replaces CodeMirror's own word list; when the
 * server cannot answer, that list is used instead.
 *
 * `before` gives code that runs before this text (a notebook's earlier code cells), so their imports and
 * variables are known.
 */
type Opts = { projectId: string; path: string; before?: () => string };

/** What is sent to the server for the cursor at `pos`: the text (after any earlier notebook cells) and the position */
function codeAt(state: EditorState, pos: number, opts: Opts) {
  const pre = opts.before ? plain(opts.before()) : '';
  const preLines = pre ? pre.split('\n').length : 0;
  const line = state.doc.lineAt(pos);
  const text = state.doc.toString();

  return {
    source: pre ? pre + '\n' + plain(text) : text,
    line: preLines + line.number,
    column: pos - line.from,
    path: opts.path,
  };
}

export function pythonCompletion(opts: Opts): Extension {
  const source = async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const word = ctx.matchBefore(/\w*$/)!;
    const afterDot = ctx.state.sliceDoc(word.from - 1, word.from) === '.';

    if (!ctx.explicit && word.from === word.to && !afterDot) return null;

    // never in comments; in strings only when asked for (Ctrl+Space)
    const node = syntaxTree(ctx.state).resolveInner(ctx.pos, -1).name;

    if (node === 'Comment' || (!ctx.explicit && /String/.test(node))) return null;

    // a number like "1." is not an attribute access
    if (afterDot && !word.text && /(^|[^\w])\d+\.$/.test(ctx.state.sliceDoc(Math.max(0, word.from - 20), word.from)))
      return null;

    let items: { name: string; type: string }[];

    try {
      const r = await api.post(`/projects/${opts.projectId}/complete`, codeAt(ctx.state, ctx.pos, opts));

      items = r.items || [];
    } catch {
      return ctx.aborted ? null : localCompletionSource(ctx);
    }

    if (ctx.aborted || !items.length) return null;

    const options: Completion[] = items.map((item) => ({
      // a kind jedi could not work out ("") gets no icon rather than a wrong one
      label: item.name,
      type: KIND[item.type],
      detail: item.type || undefined,
      // public names first, then _private, then __dunder__
      boost: item.name.startsWith('__') ? -99 : item.name.startsWith('_') ? -50 : 0,
    }));

    return { from: word.from, options, validFor: /^\w*$/ };
  };

  return [autocompletion({ override: [source], icons: true }), signatureHint(opts)];
}

/* ------------------------------------------------------------------ signature hint */

interface Signature {
  name: string;
  params: string[];
  index: number | null;
  doc: string;
  more: number;
}

const setHint = StateEffect.define<Tooltip | null>();
const hintField = StateField.define<Tooltip | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setHint)) return e.value;

    // keep it in place while typing; the plugin then asks again
    if (value && tr.docChanged) return { ...value, pos: tr.changes.mapPos(value.pos) };

    return value;
  },
  provide: (f) => showTooltip.from(f),
});

/**
 * The "(" of the call the cursor is in, or -1. A backwards scan that skips over closed brackets; a "(" right after a
 * name, ")" or "]" is a call (not a tuple or a group).
 */
function openParen(state: EditorState, pos: number): number {
  const start = Math.max(0, pos - 3000);
  const text = state.sliceDoc(start, pos);
  let depth = 0;

  for (let i = text.length - 1; i >= 0; i--) {
    const ch = text[i];

    if (ch === ')' || ch === ']' || ch === '}') depth++;
    else if (ch === '[' || ch === '{') {
      if (depth === 0) return -1;

      depth--;
    } else if (ch === '(') {
      if (depth > 0) {
        depth--;
        continue;
      }

      return /[\w)\]]\s*$/.test(text.slice(Math.max(0, i - 80), i)) ? start + i : -1;
    }
  }

  return -1;
}

function hintDom(sig: Signature): HTMLElement {
  const dom = document.createElement('div');

  dom.className = 'cm-sig';

  const head = dom.appendChild(document.createElement('div'));

  head.className = 'cm-sig-head';
  head.append(sig.name + '(');
  sig.params.forEach((param, i) => {
    if (i) head.append(', ');

    const el = head.appendChild(document.createElement('span'));

    el.textContent = param;

    if (i === sig.index) el.className = 'cm-sig-active';
  });
  head.append(')');

  if (sig.more > 0) {
    const more = head.appendChild(document.createElement('span'));

    more.className = 'cm-sig-more';
    more.textContent = `+${sig.more}`;
    more.title = `${sig.more} more overloads`;
  }

  if (sig.doc) {
    const doc = dom.appendChild(document.createElement('div'));

    doc.className = 'cm-sig-doc';
    doc.textContent = sig.doc;
  }

  return dom;
}

/** Shows the parameters of the call the cursor is in (POST /projects/:id/signature), the one being typed in bold */
function signatureHint(opts: Opts): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      timer = 0;
      seq = 0;
      constructor(readonly view: EditorView) {}
      update(u: ViewUpdate) {
        if (u.focusChanged && !u.view.hasFocus) return this.clear();

        if (u.docChanged || u.selectionSet) this.schedule();
      }
      schedule() {
        clearTimeout(this.timer);
        this.timer = window.setTimeout(() => this.refresh(), 150);
      }
      clear() {
        clearTimeout(this.timer);
        this.seq++;

        if (this.view.state.field(hintField)) queueMicrotask(() => this.view.dispatch({ effects: setHint.of(null) }));
      }
      async refresh() {
        const { state } = this.view;
        const sel = state.selection.main;
        const node = syntaxTree(state).resolveInner(sel.head, -1).name;
        const paren =
          sel.empty && this.view.hasFocus && node !== 'Comment' && !/String/.test(node)
            ? openParen(state, sel.head)
            : -1;

        if (paren < 0) return this.clear();

        const id = ++this.seq;
        let sig: Signature | null = null;

        try {
          sig = (await api.post(`/projects/${opts.projectId}/signature`, codeAt(state, sel.head, opts))).signature;
        } catch {
          /* no hint */
        }

        if (id !== this.seq) return; // the cursor moved on meanwhile

        this.view.dispatch({
          effects: setHint.of(
            sig ? { pos: paren, above: true, strictSide: false, create: () => ({ dom: hintDom(sig!) }) } : null,
          ),
        });
      }
      destroy() {
        clearTimeout(this.timer);
        this.seq++;
      }
    },
  );

  return [
    hintField,
    plugin,
    Prec.highest(
      keymap.of([
        {
          key: 'Escape',
          run: (v) => {
            if (!v.state.field(hintField)) return false;

            v.dispatch({ effects: setHint.of(null) });

            return true;
          },
        },
      ]),
    ),
  ];
}
