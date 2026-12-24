// Single-origin gateway (development, or small installs without nginx).
//   /api, /socket.io, /jupyter  -> backend (default http://127.0.0.1:4000)
//   everything else             -> Next.js  (default http://127.0.0.1:3001)
// Usage: node scripts/gateway.mjs [port]
import { createRequire } from 'module';
import http from 'http';
const require = createRequire(new URL('../backend/package.json', import.meta.url));
const httpProxy = require('http-proxy');

const PORT = Number(process.argv[2] || process.env.GATEWAY_PORT || 3000);
const API = process.env.PYLAB_API_URL || 'http://127.0.0.1:4000';
const WEB = process.env.PYLAB_WEB_URL || 'http://127.0.0.1:3001';
const proxy = httpProxy.createProxyServer({ xfwd: true, ws: true });
proxy.on('error', (err, _req, res) => {
  if (res && res.writeHead && !res.headersSent) { res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('Upstream unavailable: ' + err.message); }
  else res?.destroy?.();
});
const target = (url = '') => (/^\/(api|socket\.io|jupyter)(\/|$|\?)/.test(url) ? API : WEB);

const server = http.createServer((req, res) => proxy.web(req, res, { target: target(req.url) }));
server.on('upgrade', (req, socket, head) => proxy.ws(req, socket, head, { target: target(req.url) }));
server.listen(PORT, () => console.log(`PyLab gateway on http://localhost:${PORT}  (api ${API}, web ${WEB})`));
