// What the image ships, and the modules with I/O or plumbing that
// http.test.mjs only reaches through a whole request: the value helpers, the
// HTTP helpers, the upstream clients (GitHub, Turnstile, Discord senders),
// OAuth and the submit route. The pure payload pipeline (validation, content
// files, pull request text, notice and verdict builders) is in helpers.test.mjs.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import * as util from '../../services/submissions/util.mjs';
import * as discord from '../../services/submissions/discord.mjs';
import * as turnstile from '../../services/submissions/turnstile.mjs';
import { sendJson, sendText, readJson, clientIp, RequestBodyError } from '../../services/submissions/http.mjs';
import { createGitHubClient, GITHUB_API } from '../../services/submissions/github.mjs';
import { createOAuthHandlers, parseCookies, CALLBACK_JS } from '../../services/submissions/oauth.mjs';
import { createSubmitHandler } from '../../services/submissions/submit.mjs';

const SERVICE = fileURLToPath(new URL('../../services/submissions/', import.meta.url));

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const quietLog = () => {
  const lines = [];
  return { lines, log: Object.fromEntries(['log', 'warn', 'error'].map((level) => [level, (line) => lines.push(`${level}: ${line}`)])) };
};
const noFetch = async (url) => {
  throw new Error(`unexpected outbound call: ${url}`);
};

/** A stand-in for http.ServerResponse that records what sendJson() and sendText() wrote. */
function fakeResponse() {
  return {
    headersSent: false,
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(body = '') {
      this.body = String(body);
    },
  };
}

test('the image copies every module server.mjs loads', () => {
  const loaded = new Set();
  const visit = (file) => {
    if (loaded.has(file)) return;
    loaded.add(file);
    const source = fs.readFileSync(path.join(SERVICE, file), 'utf8');
    for (const match of source.matchAll(/^(?:import|export)\s[^;]*?from\s+'\.\/([^']+)';/gm)) visit(match[1]);
  };
  visit('server.mjs');

  const copy = fs.readFileSync(path.join(SERVICE, 'Dockerfile'), 'utf8').match(/^COPY (.+) \.\/$/m);
  assert.ok(copy, 'the Dockerfile has one COPY line into the work directory');
  const copied = new Set(copy[1].split(/\s+/));
  for (const file of loaded) assert.ok(copied.has(file), `the Dockerfile must COPY ${file}`);
  for (const file of copied) assert.ok(fs.existsSync(path.join(SERVICE, file)), `the Dockerfile copies ${file}, which does not exist`);
  assert.ok(loaded.has('time-zone.mjs') && loaded.has('images.mjs'));
});

test('util: plain objects and byte sizes', () => {
  assert.equal(util.isPlainObject({}), true);
  for (const value of [null, [], 'x', 1, undefined]) assert.equal(util.isPlainObject(value), false);
  assert.equal(util.formatBytes(1536), '2 kB');
  assert.equal(util.formatBytes(1.5 * 1024 * 1024), '1.5 MB');
  assert.equal(util.formatBytes(1024 * 1024), '1 MB');
});

test('util: errorStack gives the stack, else the message, else the thrown value', () => {
  const error = new Error('boom');
  assert.equal(util.errorStack(error), error.stack);
  const bare = new Error('no stack');
  bare.stack = '';
  assert.equal(util.errorStack(bare), 'no stack');
  assert.equal(util.errorStack('a string'), 'a string');
});

