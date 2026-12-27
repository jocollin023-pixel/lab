'use client';

import { io, Socket } from 'socket.io-client';

let socket: Socket | null = null;

/** Socket.io connects to the same origin; nginx / the dev gateway forwards /socket.io to the API */
function origin() {
  return process.env.NEXT_PUBLIC_WS_URL || (typeof window !== 'undefined' ? window.location.origin : '');
}

export function getSocket(): Socket {
  if (!socket) {
    socket = io(origin(), { withCredentials: true, transports: ['websocket', 'polling'] });
  }

  return socket;
}

export function terminalSocket(projectId: string, cols: number, rows: number): Socket {
  return io(origin() + '/terminal', {
    withCredentials: true,
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
    query: { projectId, cols: String(cols), rows: String(rows) },
  });
}

/** Subscribe to a server topic (run:<id>, job:<id>, ws:<id>, project:<id>) */
export function subscribe(topic: string, handlers: Record<string, (d: any) => void>) {
  const s = getSocket();
  const join = () => s.emit('subscribe', topic);

  join();
  s.on('connect', join);

  for (const [ev, fn] of Object.entries(handlers)) s.on(ev, fn);

  return () => {
    s.emit('unsubscribe', topic);
    s.off('connect', join);

    for (const [ev, fn] of Object.entries(handlers)) s.off(ev, fn);
  };
}
