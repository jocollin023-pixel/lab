// Lab 2: a login token without a library (chapter 5).
// Run: node docs/developer/labs/lab2-jwt.mjs
import { createHmac, timingSafeEqual } from 'node:crypto';

const SECRET = 'only-the-server-knows-this';
const encode = (object) => Buffer.from(JSON.stringify(object)).toString('base64url');
const decode = (text) => JSON.parse(Buffer.from(text, 'base64url').toString());
const signature = (text) => createHmac('sha256', SECRET).update(text).digest();

function sign(payload, seconds) {
  const head = encode({ alg: 'HS256', typ: 'JWT' });
  const body = encode({ ...payload, exp: Math.floor(Date.now() / 1000) + seconds });

  return `${head}.${body}.${signature(`${head}.${body}`).toString('base64url')}`;
}

function verify(token) {
  const [head, body, given] = token.split('.');

  if (!head || !body || !given) throw new Error('not a token');

  // The server decides the algorithm. Trusting the token's own "alg" was a famous security hole.
  if (decode(head).alg !== 'HS256') throw new Error('wrong algorithm');

  const expected = signature(`${head}.${body}`);
  const actual = Buffer.from(given, 'base64url');

  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error('bad signature');

  const payload = decode(body);

  if (payload.exp <= Date.now() / 1000) throw new Error('expired');

  return payload;
}

// The guard: closed unless a route is marked public
const routes = {
  '/login': { public: true, handler: () => 'login page' },
  '/me': { handler: (user) => `hello ${user.name}` },
  '/admin': { role: 'admin', handler: () => 'all users' },
};

function request(path, token) {
  const route = routes[path];
  let user = null;

  try {
    if (token) user = verify(token);
  } catch (e) {
    if (!route.public) return `401 ${e.message}`;
  }

  if (!route.public && !user) return '401 login required';
  if (route.role && user.role !== route.role) return '403 admins only';

  return `200 ${route.handler(user)}`;
}

const token = sign({ sub: 7, name: 'Ana', role: 'user' }, 60);
const [head, body, mac] = token.split('.');

console.log('token:            ', token);
console.log('anyone can read:  ', decode(body), '\n');
console.log('/login, no token: ', request('/login'));
console.log('/me, no token:    ', request('/me'));
console.log('/me, Ana:         ', request('/me', token));
console.log('/admin, Ana:      ', request('/admin', token));

const forged = `${head}.${encode({ ...decode(body), role: 'admin' })}.${mac}`;
const unsigned = `${encode({ alg: 'none' })}.${encode({ ...decode(body), role: 'admin' })}.x`;

console.log('/admin, changed:  ', request('/admin', forged));
console.log('/admin, alg none: ', request('/admin', unsigned));
console.log('/me, expired:     ', request('/me', sign({ sub: 7, name: 'Ana' }, -1)));