test('util: errorDetail follows the cause chain, without repeating a message or a code', () => {
  const refused = Object.assign(new Error('connect ECONNREFUSED 140.82.112.6:443'), { code: 'ECONNREFUSED' });
  const fetchFailed = new TypeError('fetch failed', { cause: refused });
  assert.equal(util.errorMessage(fetchFailed), 'fetch failed', 'errorMessage, for the client, is unchanged');
  assert.equal(util.errorDetail(fetchFailed), 'fetch failed: connect ECONNREFUSED 140.82.112.6:443');
  // github.mjs wraps fetch's error and puts its message in its own.
  const wrapped = new Error('GitHub GET /x failed: fetch failed', { cause: fetchFailed });
  assert.equal(util.errorDetail(wrapped), 'GitHub GET /x failed: fetch failed: connect ECONNREFUSED 140.82.112.6:443');
  const dns = new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo failed'), { code: 'ENOTFOUND' }) });
  assert.equal(util.errorDetail(dns), 'fetch failed: getaddrinfo failed (ENOTFOUND)', 'a code the message leaves out is added');
  const both = Object.assign(new AggregateError([new Error('connect ECONNREFUSED ::1:443'), new Error('connect ECONNREFUSED 127.0.0.1:443')], ''), { code: 'ECONNREFUSED' });
  assert.equal(util.errorDetail(new TypeError('fetch failed', { cause: both })), 'fetch failed: connect ECONNREFUSED ::1:443; connect ECONNREFUSED 127.0.0.1:443');
  assert.equal(util.errorDetail(new Error('outer', { cause: 'a string' })), 'outer: a string');
  const loop = new Error('loop');
  loop.cause = new Error('back', { cause: loop });
  assert.match(util.errorDetail(loop), /^loop: back/, 'a cycle stops');
  assert.equal(util.errorDetail('not an error'), 'not an error');
  assert.equal(util.errorDetail(new Error('plain')), 'plain');
});

test('util: truncate cuts to the limit with an ellipsis, never through a surrogate pair', () => {
  assert.equal(util.truncate('abc', 3), 'abc');
  assert.equal(util.truncate('abcd', 3), 'ab…');
  assert.equal(util.truncate('a😀b', 3), 'a…', 'half an emoji is dropped, not kept');
  assert.equal(util.truncate('a😀bc', 4), 'a😀…');
});

test('http: sendJson answers JSON and sendText the type it is given, never cached, with an exact length', () => {
  const res = fakeResponse();
  sendJson(res, 201, { ok: true, note: 'é' }, { allow: 'POST' });
  assert.equal(res.status, 201);
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers.allow, 'POST');
  assert.equal(res.headers['content-length'], Buffer.byteLength(res.body));
  assert.deepEqual(JSON.parse(res.body), { ok: true, note: 'é' });

  const text = fakeResponse();
  sendJson(text, 200, '<p>hi</p>');
  assert.equal(text.headers['content-type'], 'application/json; charset=utf-8', 'a string is JSON too');
  assert.equal(text.body, '"<p>hi</p>"');

  const page = fakeResponse();
  sendText(page, 200, '<p>é</p>', 'text/html; charset=utf-8', { 'referrer-policy': 'no-referrer' });
  assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.equal(page.headers['referrer-policy'], 'no-referrer');
  assert.equal(page.headers['content-length'], Buffer.byteLength('<p>é</p>'));
  assert.equal(page.body, '<p>é</p>');
});

test('http: readJson parses, treats an empty body as {}, and refuses bad or oversized bodies', async () => {
  const body = (...chunks) => Readable.from(chunks.map((chunk) => Buffer.from(chunk)));
  assert.deepEqual(await readJson(body('{"a":', '1}'), 100), { a: 1 });
  assert.deepEqual(await readJson(body(), 100), {});
  await assert.rejects(readJson(body('{nope'), 100), { name: 'RequestBodyError', status: 400, message: 'body is not valid JSON' });
  await assert.rejects(readJson(body('x'.repeat(60), 'x'.repeat(60)), 100), { name: 'RequestBodyError', status: 413, message: 'payload too large' });
});

test('http: readJson turns a request stream error into a 400 with a generic message', async () => {
  const raw = new Error('read ECONNRESET at 10.0.0.5:44312');
  const broken = new Readable({ read() { this.destroy(raw); } });
  const error = await readJson(broken, 100).then(() => assert.fail('expected a rejection'), (caught) => caught);
  assert.ok(error instanceof RequestBodyError);
  assert.equal(error.status, 400);
  assert.equal(error.message, 'request body could not be read');
  assert.equal(error.cause, raw, 'the stream error is kept for logs, out of the message');
});

