// End-to-end checks on the service's HTTP layer: the real server.mjs in a
// child process, driven over a raw socket so malformed request targets reach
// it exactly as typed. Nothing here needs GitHub, Discord or Turnstile.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../../services/submissions/server.mjs', import.meta.url));
const ORIGIN = 'https://example.test';

let child;
let port;
let exited = false;

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });
}

/** Send one raw HTTP/1.1 request and return `{ status, headers, body }`. */
function raw(method, target, { headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    const chunks = [];
    socket.setTimeout(5000, () => socket.destroy(new Error('timed out')));
    socket.on('error', reject);
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const [head, ...rest] = text.split('\r\n\r\n');
      const [statusLine, ...lines] = head.split('\r\n');
      resolve({
        status: Number(statusLine.split(' ')[1]),
        headers: Object.fromEntries(lines.map((line) => [line.slice(0, line.indexOf(':')).toLowerCase(), line.slice(line.indexOf(':') + 1).trim()])),
        body: rest.join('\r\n\r\n'),
      });
    });
    const all = { host: 'localhost', connection: 'close', ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}), ...headers };
    socket.write(`${method} ${target} HTTP/1.1\r\n${Object.entries(all).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n${body}`);
  });
}

before(async () => {
  port = await freePort();
  child = spawn(process.execPath, [SERVER], {
    env: {
      PATH: process.env.PATH,
      PORT: String(port),
      SITE_ORIGIN: ORIGIN,
      GITHUB_OAUTH_CLIENT_ID: 'client-id',
      GITHUB_OAUTH_CLIENT_SECRET: 'client-secret',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.on('exit', () => {
    exited = true;
  });
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.stdout.on('data', (chunk) => {
      if (String(chunk).includes('listening')) resolve();
    });
  });
});

after(() => child?.kill());

test('a request target that does not parse gets 400 and the service keeps running', async () => {
  for (const target of ['//[/../api/submit/guide', '/api/./submit/guide', '/api/../api/submit/guide', '/api//submit/guide', '/api/%2e%2e/api/submit/guide']) {
    const res = await raw('POST', target, { body: '{}' });
    assert.equal(res.status, 400, target);
  }
  assert.equal(exited, false, 'the process must survive malformed targets');
  assert.equal((await raw('GET', '/healthz')).status, 200);
});

test('routing: unknown paths, kinds and methods', async () => {
  assert.equal((await raw('GET', '/nope')).status, 404);
  assert.equal((await raw('POST', '/api/submit/castle', { body: '{}' })).status, 404);
  const get = await raw('GET', '/api/submit/guide');
  assert.equal(get.status, 405);
  assert.equal(get.headers.allow, 'POST');
});

test('cross-origin submissions are refused; without a token the service answers 503', async () => {
  assert.equal((await raw('POST', '/api/submit/guide', { headers: { origin: 'https://evil.example' }, body: '{}' })).status, 403);
  assert.equal((await raw('POST', '/api/submit/guide', { headers: { origin: ORIGIN }, body: '{}' })).status, 503);
  assert.equal((await raw('POST', '/api/submit/guide/', { headers: { origin: ORIGIN }, body: '{}' })).status, 503);
});

test('CMS sign-in ignores a caller-supplied scope and rejects other sites', async () => {
  const res = await raw('GET', '/api/auth?provider=github&site_id=example.test&scope=repo%20admin:org');
  assert.equal(res.status, 302);
  const location = new URL(res.headers.location);
  assert.equal(location.origin, 'https://github.com');
  assert.equal(location.searchParams.get('scope'), 'public_repo');
  assert.equal(location.searchParams.get('redirect_uri'), `${ORIGIN}/api/auth/callback`);
  assert.match(res.headers['set-cookie'], /chsmesh_oauth_state=[0-9a-f]{32}; Path=\/api\/auth; .*HttpOnly; Secure; SameSite=Lax/);
  assert.equal((await raw('GET', '/api/auth?provider=github&site_id=evil.example')).status, 403);
  assert.equal((await raw('GET', '/api/auth?provider=gitlab')).status, 400);
});

test('the sign-in callback refuses a missing or mismatched state without calling GitHub', async () => {
  const res = await raw('GET', '/api/auth/callback?code=abc&state=one', { headers: { cookie: 'chsmesh_oauth_state=two' } });
  assert.equal(res.status, 200);
  assert.match(res.body, /data-status="error"/);
  assert.match(res.body, /invalid or expired sign-in state/);
});
