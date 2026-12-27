'use client';
import { autocompletion, Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { localCompletionSource } from '@codemirror/lang-python';
import type { Extension } from '@codemirror/state';
import { api } from './api';

/** jedi's kinds → CodeMirror's icons */
const KIND: Record<string, string> = {
  module: 'namespace', class: 'class', function: 'function', instance: 'variable', statement: 'variable',
  param: 'variable', property: 'property', keyword: 'keyword', path: 'text',
};

/** Notebook magics and shell lines (%time, !pip …) are not Python: blank them out for the analysis */
const plain = (code: string) => code.split('\n').map((l) => (/^\s*[%!]/.test(l) ? '' : l)).join('\n');

/**
 * Python completion from the server (POST /projects/:id/complete, jedi resolved against the project's
 * environment): typing `numpy.arr` offers array, array_equal… It replaces CodeMirror's own word list; when the
 * server cannot answer, that list is used instead.
 *
 * `before` gives code that runs before this text (a notebook's earlier code cells), so their imports and
 * variables are known.
 */
export function pythonCompletion(opts: { projectId: string; path: string; before?: () => string }): Extension {
  const source = async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const word = ctx.matchBefore(/\w*$/)!;
    const afterDot = ctx.state.sliceDoc(word.from - 1, word.from) === '.';
    if (!ctx.explicit && word.from === word.to && !afterDot) return null;
    // never in comments; in strings only when asked for (Ctrl+Space)
    const node = syntaxTree(ctx.state).resolveInner(ctx.pos, -1).name;
    if (node === 'Comment' || (!ctx.explicit && /String/.test(node))) return null;
    // a number like "1." is not an attribute access
    if (afterDot && !word.text && /(^|[^\w])\d+\.$/.test(ctx.state.sliceDoc(Math.max(0, word.from - 20), word.from))) return null;

    const pre = opts.before ? plain(opts.before()) : '';
    const preLines = pre ? pre.split('\n').length : 0;
    const line = ctx.state.doc.lineAt(ctx.pos);
    const text = ctx.state.doc.toString();
    let items: { name: string; type: string }[];
    try {
      const r = await api.post(`/projects/${opts.projectId}/complete`, {
        source: pre ? pre + '\n' + plain(text) : text,
        line: preLines + line.number,
        column: ctx.pos - line.from,
        path: opts.path,
      });
      items = r.items || [];
    } catch {
      return ctx.aborted ? null : localCompletionSource(ctx);
    }
    if (ctx.aborted || !items.length) return null;
    const options: Completion[] = items.map((it) => ({
      // a kind jedi could not work out ("") gets no icon rather than a wrong one
      label: it.name, type: KIND[it.type], detail: it.type || undefined,
      // public names first, then _private, then __dunder__
      boost: it.name.startsWith('__') ? -99 : it.name.startsWith('_') ? -50 : 0,
    }));
    return { from: word.from, options, validFor: /^\w*$/ };
  };
  return autocompletion({ override: [source], icons: true });
}