test('http: the client is the address nginx reports, else the socket', () => {
  assert.equal(clientIp({ headers: { 'x-real-ip': '203.0.113.9' }, socket: { remoteAddress: '127.0.0.1' } }), '203.0.113.9');
  assert.equal(clientIp({ headers: {}, socket: { remoteAddress: '127.0.0.1' } }), '127.0.0.1');
  assert.equal(clientIp({ headers: {}, socket: {} }), 'unknown');
});

test('github: requests carry the token and API version, and a failure names the call and has a status', async () => {
  const calls = [];
  let answer = () => json([]);
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return answer();
  };
  const gh = createGitHubClient({ token: 'secret-token', repo: 'o/r', baseBranch: 'main', fetch, log: quietLog().log });
  assert.deepEqual(Object.keys(gh).sort(), ['configured', 'countOpenSubmissions', 'openPullRequest'], 'no raw request() escapes the client');

  assert.equal(await gh.countOpenSubmissions(), 0);
  assert.equal(calls[0].url, `${GITHUB_API}/repos/o/r/pulls?state=open&base=main&per_page=100`);
  assert.equal(calls[0].init.headers.authorization, 'Bearer secret-token');
  assert.equal(calls[0].init.headers['x-github-api-version'], '2022-11-28');
  assert.equal(calls[0].init.headers['content-type'], undefined, 'a GET has no body');
  assert.ok(calls[0].init.signal instanceof AbortSignal);

  answer = () => new Response('x'.repeat(500), { status: 500 });
  const refused = await gh.countOpenSubmissions().catch((caught) => caught);
  assert.equal(refused.status, 500);
  assert.match(refused.message, /^GitHub GET \/repos\/o\/r\/pulls\S* responded 500: x+$/);
  assert.ok(refused.message.length < 400, 'the upstream body is truncated in the message');

  const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  answer = () => {
    throw timeout;
  };
  const stalled = await gh.countOpenSubmissions().catch((caught) => caught);
  assert.match(stalled.message, /^GitHub GET \/repos\/o\/r\/pulls\S* failed: The operation was aborted due to timeout$/);
  assert.equal(stalled.cause, timeout);
  assert.equal(stalled.status, undefined, 'no GitHub status, so it is never mistaken for a 422');

  answer = () => new Response('<html>', { status: 200 });
  assert.match((await gh.countOpenSubmissions().catch((caught) => caught)).message, /^GitHub GET \/repos\/o\/r\/pulls\S* failed: .*JSON/);
});

test('github: a request with a body sends it as JSON, and only a GET treats 404 as missing', async () => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/git/ref/heads/main')) return json({ object: { sha: 'base-sha' } });
    return json({ message: 'Not Found' }, 404);
  };
  const gh = createGitHubClient({ token: 't', repo: 'o/r', baseBranch: 'main', fetch, log: quietLog().log, now: () => Date.UTC(2026, 0, 1) });
  // Every probe is a GET answered 404, so the slug is free; creating the
  // branch is a POST answered 404, which must fail rather than read as null.
  const error = await gh.openPullRequest('guide', { title: 'T' }, { title: 'T' }).catch((caught) => caught);
  assert.equal(error.name, 'GitHubError');
  assert.equal(error.status, 404);
  assert.match(error.message, /^GitHub POST \/repos\/o\/r\/git\/refs responded 404/);
  const post = calls.find((call) => call.init.method === 'POST');
  assert.equal(post.init.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(post.init.body), { ref: 'refs/heads/cms/guides/t', sha: 'base-sha' });
});

