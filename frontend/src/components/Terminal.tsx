'use client';

import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef, useState } from 'react';
import { useApp } from '@/lib/app-context';
import { terminalSocket } from '@/lib/socket';
import { Alert } from '@/components/ui';

/** Browser terminal (xterm.js) connected to a shell in the project directory */
export function TerminalView({ projectId }: { projectId: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const { t } = useApp();
  const [session, setSession] = useState(0);
  const [ended, setEnded] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [unisolated, setUnisolated] = useState(false);

  useEffect(() => {
    let disposed = false;

    let cleanup = () => {};

    setEnded(false);

    (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]);

      if (disposed || !ref.current) return;

      const term = new Terminal({
        cursorBlink: true,
        fontSize: 13,
        fontFamily: 'ui-monospace, "Cascadia Code", Menlo, Consolas, "DejaVu Sans Mono", monospace',
        theme: { background: '#0b0d10', foreground: '#e6e8ee', cursor: '#6c8cff', selectionBackground: '#2a3a6a' },
        scrollback: 5000,
        convertEol: false,
      });
      const fit = new FitAddon();

      term.loadAddon(fit);
      term.open(ref.current);
      fit.fit();

      const sock = terminalSocket(projectId, term.cols, term.rows);
      let localEcho = false;

      sock.on('ready', (info: any) => {
        localEcho = !!info.localEcho;
        setUnisolated(info.sandboxed === false);
      });
      sock.on('blocked', () => {
        setBlocked(true);
      });
      sock.on('output', (d: string) => term.write(d));
      sock.on('exit', () => {
        term.write(`\r\n\x1b[90m[${t('session ended')}]\x1b[0m\r\n`);
        setEnded(true);
      });
      sock.on('disconnect', () => setEnded(true));
      sock.on('connect_error', (e: any) => {
        term.write(`\r\n\x1b[31m${e.message}\x1b[0m\r\n`);
        setEnded(true);
      });
      term.onData((d) => {
        if (localEcho) term.write(d === '\r' ? '\r\n' : d === '\x7f' ? '\b \b' : d);

        sock.emit('input', d);
      });

      const onResize = () => {
        try {
          fit.fit();
          sock.emit('resize', { cols: term.cols, rows: term.rows });
        } catch {}
      };

      const ro = new ResizeObserver(onResize);

      ro.observe(ref.current);
      term.focus();

      cleanup = () => {
        ro.disconnect();
        sock.disconnect();
        term.dispose();
      };
    })();

    return () => {
      disposed = true;
      cleanup();
    };
  }, [projectId, session, t]);

  if (blocked) {
    return (
      <Alert kind="warn">
        {t(
          'The terminal is turned off: this server cannot isolate user code, so a terminal would give access to every file on the server. An administrator can allow it in Administration → Settings.',
        )}
      </Alert>
    );
  }

  return (
    <div>
      {unisolated && (
        <Alert kind="warn" className="small mb-s">
          {t('This terminal is not isolated: it can access files outside the project.')}
        </Alert>
      )}
      {ended && (
        <Alert kind="info" className="row between">
          <span>{t('The terminal session has ended.')}</span>
          <button className="btn sm" onClick={() => setSession((s) => s + 1)}>
            {t('Reconnect')}
          </button>
        </Alert>
      )}
      <div className="terminal-wrap">
        <div ref={ref} style={{ height: '100%' }} />
      </div>
    </div>
  );
}
