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
  await waitForListening(child);
});

/**
 * Resolve once `proc` reports it is listening. Reject if it exits first or
 * says nothing within `ms`, so a server that never comes up fails the suite
 * instead of hanging it.
 */
function waitForListening(proc, ms = 10_000) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`server did not report listening within ${ms} ms${stderr ? `; stderr: ${stderr}` : ''}`));
    }, ms);
    const onData = (chunk) => {
      stdout += chunk;
      if (stdout.includes('listening')) {
        cleanup();
        resolve();
      }
    };
    const onStderr = (chunk) => {
      stderr += chunk;
    };
    const onExit = (code) => {
      cleanup();
      reject(new Error(`server exited with code ${code} before listening${stderr ? `; stderr: ${stderr}` : ''}`));
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    function cleanup() {
      clearTimeout(timer);
      proc.stdout.off('data', onData);
      proc.stderr.off('data', onStderr);
      proc.off('close', onExit);
      proc.off('error', onError);
    }
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onStderr);
    proc.once('close', onExit);
    proc.once('error', onError);
  });
}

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

/** Run server.mjs with only `env` (plus PATH) and report how it ended. */
function startWith(env) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [SERVER], { env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => proc.kill(), 5000);
    proc.once('error', reject);
    proc.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.includes('listening')) proc.kill();
    });
    proc.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, listened: stdout.includes('listening'), stderr });
    });
  });
}

test('with a GITHUB_TOKEN the service refuses to start without TURNSTILE_SECRET and SITE_ORIGIN', async () => {
  const both = await startWith({ PORT: String(await freePort()), GITHUB_TOKEN: 'token' });
  assert.equal(both.code, 1);
  assert.equal(both.listened, false);
  assert.match(both.stderr, /Refusing to start: .*TURNSTILE_SECRET and SITE_ORIGIN are unset/);

  const noTurnstile = await startWith({ PORT: String(await freePort()), GITHUB_TOKEN: 'token', SITE_ORIGIN: ORIGIN });
  assert.equal(noTurnstile.code, 1);
  assert.match(noTurnstile.stderr, /TURNSTILE_SECRET is unset/);
  assert.doesNotMatch(noTurnstile.stderr, /SITE_ORIGIN/);

  const ready = await startWith({ PORT: String(await freePort()), GITHUB_TOKEN: 'token', SITE_ORIGIN: ORIGIN, TURNSTILE_SECRET: 'secret' });
  assert.equal(ready.listened, true);
});

test('without a GITHUB_TOKEN the service still starts with nothing set, and only warns', async () => {
  const local = await startWith({ PORT: String(await freePort()) });
  assert.equal(local.listened, true);
  assert.match(local.stderr, /SITE_ORIGIN is unset/);
  assert.doesNotMatch(local.stderr, /Refusing to start/);
});

test('with only a DISCORD_WEBHOOK_URL the service refuses to start without TURNSTILE_SECRET and SITE_ORIGIN', async () => {
  const webhook = 'https://discord.test/api/webhooks/1/secret';
  const both = await startWith({ PORT: String(await freePort()), DISCORD_WEBHOOK_URL: webhook });
  assert.equal(both.code, 1);
  assert.equal(both.listened, false);
  assert.match(both.stderr, /Refusing to start: DISCORD_WEBHOOK_URL is set, .*TURNSTILE_SECRET and SITE_ORIGIN are unset/);
  assert.doesNotMatch(both.stderr, /GITHUB_TOKEN/);

  const ready = await startWith({ PORT: String(await freePort()), DISCORD_WEBHOOK_URL: webhook, SITE_ORIGIN: ORIGIN, TURNSTILE_SECRET: 'secret' });
  assert.equal(ready.listened, true);
});

test('waitForListening fails, rather than hangs, when the server never reports ready', async () => {
  const silent = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await assert.rejects(waitForListening(silent, 200), /did not report listening within 200 ms/);
  } finally {
    silent.kill();
  }
  const dies = spawn(process.execPath, ['-e', 'console.error("boom"); process.exit(3)'], { stdio: ['ignore', 'pipe', 'pipe'] });
  await assert.rejects(waitForListening(dies, 5000), /exited with code 3 before listening; stderr: boom/);
});