test('github: only pull requests titled by this service count toward the review queue', async () => {
  let listed;
  const fetch = async (url) => {
    listed = url;
    return json([{ title: 'Guide submission: A' }, { title: 'Build submission: B' }, { title: 'fix: typo' }, { title: 'Relay host offer submission: C' }, {}]);
  };
  const gh = createGitHubClient({ token: 't', repo: 'o/r', baseBranch: 'release/x', fetch, log: quietLog().log });
  assert.equal(await gh.countOpenSubmissions(), 2);
  assert.equal(listed, `${GITHUB_API}/repos/o/r/pulls?state=open&base=release%2Fx&per_page=100`);

  const broken = createGitHubClient({ token: 't', repo: 'o/r', baseBranch: 'main', fetch: async () => json({ message: 'nope' }), log: quietLog().log });
  await assert.rejects(broken.countOpenSubmissions(), /could not list open pull requests/);
});

test('turnstile: no secret lets everything through; a bad token is rejected and an unreachable Cloudflare is unavailable', async () => {
  const open = turnstile.createTurnstileVerifier({ secret: '', siteOrigin: 'https://e.example', fetch: noFetch, log: quietLog().log });
  assert.equal(await open(undefined, '1.2.3.4', 'guide'), 'ok');

  const { lines, log } = quietLog();
  const verify = turnstile.createTurnstileVerifier({ secret: 's', siteOrigin: 'https://e.example', fetch: noFetch, log });
  assert.equal(await verify('x'.repeat(2049), '1.2.3.4', 'guide'), 'rejected', 'longer than Cloudflare issues');
  assert.equal(await verify('', '1.2.3.4', 'guide'), 'rejected');
  assert.equal(await verify('token', '1.2.3.4', 'guide'), 'unavailable', 'a failed siteverify call fails closed, as an outage');
  assert.ok(lines.some((line) => line.startsWith('error: Turnstile: siteverify request failed')));

  let sent;
  const good = turnstile.createTurnstileVerifier({
    secret: 's',
    siteOrigin: 'https://e.example',
    fetch: async (url, init) => {
      sent = { url, body: JSON.parse(init.body) };
      return json({ success: true, hostname: 'e.example', action: 'submit-meetup' });
    },
    log,
  });
  assert.equal(await good('x'.repeat(2048), '1.2.3.4', 'meetup'), 'ok');
  assert.equal(sent.url, turnstile.SITEVERIFY_URL);
  assert.deepEqual(sent.body, { secret: 's', response: 'x'.repeat(2048), remoteip: '1.2.3.4' });
  assert.equal(await good('token', '1.2.3.4', 'guide'), 'rejected', 'a token for another form is refused');
});

test('turnstile: a siteverify answer without a verdict is unavailable, not the visitor\'s fault', async () => {
  for (const body of [null, {}, [], 'ok', { success: 'true' }]) {
    const { lines, log } = quietLog();
    const verify = turnstile.createTurnstileVerifier({ secret: 's', siteOrigin: 'https://e.example', fetch: async () => json(body), log });
    assert.equal(await verify('token', '1.2.3.4', 'guide'), 'unavailable', JSON.stringify(body));
    assert.ok(lines.includes('error: Turnstile: siteverify answered without a verdict'), lines.join('\n'));
  }
  const refused = turnstile.createTurnstileVerifier({ secret: 's', siteOrigin: 'https://e.example', fetch: async () => json({ success: false, 'error-codes': ['invalid-input-response'] }), log: quietLog().log });
  assert.equal(await refused('token', '1.2.3.4', 'guide'), 'rejected', 'a verdict of false is still a refusal');
});

