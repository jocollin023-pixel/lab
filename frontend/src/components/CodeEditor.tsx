'use client';

import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { Prec } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { oneDark } from '@codemirror/theme-one-dark';
import CodeMirror from '@uiw/react-codemirror';
import { useMemo, useRef, useState } from 'react';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import type { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { useApp } from '@/lib/app-context';
import { sharedTextExtensions } from '@/lib/cm-collab';
import { langOf } from '@/lib/format';
import { pythonCompletion } from '@/lib/py-complete';

export interface CollabBinding {
  ytext: Y.Text;
  awareness: Awareness;
}

export function CodeEditor({
  path,
  value,
  onChange,
  readOnly,
  onSave,
  onRun,
  collab,
  projectId,
}: {
  path: string;
  /** Python files: suggestions from the project's environment (numpy.arr → array) */
  projectId?: string;
  value?: string;
  onChange?: (v: string) => void;
  readOnly?: boolean;
  onSave?: () => void;
  onRun?: () => void;
  /** live editing: the text lives in a shared Y.Text; `value`/`onChange` are not used */
  collab?: CollabBinding;
}) {
  const { theme } = useApp();
  // latest callbacks without rebuilding the editor configuration on every render
  const saveRef = useRef(onSave);
  const hasRun = !!onRun;
  const runRef = useRef(onRun);

  saveRef.current = onSave;
  runRef.current = onRun;

  const ytext = collab?.ytext;
  const awareness = collab?.awareness;
  // the shared text is the source of truth: start the editor from its content once
  const [initial] = useState(() => ytext?.toString() ?? value ?? '');

  // server completion replaces CodeMirror's word list for Python files you can edit
  const smart = !!projectId && !readOnly && langOf(path) === 'python';

  const extensions = useMemo(() => {
    const lang = langOf(path);
    const ext: any[] = [];

    if (lang === 'python') ext.push(python());

    if (smart) ext.push(pythonCompletion({ projectId: projectId!, path }));
    else if (lang === 'markdown') ext.push(markdown());
    else if (lang === 'json') ext.push(json());
    else if (lang === 'javascript') ext.push(javascript({ typescript: /\.tsx?$/.test(path), jsx: /x$/.test(path) }));

    ext.push(
      Prec.high(
        keymap.of([
          {
            key: 'Mod-s',
            preventDefault: true,
            run: () => {
              saveRef.current?.();

              return true;
            },
          },
          {
            key: 'Shift-Enter',
            run: () => {
              if (!runRef.current) return false;

              runRef.current();

              return true;
            },
          },
          {
            key: 'F5',
            preventDefault: true,
            run: () => {
              runRef.current?.();

              return true;
            },
          },
        ]),
      ),
    );

    if (ytext && awareness) {
      // undo/redo only your own changes, never a collaborator's
      const undoManager = new Y.UndoManager(ytext);

      ext.push(sharedTextExtensions, yCollab(ytext, awareness, { undoManager }), keymap.of(yUndoManagerKeymap));
    }

    return ext;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ytext, awareness, hasRun, smart, projectId]);

  return (
    <CodeMirror
      value={ytext ? initial : value}
      height="100%"
      theme={theme === 'dark' ? oneDark : 'light'}
      extensions={extensions}
      readOnly={readOnly}
      editable={!readOnly}
      onChange={ytext ? undefined : (v) => onChange?.(v)}
      basicSetup={{
        lineNumbers: true,
        foldGutter: true,
        highlightActiveLine: true,
        autocompletion: !smart,
        bracketMatching: true,
        closeBrackets: true,
        indentOnInput: true,
        tabSize: 4,
        // the shared document has its own undo history
        history: !ytext,
        historyKeymap: !ytext,
        // shared text: its own special-character set (see sharedTextExtensions)
        highlightSpecialChars: !ytext,
      }}
      style={{ height: '100%' }}
    />
  );
}
