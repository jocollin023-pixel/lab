'use client';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { keymap } from '@codemirror/view';
import { oneDark } from '@codemirror/theme-one-dark';
import CodeMirror from '@uiw/react-codemirror';
import { useMemo } from 'react';
import { useApp } from '@/lib/app-context';
import { langOf } from '@/lib/format';

export function CodeEditor({ path, value, onChange, readOnly, onSave, onRun }: {
  path: string; value: string; onChange?: (v: string) => void; readOnly?: boolean; onSave?: () => void; onRun?: () => void;
}) {
  const { theme } = useApp();
  const extensions = useMemo(() => {
    const lang = langOf(path);
    const ext: any[] = [];
    if (lang === 'python') ext.push(python());
    else if (lang === 'markdown') ext.push(markdown());
    else if (lang === 'json') ext.push(json());
    else if (lang === 'javascript') ext.push(javascript({ typescript: /\.tsx?$/.test(path), jsx: /x$/.test(path) }));
    ext.push(keymap.of([
      { key: 'Mod-s', preventDefault: true, run: () => { onSave?.(); return true; } },
      { key: 'Shift-Enter', run: () => { if (!onRun) return false; onRun(); return true; } },
      { key: 'F5', preventDefault: true, run: () => { onRun?.(); return true; } },
    ]));
    return ext;
  }, [path, onSave, onRun]);

  return (
    <CodeMirror
      value={value}
      height="100%"
      theme={theme === 'dark' ? oneDark : 'light'}
      extensions={extensions}
      readOnly={readOnly}
      editable={!readOnly}
      onChange={(v) => onChange?.(v)}
      basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: true, autocompletion: true, bracketMatching: true, closeBrackets: true, indentOnInput: true, tabSize: 4 }}
      style={{ height: '100%' }}
    />
  );
}