test('discord: no webhook means no notice; a refused contact offer throws', async () => {
  const none = discord.createDiscordNotifier({ webhookUrl: '', fetch: noFetch, log: quietLog().log });
  assert.equal(none.configured, false);
  assert.equal(await none.notifySubmission({ kind: 'guide', title: 'T', email: 'a@b.example', prUrl: 'https://x', labelled: true }), false);
  await assert.rejects(none.notifyContact({ kind: 'host', data: { name: 'N', area: 'A', siteType: 'home', submitterEmail: 'a@b.example' } }), /Discord webhook is not configured/);

  const { lines, log } = quietLog();
  const posts = [];
  const refusing = discord.createDiscordNotifier({
    webhookUrl: 'https://discord.test/hook',
    fetch: async (url, init) => {
      posts.push({ url, body: JSON.parse(init.body) });
      return new Response(null, { status: 429 });
    },
    log,
  });
  assert.equal(refusing.configured, true);
  assert.equal(await refusing.notifySubmission({ kind: 'guide', title: 'T', email: 'a@b.example', prUrl: 'https://x', labelled: true }), false);
  assert.ok(lines.includes('error: Discord webhook responded 429'));
  await assert.rejects(refusing.notifyContact({ kind: 'host', data: { name: 'N', area: 'A', siteType: 'home', submitterEmail: 'a@b.example' } }), /Discord webhook responded 429/);
  assert.deepEqual(posts.map((post) => post.url), ['https://discord.test/hook', 'https://discord.test/hook']);
  assert.deepEqual(posts[1].body.allowed_mentions, { parse: [] });
});

test('discord: a network error or timeout on a submission notice resolves false, as documented', async () => {
  const failures = [new TypeError('fetch failed'), new DOMException('The operation was aborted due to timeout', 'TimeoutError')];
  for (const failure of failures) {
    const { lines, log } = quietLog();
    const unreachable = discord.createDiscordNotifier({
      webhookUrl: 'https://discord.test/hook',
      fetch: async () => {
        throw failure;
      },
      log,
    });
    assert.equal(await unreachable.notifySubmission({ kind: 'guide', title: 'T', email: 'a@b.example', prUrl: 'https://x', labelled: true }), false);
    assert.ok(lines.includes(`error: Discord notification failed: ${failure.message}`), lines.join('\n'));
  }
});

test('upstream clients reject with an UpstreamError for an outage, and anything else for a bug', async () => {
  const refused = new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
  const down = async () => {
    throw refused;
  };
  const gh = createGitHubClient({ token: 't', repo: 'o/r', baseBranch: 'main', fetch: down, log: quietLog().log });
  const outage = await gh.countOpenSubmissions().catch((error) => error);
  assert.ok(outage instanceof util.UpstreamError, String(outage));
  assert.equal(outage.cause, refused);
  const answering = (status) => createGitHubClient({ token: 't', repo: 'o/r', baseBranch: 'main', fetch: async () => json({ message: 'nope' }, status), log: quietLog().log });
  assert.ok((await answering(500).countOpenSubmissions().catch((error) => error)) instanceof util.UpstreamError, 'an error status');
  assert.ok((await answering(200).countOpenSubmissions().catch((error) => error)) instanceof util.UpstreamError, 'an answer of the wrong shape');

  const host = { kind: 'host', data: { name: 'N', area: 'A', siteType: 'home', submitterEmail: 'a@b.example' } };
  const unreachable = discord.createDiscordNotifier({ webhookUrl: 'https://discord.test/hook', fetch: down, log: quietLog().log });
  const failed = await unreachable.notifyContact(host).catch((error) => error);
  assert.ok(failed instanceof util.UpstreamError, String(failed));
  assert.equal(util.errorDetail(failed), 'Discord webhook call failed: fetch failed: connect ECONNREFUSED');
  const refusing = discord.createDiscordNotifier({ webhookUrl: 'https://discord.test/hook', fetch: async () => new Response(null, { status: 500 }), log: quietLog().log });
  assert.ok((await refusing.notifyContact(host).catch((error) => error)) instanceof util.UpstreamError);
  // A notice that cannot be built is our bug, and Discord is never called.
  const broken = await unreachable.notifyContact({ kind: 'host', data: null }).catch((error) => error);
  assert.ok(broken instanceof TypeError && !(broken instanceof util.UpstreamError), String(broken));
});

test('oauth: cookies parse leniently', () => {
  assert.deepEqual(parseCookies('a=1; chsmesh_oauth_state=abc=def; bad=%E0%A4%A; =x; empty='), { a: '1', chsmesh_oauth_state: 'abc=def', bad: '%E0%A4%A' });
  assert.deepEqual(parseCookies(), {});
});

