import { INestApplication, Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import httpProxy from 'http-proxy';
import type { IncomingMessage } from 'http';
import type { Duplex } from 'stream';
import { AuthService } from '../common/auth';
import { WorkspacesService } from './workspaces.service';

/**
 * Authenticated reverse proxy: /jupyter/<workspaceId>/... → the Jupyter kernel server of that
 * workspace (local process or Slurm compute node). Handles HTTP (REST) and WebSocket (kernel channels).
 * The Jupyter token never reaches the browser; access is checked against platform permissions.
 */
export function mountJupyterProxy(app: INestApplication) {
  const log = new Logger('JupyterProxy');
  const auth = app.get(AuthService);
  const workspaces = app.get(WorkspacesService);
  const proxy = httpProxy.createProxyServer({ ws: true, xfwd: true, changeOrigin: false, proxyTimeout: 0 });

  proxy.on('error', (err: Error, _req: any, res: any) => {
    log.warn('proxy error: ' + err.message);

    if (res && typeof res.writeHead === 'function' && !res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end('Workspace is not reachable. It may be starting or stopped.');
    } else if (res && typeof res.destroy === 'function') {
      res.destroy();
    }
  });

  /**
   * The proxy authenticates to Jupyter with its token, which disables Jupyter's own XSRF checks.
   * Reject cross-site WebSocket handshakes and state-changing requests (defence in depth on top of SameSite).
   */
  const crossSite = (req: IncomingMessage, always: boolean) => {
    if (!always && ['GET', 'HEAD', 'OPTIONS'].includes(req.method || 'GET')) return false;

    const origin = req.headers['origin'];

    if (!origin) return false;

    const host = String(req.headers['x-forwarded-host'] || req.headers['host'] || '')
      .split(',')[0]
      .trim();

    try {
      return new URL(String(origin)).host !== host;
    } catch {
      return true;
    }
  };

  const parse = (url = '') => url.match(/^\/jupyter\/([0-9a-f-]{36})(\/|$)/i)?.[1];

  async function resolve(req: IncomingMessage) {
    const wsId = parse(req.url);

    if (!wsId) return { code: 404 as const };

    const user = await auth.resolve(req.headers as any);

    if (!user) return { code: 401 as const };

    if (!(await workspaces.canUse(user.id, wsId))) return { code: 403 as const };

    const target = await workspaces.proxyTarget(wsId);

    if (!target) return { code: 503 as const };

    return { code: 200 as const, ...target };
  }

  const http = app.getHttpAdapter().getInstance();

  http.use('/jupyter', async (req: Request, res: Response, next: NextFunction) => {
    req.url = req.originalUrl; // keep the /jupyter/<id>/ prefix: Jupyter runs with that base_url

    try {
      if (crossSite(req, false)) {
        res.status(403).type('text/plain').send('Cross-site request refused');

        return;
      }

      const r = await resolve(req);

      if (r.code !== 200) {
        res.status(r.code).type('text/plain').send(
          {
            401: 'Login required',
            403: 'You do not have access to this workspace',
            404: 'Not found',
            503: 'Workspace is not running',
          }[r.code],
        );

        return;
      }

      req.headers['authorization'] = `token ${r.token}`;
      delete req.headers['cookie']; // platform session cookie is not forwarded to user code
      proxy.web(req, res, { target: r.target });
    } catch (error) {
      next(error);
    }
  });

  const server = app.getHttpServer();

  server.on('upgrade', async (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (!req.url?.startsWith('/jupyter/')) return; // socket.io and terminal handle their own upgrades

    try {
      if (crossSite(req, true)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();

        return;
      }

      const r = await resolve(req);

      if (r.code !== 200) {
        socket.write(`HTTP/1.1 ${r.code} Denied\r\n\r\n`);
        socket.destroy();

        return;
      }

      req.headers['authorization'] = `token ${r.token}`;
      delete req.headers['cookie'];
      proxy.ws(req, socket, head, { target: r.target });
    } catch {
      socket.destroy();
    }
  });
}