/**
 * Run CALLBACK_JS in a sandbox shaped like the callback page: its script tag's
 * data-* attributes, and a window whose opener records what it is sent.
 * Returns the recorded posts, a way to deliver a message event, and the body.
 */
function runCallbackScript({ opener = true } = {}) {
  const posts = [];
  const listeners = new Set();
  const body = { textContent: '' };
  const window = {
    opener: opener ? { postMessage: (data, targetOrigin) => posts.push([data, targetOrigin]) } : null,
    addEventListener: (type, listener) => type === 'message' && listeners.add(listener),
    removeEventListener: (type, listener) => type === 'message' && listeners.delete(listener),
  };
  const dataset = { origin: 'https://e.example', provider: 'github', status: 'success', payload: '{"provider":"github","token":"gho_abc"}' };
  vm.runInNewContext(CALLBACK_JS, { window, document: { currentScript: { dataset }, body } });
  const deliver = (origin, data) => [...listeners].forEach((listener) => listener({ origin, data }));
  return { posts, deliver, body, listeners };
}

test('oauth: the callback script hands the token only to the CMS window, once', () => {
  const { posts, deliver, listeners } = runCallbackScript();
  assert.deepEqual(posts, [['authorizing:github', 'https://e.example']], 'it announces itself to the configured origin only');

  deliver('https://evil.example', 'authorizing:github');
  deliver('https://e.example', 'authorizing:gitlab');
  deliver('https://e.example', 'something else');
  assert.equal(posts.length, 1, 'a foreign origin or the wrong handshake gets nothing');

  deliver('https://e.example', 'authorizing:github');
  assert.deepEqual(posts[1], ['authorization:github:success:{"provider":"github","token":"gho_abc"}', 'https://e.example']);
  assert.equal(listeners.size, 0, 'it stops listening after its one reply');
  deliver('https://e.example', 'authorizing:github');
  assert.equal(posts.length, 2, 'a second handshake gets no second reply');
});

test('oauth: the callback script opened on its own posts nothing and says why', () => {
  const { posts, body, listeners } = runCallbackScript({ opener: false });
  assert.deepEqual(posts, []);
  assert.equal(listeners.size, 0);
  assert.equal(body.textContent, 'Open this page from the CMS.');
});

test('oauth: sign-in stays off until it is configured, and starts at GitHub when it is', () => {
  const url = new URL('http://localhost/api/auth');
  const off = createOAuthHandlers({ siteOrigin: '', clientId: 'id', clientSecret: 's', scope: 'public_repo', fetch: noFetch, log: quietLog().log });
  const res = fakeResponse();
  off.start({}, res, url);
  assert.equal(res.status, 503);

  const on = createOAuthHandlers({ siteOrigin: 'https://e.example', clientId: 'id', clientSecret: 's', scope: 'public_repo', fetch: noFetch, log: quietLog().log });
  const started = fakeResponse();
  on.start({}, started, url);
  assert.equal(started.status, 302);
  const location = new URL(started.headers.location);
  assert.equal(`${location.origin}${location.pathname}`, 'https://github.com/login/oauth/authorize');
  assert.equal(location.searchParams.get('redirect_uri'), 'https://e.example/api/auth/callback');
  assert.match(started.headers['set-cookie'], /^chsmesh_oauth_state=[0-9a-f]{32}; Path=\/api\/auth; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/);
});

test('submit: requests that cannot be a submission are answered before any slot, body or upstream call', async () => {
  const unused = new Proxy({}, { get: (_, name) => () => assert.fail(`unexpected call to ${String(name)}`) });
  // GitHub is configured and Discord is not; neither client is ever called.
  const client = (configured) => new Proxy({ configured }, { get: (target, name) => (name in target ? target[name] : unused[name]) });
  const submit = createSubmitHandler({ siteOrigin: 'https://e.example', github: client(true), discord: client(false), verifyTurnstile: unused, log: quietLog().log, now: Date.now });
  try {
    const answer = async (req, kind) => {
      const res = fakeResponse();
      await submit.handle({ headers: {}, socket: {}, ...req }, res, kind);
      return [res.status, JSON.parse(res.body), res.headers.allow];
    };
    assert.deepEqual(await answer({ method: 'POST' }, 'node'), [404, { ok: false, error: 'unknown submission kind' }, undefined]);
    assert.deepEqual(await answer({ method: 'GET' }, 'guide'), [405, { ok: false, error: 'method not allowed' }, 'POST']);
    assert.deepEqual(await answer({ method: 'POST', headers: { origin: 'https://evil.example' } }, 'guide'), [403, { ok: false, error: 'cross-origin submissions are not accepted' }, undefined]);
    assert.deepEqual(await answer({ method: 'POST' }, 'host'), [503, { ok: false, error: 'submissions are temporarily unavailable' }, undefined]);
  } finally {
    submit.stop();
  }
});

test('submit: an upstream failure is answered 502; a bug anywhere goes on to the logged 500; both hand every slot back', async () => {
  const GUIDE = { title: 'A guide', description: 'D', content: 'C', category: 'hardware', difficulty: 'beginner', submitterEmail: 'a@example.com' };
  const HOST = { name: 'N', area: 'A', siteType: 'home', submitterEmail: 'a@example.com' };
  let failure = null;
  const fail = async () => {
    if (failure) throw failure;
  };
  const github = {
    configured: true,
    countOpenSubmissions: async () => 0,
    openPullRequest: async () => {
      await fail();
      return { url: 'https://github.com/o/r/pull/1', number: 1, labelled: true };
    },
  };
  const discordClient = { configured: true, notifySubmission: async () => true, notifyContact: fail };
  const { lines, log } = quietLog();
  let verifyBug = null;
  const verifyTurnstile = async () => {
    if (verifyBug) throw verifyBug;
    return 'ok';
  };
  const submit = createSubmitHandler({ siteOrigin: '', github, discord: discordClient, verifyTurnstile, log, now: Date.now });
  const send = async (kind, payload) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(payload))]), { method: 'POST', headers: { 'content-type': 'application/json' }, socket: { remoteAddress: '203.0.113.9' } });
    const res = fakeResponse();
    await submit.handle(req, res, kind);
    return res.status;
  };
  try {
    // More tries than the visitor's 5 an hour and everyone's 20: refused or
    // failed, none of them costs a slot.
    failure = new util.UpstreamError('GitHub POST /pulls failed: fetch failed', { cause: new Error('connect ECONNREFUSED') });
    for (let i = 0; i < 21; i++) assert.equal(await send('guide', GUIDE), 502);
    assert.ok(lines.includes('error: Submission failed (guide): GitHub POST /pulls failed: fetch failed: connect ECONNREFUSED'), lines.join('\n'));
    for (let i = 0; i < 6; i++) assert.equal(await send('host', HOST), 502);
    assert.ok(lines.some((line) => line.startsWith('error: Could not forward host offer: GitHub POST')));

    const bug = new TypeError('Unsupported YAML scalar: object');
    failure = bug;
    lines.length = 0;
    for (let i = 0; i < 21; i++) await assert.rejects(send('guide', GUIDE), (error) => error === bug, 'server.mjs logs it with its stack and answers 500');
    for (let i = 0; i < 6; i++) await assert.rejects(send('host', HOST), (error) => error === bug);
    assert.deepEqual(lines, [], 'not logged here as an outage');

    // A bug before delivery (Turnstile handling, an image parser in
    // validate) hands the visitor's slot back too.
    failure = null;
    verifyBug = new TypeError('cannot read the verdict');
    for (let i = 0; i < 6; i++) await assert.rejects(send('guide', GUIDE), (error) => error === verifyBug);
    verifyBug = null;

    assert.equal(await send('guide', GUIDE), 200, 'no slot was kept');
    assert.equal(await send('host', HOST), 200);
  } finally {
    submit.stop();
  }
});
