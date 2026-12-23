// The service's HTTP layer, run in this process on a port the system picks.
// GitHub, Discord, Turnstile and the OAuth token exchange are a stub `fetch`
// that fails the test on any call it was not told to expect, so nothing here
// can reach the network. server.test.mjs starts the real process as well.

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { createServer, readConfig, configWarnings, configErrors } from '../../services/submissions/server.mjs';
import { HONEYPOT_FIELD, SPECS } from '../../services/submissions/specs.mjs';
import { pullRequestLabels } from '../../services/submissions/pull-request.mjs';
import { SECRETS, jpeg, png } from './fixtures.mjs';

const ORIGIN = 'https://example.test';
const REPO = 'owner/site';
const API = `https://api.github.com/repos/${REPO}`;
const DISCORD = 'https://discord.test/api/webhooks/1/secret';
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TOKEN_URL = 'https://github.com/login/oauth/access_token';

const CONFIG = {
  SITE_ORIGIN: ORIGIN,
  GITHUB_TOKEN: 'github-token',
  GITHUB_REPO: REPO,
  DISCORD_WEBHOOK_URL: DISCORD,
  GITHUB_OAUTH_CLIENT_ID: 'client-id',
  GITHUB_OAUTH_CLIENT_SECRET: 'client-secret',
};

const GUIDE = {
  title: 'Mounting a Relay',
  description: 'How to put a node on a mast.',
  content: '## Steps\n\nClimb carefully.',
  category: 'hardware',
  difficulty: 'beginner',
  submitterEmail: 'jordan@example.com',
};
const HOST = { name: 'Jordan', siteType: 'home', area: 'West Ashley', submitterEmail: 'jordan@example.com' };
const BUILD = {
  title: 'Solar Relay',
  builder: 'KO4ABC',
  description: 'A relay for the back fence.',
  photos: [{ data: jpeg().toString('base64'), alt: 'The node' }, { data: png().toString('base64') }],
  submitterEmail: 'jordan@example.com',
};

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const notFound = () => json({ message: 'Not Found' }, 404);

/**
 * `promise`, or a rejection naming `what` after `ms`: a test latch that a
 * regression never releases then fails the test instead of hanging the suite.
 */
async function bounded(promise, what, ms = 2000) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A stand-in for GitHub, Discord and Cloudflare. `routes` maps
 * "METHOD url-prefix" to a handler; later entries win, so a test overrides
 * only what it cares about. Every call is recorded in `calls`.
 */
function upstream(overrides = {}) {
  const calls = [];
  const routes = {
    [`GET ${API}/pulls?`]: () => json([]),
    [`GET ${API}/contents/`]: notFound,
    [`GET ${API}/git/ref/heads/`]: notFound,
    [`GET ${API}/git/ref/heads/main`]: () => json({ object: { sha: 'base-sha' } }),
    [`POST ${API}/git/refs`]: () => json({ ref: 'created' }, 201),
    [`PUT ${API}/contents/`]: () => json({ content: {} }, 201),
    [`POST ${API}/pulls`]: () => json({ number: 7, html_url: 'https://github.com/owner/site/pull/7' }, 201),
    [`POST ${API}/issues/7/labels`]: () => json([]),
    [`DELETE ${API}/git/refs/heads/`]: () => new Response(null, { status: 204 }),
    [`GET ${API}/git/commits/base-sha`]: () => json({ tree: { sha: 'base-tree' } }),
    [`POST ${API}/git/blobs`]: () => json({ sha: `blob-${calls.filter((c) => c.url.endsWith('/git/blobs')).length}` }, 201),
    [`POST ${API}/git/trees`]: () => json({ sha: 'new-tree' }, 201),
    [`POST ${API}/git/commits`]: () => json({ sha: 'new-commit' }, 201),
    [`PATCH ${API}/git/refs/heads/`]: () => json({}),
    [`POST ${DISCORD}`]: () => new Response(null, { status: 204 }),
    ...overrides,
  };
  // Calls made without an abort signal. Every outbound call must carry one,
  // or a stalled upstream could hold a request (and its rate limit slot)
  // forever; service() fails the test if any is left here.
  const unsignalled = [];
  const fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const call = { method, url: String(url), headers: init.headers ?? {}, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    if (!(init.signal instanceof AbortSignal)) unsignalled.push(`${method} ${call.url}`);
    const key = Object.keys(routes)
      .filter((route) => `${method} ${call.url}`.startsWith(route))
      .sort((a, b) => b.length - a.length)[0];
    if (!key) throw new Error(`unexpected outbound call: ${method} ${call.url}`);
    return routes[key](call);
  };
  const made = (method, fragment) => calls.filter((call) => call.method === method && call.url.includes(fragment));
  return { fetch, calls, made, unsignalled };
}

/** Start the service; returns helpers bound to it. It is closed when the test ends. */
async function service(t, { env = {}, routes = {}, now } = {}) {
  const up = upstream(routes);
  const logs = [];
  const log = Object.fromEntries(['log', 'warn', 'error'].map((level) => [level, (line) => logs.push(`${level}: ${line}`)]));
  const server = createServer(readConfig({ ...CONFIG, ...env }), { fetch: up.fetch, log, now });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  t.after(() => assert.deepEqual(up.unsignalled, [], 'every outbound call has a timeout'));
  const { port } = server.address();

  /** One request; the body may be an object (sent as JSON), a string or a Buffer. */
  const request = (method, target, { headers = {}, body } = {}) =>
    new Promise((resolve, reject) => {
      const payload = body === undefined || typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
      const req = http.request({ host: '127.0.0.1', port, method, path: target, agent: false, headers: { ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}), ...headers } }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed;
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = undefined;
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json: parsed });
        });
      });
      req.on('error', reject);
      req.end(payload);
    });
  const submit = (kind, body, headers = {}) => request('POST', `/api/submit/${kind}`, { headers: { origin: ORIGIN, ...headers }, body });
  return { ...up, server, port, logs, request, submit };
}

test('settings come from the environment with the documented defaults', () => {
  assert.deepEqual(readConfig({}), {
    port: 3000,
    siteOrigin: '',
    githubToken: '',
    githubRepo: 'chsmesh/chsmesh.org',
    githubBaseBranch: 'main',
    discordWebhookUrl: '',
    turnstileSecret: '',
    oauthClientId: '',
    oauthClientSecret: '',
    oauthScope: 'public_repo',
  });
  const config = readConfig({ PORT: ' 8080 ', SITE_ORIGIN: ' https://example.test/ ', GITHUB_TOKEN: 't' });
  assert.equal(config.port, 8080);
  assert.equal(config.siteOrigin, 'https://example.test', 'a trailing slash would never equal an Origin header');
  // A blank variable (`PORT=${PORT}` with nothing set) is unset, not port 0.
  assert.deepEqual(readConfig({ PORT: '', GITHUB_REPO: ' ', GITHUB_BASE_BRANCH: '', GITHUB_OAUTH_SCOPE: '' }), readConfig({}));

  assert.equal(configWarnings(readConfig({})).length, 3);
  // Each says which kinds it stops: a host offer needs only the webhook.
  assert.deepEqual(configWarnings(readConfig({ ...CONFIG, GITHUB_TOKEN: '' })), [
    'GITHUB_TOKEN is unset; guide, meetup, resource, build submissions will be rejected with 503.',
  ]);
  assert.deepEqual(configWarnings(readConfig({ ...CONFIG, TURNSTILE_SECRET: 's' })), []);
});

test('with a GITHUB_TOKEN or DISCORD_WEBHOOK_URL, a missing TURNSTILE_SECRET or SITE_ORIGIN is an error, not a warning', () => {
  // Local development: no token, nothing required.
  assert.deepEqual(configErrors(readConfig({})), []);
  assert.deepEqual(configErrors(readConfig({ SITE_ORIGIN: ORIGIN })), []);
  // A token that can open real pull requests needs both protections.
  assert.match(configErrors(readConfig({ GITHUB_TOKEN: 't', SITE_ORIGIN: ORIGIN })).join('\n'), /TURNSTILE_SECRET is unset/);
  assert.match(configErrors(readConfig({ GITHUB_TOKEN: 't', TURNSTILE_SECRET: 's' })).join('\n'), /SITE_ORIGIN is unset/);
  assert.match(configErrors(readConfig({ GITHUB_TOKEN: 't' })).join('\n'), /TURNSTILE_SECRET and SITE_ORIGIN are unset/);
  assert.deepEqual(configErrors(readConfig({ GITHUB_TOKEN: 't', SITE_ORIGIN: ORIGIN, TURNSTILE_SECRET: 's' })), []);
  // A Discord webhook takes relay host offers with no pull request behind
  // them, so it needs the same protections, and the error names it.
  const discordOnly = configErrors(readConfig({ DISCORD_WEBHOOK_URL: DISCORD }));
  assert.equal(discordOnly.length, 1);
  assert.match(discordOnly[0], /^DISCORD_WEBHOOK_URL is set, .*TURNSTILE_SECRET and SITE_ORIGIN are unset.*unset DISCORD_WEBHOOK_URL/);
  assert.doesNotMatch(discordOnly[0], /GITHUB_TOKEN/);
  assert.match(configErrors(readConfig({ DISCORD_WEBHOOK_URL: DISCORD, SITE_ORIGIN: ORIGIN })).join('\n'), /DISCORD_WEBHOOK_URL is set, .*TURNSTILE_SECRET is unset/);
  assert.deepEqual(configErrors(readConfig({ DISCORD_WEBHOOK_URL: DISCORD, SITE_ORIGIN: ORIGIN, TURNSTILE_SECRET: 's' })), []);
  const both = configErrors(readConfig({ GITHUB_TOKEN: 't', DISCORD_WEBHOOK_URL: DISCORD, SITE_ORIGIN: ORIGIN }));
  assert.deepEqual(both.map((error) => error.split(' ')[0]), ['GITHUB_TOKEN', 'DISCORD_WEBHOOK_URL']);
  // A SITE_ORIGIN that is not an origin would break the hostname checks on
  // every request, so it stops the service starting, token or not.
  for (const origin of ['chsmesh.org', 'https://', 'ftp://chsmesh.org', 'https://chsmesh.org/path']) {
    assert.match(configErrors(readConfig({ SITE_ORIGIN: origin })).join('\n'), /SITE_ORIGIN must be an origin/, origin);
  }
  assert.deepEqual(configErrors(readConfig({ SITE_ORIGIN: 'http://localhost:4321/' })), [], 'a trailing slash is trimmed');
});

test('a guide becomes a branch, a commit, a labelled pull request and a Discord notice', async (t) => {
  const svc = await service(t);
  const res = await svc.submit('guide', GUIDE);
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { ok: true, pullRequest: 'https://github.com/owner/site/pull/7' });
  assert.equal(res.headers['cache-control'], 'no-store');

  for (const call of svc.calls.filter((c) => c.url.startsWith('https://api.github.com'))) {
    assert.equal(call.headers.authorization, 'Bearer github-token');
  }
  const [branch] = svc.made('POST', '/git/refs');
  assert.deepEqual(branch.body, { ref: 'refs/heads/cms/guides/mounting-a-relay', sha: 'base-sha' });

  const [put] = svc.made('PUT', '/contents/');
  assert.equal(put.url, `${API}/contents/src/content/guides/mounting-a-relay.md`);
  assert.equal(put.body.branch, 'cms/guides/mounting-a-relay');
  const file = Buffer.from(put.body.content, 'base64').toString('utf8');
  assert.match(file, /^---\ntitle: "Mounting a Relay"\n/);
  assert.match(file, /## Steps\n\nClimb carefully\./);
  assert.doesNotMatch(file, /jordan@example\.com/, 'the email is for the moderators, not the public file');

  const [pr] = svc.made('POST', '/pulls');
  assert.equal(pr.body.title, 'Guide submission: Mounting a Relay');
  assert.equal(pr.body.head, 'cms/guides/mounting-a-relay');
  assert.equal(pr.body.base, 'main');
  assert.doesNotMatch(pr.body.body, /jordan@example\.com/);

  assert.deepEqual(svc.made('POST', '/issues/7/labels')[0].body, { labels: pullRequestLabels('guide') });
  assert.ok(pullRequestLabels('guide').includes('cms/pending_review'), 'the label the CMS Workflow view looks for');
  const [notice] = svc.made('POST', DISCORD);
  assert.match(JSON.stringify(notice.body), /pull\/7/);
  assert.equal(svc.made('DELETE', '/git/refs/').length, 0);
});

test('entries are dated by the injected clock, in the site time zone', async (t) => {
  // 03:30 UTC on 1 March is still 28 February in Charleston.
  const svc = await service(t, { now: () => Date.parse('2026-03-01T03:30:00Z') });
  assert.equal((await svc.submit('guide', GUIDE)).status, 200);
  const file = Buffer.from(svc.made('PUT', '/contents/')[0].body.content, 'base64').toString('utf8');
  assert.match(file, /\nlastUpdated: "2026-02-28"\n/);
});

test('a taken slug gets a suffix, whether the probe sees it or the branch is created first by someone else', async (t) => {
  const taken = await service(t, { routes: { [`GET ${API}/contents/src/content/guides/mounting-a-relay.md`]: () => json({ sha: 'x' }) } });
  assert.equal((await taken.submit('guide', GUIDE)).status, 200);
  assert.match(taken.made('POST', '/git/refs')[0].body.ref, /^refs\/heads\/cms\/guides\/mounting-a-relay-[0-9a-f]{6}$/);

  let attempts = 0;
  const raced = await service(t, {
    routes: { [`POST ${API}/git/refs`]: () => (++attempts === 1 ? json({ message: 'Reference already exists' }, 422) : json({}, 201)) },
  });
  assert.equal((await raced.submit('guide', GUIDE)).status, 200);
  const refs = raced.made('POST', '/git/refs').map((call) => call.body.ref);
  assert.equal(refs[0], 'refs/heads/cms/guides/mounting-a-relay');
  assert.match(refs[1], /^refs\/heads\/cms\/guides\/mounting-a-relay-[0-9a-f]{6}$/);
  assert.match(raced.made('PUT', '/contents/')[0].url, /mounting-a-relay-[0-9a-f]{6}\.md$/);
});

test('a build commits its photos with the entry in one commit, stripped of metadata', async (t) => {
  const svc = await service(t);
  const res = await svc.submit('build', BUILD);
  assert.equal(res.status, 200, res.text);

  const blobs = svc.made('POST', '/git/blobs');
  assert.equal(blobs.length, 2);
  for (const blob of blobs) {
    assert.equal(blob.body.encoding, 'base64');
    const bytes = Buffer.from(blob.body.content, 'base64').toString('latin1');
    for (const secret of SECRETS) assert.ok(!bytes.includes(secret), `photo still carries ${secret}`);
  }
  const [tree] = svc.made('POST', '/git/trees');
  assert.equal(tree.body.base_tree, 'base-tree');
  assert.deepEqual(
    tree.body.tree.map((entry) => entry.path),
    ['src/content/builds/solar-relay.md', 'src/assets/builds/solar-relay-1.jpg', 'src/assets/builds/solar-relay-2.png']
  );
  assert.deepEqual(tree.body.tree.slice(1).map((entry) => entry.sha), ['blob-1', 'blob-2']);
  const commit = svc.made('POST', '/git/commits')[0];
  assert.deepEqual(commit.body.parents, ['base-sha']);
  assert.equal(commit.body.tree, 'new-tree');
  const [move] = svc.made('PATCH', '/git/refs/heads/');
  assert.equal(move.url, `${API}/git/refs/heads/cms/builds/solar-relay`);
  assert.deepEqual(move.body, { sha: 'new-commit' });
  assert.equal(svc.made('PUT', '/contents/').length, 0, 'the one-file contents API is not used for a build');
  assert.equal(svc.made('POST', '/pulls')[0].body.title, 'Build submission: Solar Relay');
});

test('a photo name already in the repository moves the slug rather than replacing the file', async (t) => {
  const svc = await service(t, { routes: { [`GET ${API}/contents/src/assets/builds/solar-relay-2.png`]: () => json({ sha: 'x' }) } });
  assert.equal((await svc.submit('build', BUILD)).status, 200);
  assert.match(svc.made('POST', '/git/trees')[0].body.tree[2].path, /^src\/assets\/builds\/solar-relay-[0-9a-f]{6}-2\.png$/);
});

test('a failure after the branch exists deletes the branch, answers 502 and costs the visitor nothing', async (t) => {
  const svc = await service(t, { routes: { [`POST ${API}/pulls`]: () => json({ message: 'boom' }, 500) } });
  for (let i = 0; i < 7; i++) {
    const res = await svc.submit('guide', GUIDE);
    assert.equal(res.status, 502, 'never 429: a failed submission hands its slot back');
    assert.deepEqual(res.json, { ok: false, error: 'could not record the submission, please try again later' });
  }
  assert.equal(svc.made('DELETE', '/git/refs/heads/cms/guides/mounting-a-relay').length, 7);
  assert.equal(svc.made('POST', DISCORD).length, 0);
  assert.ok(svc.logs.some((line) => /error: Submission failed \(guide\): GitHub POST .* responded 500/.test(line)));
});

test('a pull request GitHub opened without saying its number still counts, and is not deleted', async (t) => {
  // The pull request exists and is public once POST /pulls succeeds, whatever
  // its answer holds: it must cost a rate limit slot like any other.
  const svc = await service(t, { routes: { [`POST ${API}/pulls`]: () => json({}, 201) } });
  for (let i = 0; i < 5; i++) {
    const res = await svc.submit('guide', GUIDE);
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
  }
  assert.equal((await svc.submit('guide', GUIDE)).status, 429);
  assert.equal(svc.made('DELETE', '/git/refs/heads/').length, 0, 'the branch, and with it the pull request, stays');
  assert.equal(svc.made('POST', '/labels').length, 0, 'no number, nothing to label');
});

test('a pull request GitHub opened without its URL is still announced, in a notice Discord accepts', async (t) => {
  // Discord refuses an embed whose url or field value is null, which would
  // lose the only notice the moderators get.
  const svc = await service(t, { routes: { [`POST ${API}/pulls`]: () => json({ number: 7 }, 201) } });
  const res = await svc.submit('guide', GUIDE);
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { ok: true }, 'no pullRequest rather than a null one');
  const [embed] = svc.made('POST', DISCORD)[0].body.embeds;
  assert.equal('url' in embed, false, 'no url rather than a null one');
  for (const field of embed.fields) assert.ok(typeof field.value === 'string' && field.value !== '', `${field.name} has text`);
  assert.match(embed.fields.find((field) => field.name === 'Pull request').value, /did not return/);
});

test('without a Discord notice or a pull request URL, the log still says where to look, never "#null"', async (t) => {
  const unlisted = await service(t, { env: { DISCORD_WEBHOOK_URL: '' }, routes: { [`POST ${API}/pulls`]: () => json({}, 201) } });
  const res = await unlisted.submit('guide', GUIDE);
  assert.deepEqual(res.json, { ok: true });
  const line = unlisted.logs.find((entry) => entry.startsWith('log: Submission (guide)'));
  assert.match(line, /from jordan@example\.com: GitHub sent no pull request URL or number/);
  assert.doesNotMatch(line, /null|undefined/);

  // A number without a URL still ties the email to its pull request.
  const numbered = await service(t, { env: { DISCORD_WEBHOOK_URL: '' }, routes: { [`POST ${API}/pulls`]: () => json({ number: 7 }, 201) } });
  assert.equal((await numbered.submit('guide', GUIDE)).status, 200);
  assert.ok(numbered.logs.includes('log: Submission (guide) from jordan@example.com: PR #7'), numbered.logs.join('\n'));
});

test('a GitHub call that times out, cannot connect or answers garbage is answered 502 and logged with the call that failed and why', async (t) => {
  let answer;
  const svc = await service(t, { routes: { [`GET ${API}/pulls?`]: () => answer() } });
  const failures = [
    [
      () => {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      },
      /The operation was aborted due to timeout/,
    ],
    [() => new Response('<html>', { status: 200 }), /JSON/],
    // fetch's own message is a bare "fetch failed"; the reason is its cause.
    [
      () => {
        throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED 140.82.112.6:443'), { code: 'ECONNREFUSED' }) });
      },
      /failed: fetch failed: connect ECONNREFUSED 140\.82\.112\.6:443$/,
    ],
  ];
  for (const [respond, reason] of failures) {
    answer = respond;
    for (let i = 0; i < 3; i++) {
      const res = await svc.submit('guide', GUIDE);
      assert.equal(res.status, 502, 'never 429: an upstream failure hands the slot back');
      assert.deepEqual(res.json, { ok: false, error: 'could not record the submission, please try again later' });
    }
    const logged = svc.logs.filter((line) => line.startsWith('error: Submission failed (guide): GitHub GET /repos/owner/site/pulls?'));
    assert.ok(logged.some((line) => / failed: /.test(line) && reason.test(line)), svc.logs.join('\n'));
  }
  assert.equal(svc.made('POST', '/pulls').length, 0);
});

test('labelling is retried once, and a pull request that stays unlabelled is still a success', async (t) => {
  let attempts = 0;
  const svc = await service(t, { routes: { [`POST ${API}/issues/7/labels`]: () => (++attempts === 1 ? json({}, 500) : json([])) } });
  assert.equal((await svc.submit('guide', GUIDE)).status, 200);
  assert.equal(attempts, 2);

  const never = await service(t, { routes: { [`POST ${API}/issues/7/labels`]: () => json({}, 500) } });
  const res = await never.submit('guide', GUIDE);
  assert.equal(res.status, 200);
  assert.equal(never.made('POST', '/labels').length, 2);
  assert.match(JSON.stringify(never.made('POST', DISCORD)[0].body), /label/i, 'the moderators are told the label is missing');
});

test('a Discord outage does not fail a content submission', async (t) => {
  const svc = await service(t, {
    routes: {
      [`POST ${DISCORD}`]: () => {
        throw new Error('socket hang up');
      },
    },
  });
  assert.equal((await svc.submit('guide', GUIDE)).status, 200);
  assert.ok(svc.logs.some((line) => line.includes('Discord notification failed: socket hang up')));
});

test('invalid input is answered 400 and never reaches GitHub', async (t) => {
  const svc = await service(t);
  const invalid = await svc.submit('guide', { ...GUIDE, title: '', category: 'cooking' });
  assert.equal(invalid.status, 400);
  assert.deepEqual(Object.keys(invalid.json), ['ok', 'error', 'errors'], 'every 400 has the same shape');
  assert.equal(invalid.json.ok, false);
  assert.equal(invalid.json.error, 'some fields need fixing');
  assert.ok(invalid.json.errors.length >= 2);

  const notJson = await svc.submit('guide', '{"title":');
  assert.equal(notJson.status, 400);
  assert.deepEqual(notJson.json, { ok: false, error: 'body is not valid JSON', errors: [] });

  for (const body of ['[]', 'null', '"text"', '7']) {
    const res = await svc.submit('guide', body);
    assert.equal(res.status, 400, body);
    assert.deepEqual(res.json, { ok: false, error: 'body must be a JSON object', errors: [] }, body);
  }
  assert.equal((await svc.submit('guide', undefined)).status, 400, 'an empty body is an empty form');
  assert.equal(svc.calls.length, 0);
});

test('routing: methods, kinds, health and unknown paths', async (t) => {
  const svc = await service(t);
  const health = await svc.request('GET', '/healthz');
  assert.equal(health.status, 200);
  assert.deepEqual(health.json, { ok: true });

  for (const method of ['GET', 'PUT', 'DELETE']) {
    const res = await svc.request(method, '/api/submit/guide');
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.allow, 'POST');
  }
  assert.equal((await svc.submit('castle', {})).status, 404);
  assert.equal((await svc.submit('Guide', {})).status, 404, 'kinds are lower case');
  assert.equal((await svc.request('GET', '/api/submit')).status, 404);
  assert.equal((await svc.request('GET', '/')).status, 404);
  // A trailing slash and a query string do not change the route.
  assert.equal((await svc.request('GET', '/healthz/?x=1')).status, 200);
});

test('a request target that does not parse gets 400 and the server keeps answering', async (t) => {
  const svc = await service(t);
  const raw = (target) =>
    new Promise((resolve, reject) => {
      const socket = net.connect(svc.port, '127.0.0.1');
      let text = '';
      socket.on('error', reject);
      socket.on('data', (chunk) => (text += chunk));
      socket.on('end', () => resolve(Number(text.split(' ')[1])));
      socket.write(`POST ${target} HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\ncontent-length: 2\r\n\r\n{}`);
    });
  for (const target of ['//[', '//evil.example/api/submit/guide', '/api/../healthz', '/api//submit/guide', '/api/%2e%2e/healthz', '/api/submit%2fguide', '/api\\submit']) {
    assert.equal(await raw(target), 400, target);
  }
  assert.equal((await svc.request('GET', '/healthz')).status, 200);
  assert.equal(svc.calls.length, 0);
});

test('the origin check refuses other sites and deliberately lets through requests with no Origin header', async (t) => {
  const svc = await service(t);
  for (const origin of ['https://evil.example', 'http://example.test', 'https://example.test.evil.example', 'null']) {
    const res = await svc.submit('guide', GUIDE, { origin });
    assert.equal(res.status, 403, origin);
    assert.deepEqual(res.json, { ok: false, error: 'cross-origin submissions are not accepted' });
  }
  assert.equal(svc.calls.length, 0);
  // Accepted on purpose: curl, scripts and monitors send no Origin, and a
  // browser always does on a cross-site POST. Turnstile still checks every
  // submission, so this is not a way around it.
  const res = await svc.request('POST', '/api/submit/guide', { body: GUIDE });
  assert.equal(res.status, 200);
  const guarded = await service(t, { env: { TURNSTILE_SECRET: 'turnstile-secret' } });
  const unverified = await guarded.request('POST', '/api/submit/guide', { body: GUIDE });
  assert.deepEqual([unverified.status, unverified.json?.error], [400, 'verification failed, please retry'], 'no Origin still needs a Turnstile token');

  // With no SITE_ORIGIN there is nothing to compare against.
  const open = await service(t, { env: { SITE_ORIGIN: '' } });
  assert.equal((await open.submit('guide', GUIDE, { origin: 'https://anywhere.example' })).status, 200);
});

test('each kind needs its own secret: 503 without a GitHub token or a Discord webhook', async (t) => {
  const noToken = await service(t, { env: { GITHUB_TOKEN: '' } });
  assert.equal((await noToken.submit('guide', GUIDE)).status, 503);
  assert.equal((await noToken.submit('host', HOST)).status, 200, 'a host offer only needs Discord');

  const noWebhook = await service(t, { env: { DISCORD_WEBHOOK_URL: '' } });
  assert.equal((await noWebhook.submit('host', HOST)).status, 503);
  const res = await noWebhook.submit('guide', GUIDE);
  assert.equal(res.status, 200, 'a guide only needs GitHub');
  assert.ok(noWebhook.logs.some((line) => line === 'log: Submission (guide) from jordan@example.com: https://github.com/owner/site/pull/7'), 'with no Discord the contact goes to the log');
});

test('a body over the limit is answered 413 before it is read to the end', async (t) => {
  const svc = await service(t);
  const big = JSON.stringify({ ...GUIDE, content: 'x'.repeat(70 * 1024) });
  const res = await svc.submit('guide', big);
  assert.equal(res.status, 413);
  assert.deepEqual(res.json, { ok: false, error: 'payload too large' });
  assert.equal(svc.calls.length, 0);

  // The same body is fine for the one kind that carries photos...
  assert.ok(SPECS.build.maxBodyBytes > Buffer.byteLength(big));
  assert.equal((await svc.submit('build', big)).status, 400, 'read in full, then rejected as an invalid build');

  // ...and a body sent with no Content-Length is still counted.
  const chunked = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: svc.port, method: 'POST', path: '/api/submit/guide', agent: false, headers: { origin: ORIGIN } }, (response) => {
      response.resume();
      response.on('end', () => resolve(response.statusCode));
    });
    req.on('error', reject);
    req.write(big.slice(0, 40 * 1024));
    req.end(big.slice(40 * 1024));
  });
  assert.equal(chunked, 413);

  // An oversized body does not cost the visitor a submission.
  for (let i = 0; i < 6; i++) assert.equal((await svc.submit('guide', big)).status, 413);
  assert.equal((await svc.submit('guide', GUIDE)).status, 200);
});

test('a filled honeypot is answered like a success and nothing is published', async (t) => {
  const svc = await service(t);
  const res = await svc.submit('guide', { ...GUIDE, [HONEYPOT_FIELD]: 'buy pills' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { ok: true });
  assert.equal(svc.calls.length, 0);
  assert.ok(svc.logs.some((line) => /Dropped honeypot submission \(guide\)/.test(line)));

  // Whitespace is what a browser's autofill of nothing looks like.
  assert.equal((await svc.submit('guide', { ...GUIDE, [HONEYPOT_FIELD]: '  ' })).status, 200);
  assert.equal(svc.made('POST', '/pulls').length, 1);
});

test('a host offer goes to Discord only, flagged when the honeypot was filled', async (t) => {
  const svc = await service(t);
  const res = await svc.submit('host', HOST);
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { ok: true });
  assert.deepEqual(svc.calls.map((call) => call.url), [DISCORD], 'nothing is written to GitHub');
  assert.match(JSON.stringify(svc.calls[0].body), /West Ashley/);
  assert.ok(!svc.logs.join('\n').includes('jordan@example.com'), 'the offer stays out of the logs');

  await svc.submit('host', { ...HOST, [HONEYPOT_FIELD]: 'autofilled' });
  assert.equal(svc.calls.length, 2, 'a flagged offer is still delivered: Discord is its only record');
  assert.notDeepEqual(svc.calls[1].body, svc.calls[0].body);

  const down = await service(t, { routes: { [`POST ${DISCORD}`]: () => new Response('nope', { status: 500 }) } });
  for (let i = 0; i < 7; i++) assert.equal((await down.submit('host', HOST)).status, 502, 'an undelivered offer is an error, and is not rate limited');
});

test('rate limit: five accepted submissions per client per kind per hour', async (t) => {
  let clock = 1_000_000;
  const svc = await service(t, { now: () => clock });
  const from = (ip) => ({ 'x-real-ip': ip });

  for (let i = 0; i < 5; i++) assert.equal((await svc.submit('guide', GUIDE, from('203.0.113.9'))).status, 200);
  const limited = await svc.submit('guide', GUIDE, from('203.0.113.9'));
  assert.equal(limited.status, 429);
  assert.deepEqual(limited.json, { ok: false, error: 'too many submissions, try again later' });
  assert.equal(svc.made('POST', '/pulls').length, 5);

  // Another kind and another client each have their own allowance.
  assert.equal((await svc.submit('host', HOST, from('203.0.113.9'))).status, 200);
  assert.equal((await svc.submit('guide', GUIDE, from('203.0.113.10'))).status, 200);

  // Rejected input does not use the allowance up.
  for (let i = 0; i < 8; i++) assert.equal((await svc.submit('guide', { ...GUIDE, title: '' }, from('198.51.100.1'))).status, 400);
  assert.equal((await svc.submit('guide', GUIDE, from('198.51.100.1'))).status, 200);

  // The window slides: an hour later the first client may submit again.
  clock += 60 * 60 * 1000;
  assert.equal((await svc.submit('guide', GUIDE, from('203.0.113.9'))).status, 200);
});

test('the client is the address nginx reports, and an IPv6 client is its /64', async (t) => {
  const svc = await service(t);
  const from = (ip) => ({ 'x-real-ip': ip });
  for (let i = 0; i < 5; i++) assert.equal((await svc.submit('guide', GUIDE, from(`2001:db8:1:2::${i + 1}`))).status, 200);
  assert.equal((await svc.submit('guide', GUIDE, from('2001:db8:1:2:aaaa:bbbb:cccc:dddd'))).status, 429, 'same /64, same client');
  assert.equal((await svc.submit('guide', GUIDE, from('2001:db8:1:3::1'))).status, 200, 'the next /64 is someone else');

  // An IPv4-mapped address is the IPv4 client it stands for.
  for (let i = 0; i < 5; i++) assert.equal((await svc.submit('guide', GUIDE, from('192.0.2.7'))).status, 200);
  assert.equal((await svc.submit('guide', GUIDE, from('::ffff:192.0.2.7'))).status, 429);

  // With no X-Real-IP (a direct local request) the socket address is used.
  for (let i = 0; i < 5; i++) assert.equal((await svc.submit('resource', { title: 'T', description: 'D', category: 'devices', submitterEmail: 'a@example.com' })).status, 200);
  assert.equal((await svc.submit('resource', { title: 'T', description: 'D', category: 'devices', submitterEmail: 'a@example.com' })).status, 429);
});

test('everyone together may open twenty pull requests an hour', async (t) => {
  const svc = await service(t);
  for (let i = 0; i < 20; i++) assert.equal((await svc.submit('guide', GUIDE, { 'x-real-ip': `203.0.113.${i + 1}` })).status, 200);
  const res = await svc.submit('guide', GUIDE, { 'x-real-ip': '203.0.113.99' });
  assert.equal(res.status, 503);
  assert.match(res.json.error, /a lot of submissions/);
  assert.equal(svc.made('POST', '/pulls').length, 20);
  // Host offers publish nothing, so the ceiling does not apply to them.
  assert.equal((await svc.submit('host', HOST, { 'x-real-ip': '203.0.113.99' })).status, 200);
});

test('no more pull requests are opened while the review queue is full', async (t) => {
  const waiting = (count) => [
    ...Array.from({ length: count }, (_, i) => ({ title: `${['Guide', 'Meetup', 'Resource', 'Build'][i % 4]} submission: ${i}` })),
    { title: 'fix: something an editor opened' },
    { title: 'Relay host offer submission: never a pull request' },
  ];
  const full = await service(t, { routes: { [`GET ${API}/pulls?`]: () => json(waiting(25)) } });
  for (let i = 0; i < 7; i++) {
    const res = await full.submit('guide', GUIDE);
    assert.equal(res.status, 503);
    assert.match(res.json.error, /review queue is full/);
  }
  assert.equal(full.made('POST', '/git/refs').length, 0);
  assert.match(full.made('GET', '/pulls?')[0].url, /state=open&base=main&per_page=100$/);

  const room = await service(t, { routes: { [`GET ${API}/pulls?`]: () => json(waiting(24)) } });
  assert.equal((await room.submit('guide', GUIDE)).status, 200);

  // A count that cannot be read refuses the submission rather than let it past.
  const unreadable = await service(t, { routes: { [`GET ${API}/pulls?`]: notFound } });
  assert.equal((await unreadable.submit('guide', GUIDE)).status, 502);
  assert.equal(unreadable.made('POST', '/git/refs').length, 0);
});

test('a submission waiting on its Discord notice is not counted twice toward the queue', async (t) => {
  // GitHub lists every pull request opened so far on top of 23 waiting ones.
  let opened = 0;
  let releaseNotice;
  const noticeHeld = new Promise((resolve) => (releaseNotice = resolve));
  let noticeStarted;
  const started = new Promise((resolve) => (noticeStarted = resolve));
  let notices = 0;
  const svc = await service(t, {
    routes: {
      [`GET ${API}/pulls?`]: () => json(Array.from({ length: 23 + opened }, (_, i) => ({ title: `Guide submission: ${i}` }))),
      [`POST ${API}/pulls`]: () => {
        opened += 1;
        return json({ number: 7, html_url: 'https://github.com/owner/site/pull/7' }, 201);
      },
      [`POST ${DISCORD}`]: async () => {
        if (++notices === 1) {
          noticeStarted();
          await noticeHeld;
        }
        return new Response(null, { status: 204 });
      },
    },
  });
  const first = svc.submit('guide', { ...GUIDE, title: 'Guide 1' }, { 'x-real-ip': '203.0.113.1' });
  // Fails, rather than waits forever, if the first never reaches Discord.
  await Promise.race([
    started,
    first.then((res) => assert.fail(`the first submission finished (${res.status}) before its Discord notice`)),
  ]);
  // The first pull request is listed now (24 waiting), so one place is left.
  const second = await svc.submit('guide', { ...GUIDE, title: 'Guide 2' }, { 'x-real-ip': '203.0.113.2' });
  releaseNotice();
  assert.equal(second.status, 200, JSON.stringify(second.json));
  assert.equal((await first).status, 200);
});

test('a submission that finishes while another reads the queue is still counted', async (t) => {
  // 24 waiting, so one place. The second submission asks for the list while
  // the first is opening its pull request, and GitHub answers with the list
  // as it was then (without the first) only after the first has finished.
  let opened = 0;
  let gets = 0;
  let secondAsked;
  const secondHasAsked = new Promise((resolve) => (secondAsked = resolve));
  let firstFinished;
  const firstDone = new Promise((resolve) => (firstFinished = resolve));
  let firstAtPulls;
  const firstOpening = new Promise((resolve) => (firstAtPulls = resolve));
  const svc = await service(t, {
    routes: {
      [`GET ${API}/pulls?`]: async () => {
        const listed = Array.from({ length: 24 + opened }, (_, i) => ({ title: `Guide submission: ${i}` }));
        if (++gets === 2) {
          secondAsked();
          await bounded(firstDone, 'the first submission to finish');
        }
        return json(listed);
      },
      [`POST ${API}/pulls`]: async () => {
        firstAtPulls();
        await bounded(secondHasAsked, 'the second submission to ask for the queue');
        opened += 1;
        return json({ number: 7, html_url: 'https://github.com/owner/site/pull/7' }, 201);
      },
    },
  });
  const first = svc.submit('guide', { ...GUIDE, title: 'Guide 1' }, { 'x-real-ip': '203.0.113.1' }).then((res) => {
    firstFinished();
    return res;
  });
  // Fails, rather than waits forever, if the first never reaches POST /pulls.
  await Promise.race([
    bounded(firstOpening, 'the first submission to open its pull request'),
    first.then((res) => assert.fail(`the first submission finished (${res.status}) before opening its pull request`)),
  ]);
  const second = await svc.submit('guide', { ...GUIDE, title: 'Guide 2' }, { 'x-real-ip': '203.0.113.2' });
  assert.equal((await first).status, 200);
  assert.equal(second.status, 503, 'the first took the last place');
  assert.equal(svc.made('POST', '/pulls').length, 1);
});

test('a refusal after the hourly slot is taken hands it back, and the visitor their slot', async (t) => {
  // If a refused submission kept its share of the hourly ceiling, twenty
  // refusals would block every content submission for an hour.
  const fullQueue = Array.from({ length: 25 }, (_, i) => ({ title: `Guide submission: ${i}` }));
  let pulls = () => json(fullQueue);
  const svc = await service(t, { routes: { [`GET ${API}/pulls?`]: () => pulls() } });
  const from = (i) => ({ 'x-real-ip': `198.51.100.${i}` });
  for (let i = 0; i < 25; i++) assert.equal((await svc.submit('guide', GUIDE, from(i))).status, 503, 'queue full');
  pulls = notFound;
  for (let i = 0; i < 25; i++) assert.equal((await svc.submit('guide', GUIDE, from(i))).status, 502, 'count unreadable');
  pulls = () => json([]);
  for (let i = 0; i < 20; i++) assert.equal((await svc.submit('guide', GUIDE, from(i))).status, 200, 'the ceiling is untouched');
  // At the ceiling, the refusal hands the visitor's own slot back too.
  for (let i = 0; i < 6; i++) {
    const res = await svc.submit('guide', GUIDE, from(99));
    assert.equal(res.status, 503, 'never 429');
    assert.match(res.json.error, /a lot of submissions/);
  }
});

test('simultaneous submissions cannot take the queue past its limit', async (t) => {
  // Both requests are held at the count until the other has asked too, so
  // each is in flight while the other decides.
  let asked = 0;
  let release;
  const bothAsked = new Promise((resolve) => (release = resolve));
  const svc = await service(t, {
    routes: {
      [`GET ${API}/pulls?`]: async () => {
        if (++asked === 2) release();
        await bounded(bothAsked, 'both submissions to ask for the queue');
        return json(Array.from({ length: 24 }, (_, i) => ({ title: `Guide submission: ${i}` })));
      },
    },
  });
  const results = await Promise.all([1, 2].map((i) => svc.submit('guide', { ...GUIDE, title: `Guide ${i}` }, { 'x-real-ip': `203.0.113.${i}` })));
  assert.ok(svc.made('POST', '/pulls').length <= 1, 'one place was left, so at most one pull request opens');
  assert.ok(results.some((res) => res.status === 503));
});

test('Turnstile: the token is checked with Cloudflare for this site and this form', async (t) => {
  const verdict = { success: true, hostname: 'example.test', action: 'submit-guide' };
  let answer = () => json(verdict);
  const svc = await service(t, { env: { TURNSTILE_SECRET: 'turnstile-secret' }, routes: { [`POST ${SITEVERIFY}`]: () => answer() } });

  const ok = await svc.submit('guide', { ...GUIDE, turnstileToken: 'token-1' }, { 'x-real-ip': '203.0.113.5' });
  assert.equal(ok.status, 200);
  assert.deepEqual(svc.made('POST', SITEVERIFY)[0].body, { secret: 'turnstile-secret', response: 'token-1', remoteip: '203.0.113.5' });
  // Only `turnstileToken` carries the token: the body is JSON, so Cloudflare's
  // form field name is just another unknown field.
  const unnamed = await svc.submit('guide', { ...GUIDE, 'cf-turnstile-response': 'token-2' });
  assert.equal(unnamed.status, 400);
  assert.equal(unnamed.json.error, 'verification failed, please retry');
  assert.equal(svc.made('POST', SITEVERIFY).length, 1, 'a missing token is refused without asking Cloudflare');

  const refusals = [
    ['a failed check', () => json({ success: false, 'error-codes': ['timeout-or-duplicate'] })],
    ['a token for another site', () => json({ ...verdict, hostname: 'evil.example' })],
    ['a token for another form', () => json({ ...verdict, action: 'submit-meetup' })],
  ];
  const pulls = svc.made('POST', '/pulls').length;
  for (const [what, respond] of refusals) {
    answer = respond;
    const res = await svc.submit('guide', { ...GUIDE, turnstileToken: 'token' });
    assert.equal(res.status, 400, what);
    assert.deepEqual(res.json, { ok: false, error: 'verification failed, please retry', errors: [] }, 'the reason is logged, not sent');
  }
  // No token, or one that is not a sane string, is refused without asking Cloudflare.
  const asked = svc.made('POST', SITEVERIFY).length;
  for (const token of [undefined, '', 7, 'x'.repeat(2049)]) {
    assert.equal((await svc.submit('guide', { ...GUIDE, turnstileToken: token })).status, 400);
  }
  assert.equal(svc.made('POST', SITEVERIFY).length, asked);
  assert.equal(svc.made('POST', '/pulls').length, pulls, 'nothing was published for a refused check');
  assert.ok(svc.logs.some((line) => /Turnstile: rejected \(guide\).*hostname mismatch/.test(line)));

  // Cloudflare itself failing is an outage on our side, answered like a
  // GitHub or Discord outage, not as a bad token the visitor should retry.
  const outages = [
    ['an answer that is not JSON', () => new Response('<html>', { status: 200 })],
    ['an error status', () => json({ success: false, 'error-codes': ['internal-error'] }, 500)],
    [
      'an unreachable Cloudflare',
      () => {
        throw new Error('connect ETIMEDOUT');
      },
    ],
  ];
  for (const [what, respond] of outages) {
    answer = respond;
    for (let i = 0; i < 6; i++) {
      const res = await svc.submit('guide', { ...GUIDE, turnstileToken: 'token' }, { 'x-real-ip': '203.0.113.77' });
      assert.equal(res.status, 502, `${what}, and never 429: the slot is handed back`);
      assert.deepEqual(res.json, { ok: false, error: 'could not reach the verification service, please try again later' }, what);
    }
  }
  assert.equal(svc.made('POST', '/pulls').length, pulls, 'nothing was published during an outage');
  assert.ok(svc.logs.some((line) => line.startsWith('error: Turnstile: siteverify request failed')));

  // Host offers are checked the same way, with their own action.
  answer = () => json({ ...verdict, action: 'submit-host' });
  assert.equal((await svc.submit('host', { ...HOST, turnstileToken: 'token' })).status, 200);
});

test('CMS sign-in starts at GitHub with our scope, a fresh state and a matching cookie', async (t) => {
  const svc = await service(t);
  const res = await svc.request('GET', '/api/auth?provider=github&site_id=example.test&scope=repo%20admin:org');
  assert.equal(res.status, 302);
  assert.equal(res.headers['cache-control'], 'no-store');
  const location = new URL(res.headers.location);
  assert.equal(`${location.origin}${location.pathname}`, 'https://github.com/login/oauth/authorize');
  assert.equal(location.searchParams.get('client_id'), 'client-id');
  assert.equal(location.searchParams.get('scope'), 'public_repo', 'never the caller\'s scope');
  assert.equal(location.searchParams.get('redirect_uri'), `${ORIGIN}/api/auth/callback`);
  const state = location.searchParams.get('state');
  assert.match(state, /^[0-9a-f]{32}$/);
  assert.equal(res.headers['set-cookie'][0], `chsmesh_oauth_state=${state}; Path=/api/auth; Max-Age=600; HttpOnly; Secure; SameSite=Lax`);

  const again = await svc.request('GET', '/api/auth');
  assert.notEqual(new URL(again.headers.location).searchParams.get('state'), state);

  assert.equal((await svc.request('GET', '/api/auth?provider=gitlab')).status, 400);
  assert.equal((await svc.request('GET', '/api/auth?site_id=evil.example')).status, 403);
  assert.equal((await svc.request('GET', '/api/auth?site_id=cms.netlify.com')).status, 403, 'the placeholder is only for localhost');
  assert.equal(svc.calls.length, 0);
});

test('CMS sign-in on http://localhost drops Secure and accepts the CMS placeholder site id', async (t) => {
  const svc = await service(t, { env: { SITE_ORIGIN: 'http://localhost:4321', GITHUB_OAUTH_SCOPE: 'repo' } });
  const res = await svc.request('GET', '/api/auth?site_id=cms.netlify.com');
  assert.equal(res.status, 302);
  assert.doesNotMatch(res.headers['set-cookie'][0], /Secure/);
  assert.equal(new URL(res.headers.location).searchParams.get('scope'), 'repo');
});

test('CMS sign-in is off until the origin and both OAuth secrets are set', async (t) => {
  for (const missing of ['SITE_ORIGIN', 'GITHUB_OAUTH_CLIENT_ID', 'GITHUB_OAUTH_CLIENT_SECRET']) {
    const svc = await service(t, { env: { [missing]: '' } });
    assert.equal((await svc.request('GET', '/api/auth')).status, 503, missing);
    assert.equal((await svc.request('GET', '/api/auth/callback?code=a&state=b', { headers: { cookie: 'chsmesh_oauth_state=b' } })).status, 503, missing);
  }
});

/** The data-* attributes of the callback page's script tag, HTML-decoded. */
function handshake(html) {
  const tag = html.match(/<script (.*)><\/script>/)[0];
  const decode = (value) => value.replace(/&lt;/g, '<').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  return Object.fromEntries([...tag.matchAll(/([a-z-]+)="([^"]*)"/g)].map(([, name, value]) => [name, decode(value)]));
}

test('the sign-in callback exchanges the code and hands the token to the CMS window', async (t) => {
  const svc = await service(t, { routes: { [`POST ${TOKEN_URL}`]: () => json({ access_token: 'gho_abc', token_type: 'bearer' }) } });
  const res = await svc.request('GET', '/api/auth/callback?code=the-code&state=s1', { headers: { cookie: 'other=1; chsmesh_oauth_state=s1' } });
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /^text\/html/);
  assert.equal(res.headers['referrer-policy'], 'no-referrer');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['set-cookie'][0], 'chsmesh_oauth_state=; Path=/api/auth; Max-Age=0; HttpOnly; Secure; SameSite=Lax', 'the state is single use');

  assert.deepEqual(svc.calls[0].body, { client_id: 'client-id', client_secret: 'client-secret', code: 'the-code', redirect_uri: `${ORIGIN}/api/auth/callback` });
  const data = handshake(res.text);
  assert.equal(data.src, '/api/auth/callback.js', 'an external script, as the CSP requires');
  assert.equal(data['data-origin'], ORIGIN);
  assert.equal(data['data-provider'], 'github');
  assert.equal(data['data-status'], 'success');
  assert.deepEqual(JSON.parse(data['data-payload']), { provider: 'github', token: 'gho_abc' });
  assert.doesNotMatch(res.text, /<script>|onload=/, 'no inline script');

  const script = await svc.request('GET', '/api/auth/callback.js');
  assert.equal(script.status, 200);
  assert.match(script.headers['content-type'], /^text\/javascript/);
  assert.match(script.text, /window\.opener\.postMessage/);
});

test('the sign-in callback refuses a missing or mismatched state without calling GitHub', async (t) => {
  const svc = await service(t, { routes: { [`POST ${TOKEN_URL}`]: () => json({ access_token: 'gho_abc' }) } });
  const attempts = [
    ['/api/auth/callback?code=c&state=one', 'chsmesh_oauth_state=two'],
    ['/api/auth/callback?code=c&state=one', undefined],
    ['/api/auth/callback?code=c&state=one', 'unrelated=one'],
    ['/api/auth/callback?code=c', 'chsmesh_oauth_state=one'],
    ['/api/auth/callback?state=one', 'chsmesh_oauth_state=one'],
    ['/api/auth/callback?code=c&state=', 'chsmesh_oauth_state='],
  ];
  for (const [target, cookie] of attempts) {
    const res = await svc.request('GET', target, { headers: cookie ? { cookie } : {} });
    assert.equal(res.status, 200, target);
    const data = handshake(res.text);
    assert.equal(data['data-status'], 'error', `${target} with ${cookie}`);
    assert.match(JSON.parse(data['data-payload']).error, /invalid or expired sign-in state/);
    assert.doesNotMatch(res.text, /gho_abc/);
  }
  assert.equal(svc.calls.length, 0);
});

test('the sign-in callback reports what GitHub said, escaped, when no token comes back', async (t) => {
  let answer;
  const svc = await service(t, { routes: { [`POST ${TOKEN_URL}`]: () => answer() } });
  const callback = () => svc.request('GET', '/api/auth/callback?code=the-code-123&state=s', { headers: { cookie: 'chsmesh_oauth_state=s' } });

  answer = () => json({ error: 'bad_verification_code', error_description: 'The code "passed" is <b>incorrect</b> & expired.' });
  let res = await callback();
  assert.doesNotMatch(res.text, /<b>/, 'GitHub\'s text is never markup');
  assert.equal(handshake(res.text)['data-status'], 'error');
  assert.deepEqual(JSON.parse(handshake(res.text)['data-payload']), { error: 'The code "passed" is <b>incorrect</b> & expired.' });

  answer = () => json({ error: 'access_denied' });
  assert.equal(JSON.parse(handshake((await callback()).text)['data-payload']).error, 'access_denied');
  answer = () => json({});
  assert.equal(JSON.parse(handshake((await callback()).text)['data-payload']).error, 'GitHub did not return a token');
  answer = () => new Response('<html>Unicorn!</html>', { status: 502, headers: { 'content-type': 'text/html' } });
  assert.equal(JSON.parse(handshake((await callback()).text)['data-payload']).error, 'token exchange failed: GitHub responded 502', 'an outage keeps its status');
  answer = () => {
    throw new Error('getaddrinfo ENOTFOUND github.com');
  };
  res = await callback();
  assert.equal(res.status, 200);
  assert.match(JSON.parse(handshake(res.text)['data-payload']).error, /token exchange failed: getaddrinfo ENOTFOUND/);

  // Each failure reaches the operator's log too, without the code or a secret.
  assert.ok(svc.logs.includes('warn: CMS sign-in failed: The code "passed" is <b>incorrect</b> & expired.'), svc.logs.join('\n'));
  assert.ok(svc.logs.includes('warn: CMS sign-in failed: access_denied'));
  assert.ok(svc.logs.some((line) => line.startsWith('error: CMS sign-in failed: token exchange failed: getaddrinfo ENOTFOUND')));
  assert.ok(svc.logs.includes('error: CMS sign-in failed: token exchange failed: GitHub responded 502'));
  assert.ok(svc.made('POST', TOKEN_URL).every((call) => call.body.code === 'the-code-123'), 'the code did reach GitHub');
  assert.ok(svc.logs.every((line) => !line.includes('client-secret') && !line.includes('the-code-123')), svc.logs.join('\n'));
});

test('a token response of the wrong shape is a failed sign-in, never a token', async (t) => {
  let answer;
  const svc = await service(t, { routes: { [`POST ${TOKEN_URL}`]: () => answer() } });
  const callback = async () => handshake((await svc.request('GET', '/api/auth/callback?code=c&state=s', { headers: { cookie: 'chsmesh_oauth_state=s' } })).text);
  // JSON null, a list, a number or empty access_token, and error fields that
  // are not text: each is an error page with the generic message.
  for (const body of [null, ['gho_abc'], { access_token: 12345 }, { access_token: '' }, { access_token: { value: 'gho_abc' } }, { error: { code: 1 }, error_description: ['x'] }]) {
    answer = () => json(body);
    const data = await callback();
    assert.equal(data['data-status'], 'error', JSON.stringify(body));
    assert.deepEqual(JSON.parse(data['data-payload']), { error: 'GitHub did not return a token' }, JSON.stringify(body));
  }
  // A text error is still reported when the description is not text.
  answer = () => json({ error: 'access_denied', error_description: 42 });
  assert.deepEqual(JSON.parse((await callback())['data-payload']), { error: 'access_denied' });
});

test('cookies that are not ours cannot break the sign-in callback', async (t) => {
  const svc = await service(t, { routes: { [`POST ${TOKEN_URL}`]: () => json({ access_token: 'gho_abc' }) } });
  // A value that is not valid percent-encoding, one with "=" in it, one with no value.
  const res = await svc.request('GET', '/api/auth/callback?code=c&state=s', { headers: { cookie: 'broken=%E0%A4%A; token=a=b==; flag; chsmesh_oauth_state=s' } });
  assert.equal(res.status, 200);
  assert.equal(handshake(res.text)['data-status'], 'success');
});

test('an unexpected error in a handler is answered 500 and the server keeps running', async (t) => {
  // The rate limiter reads the clock outside any of the handlers' own catch
  // blocks, so a clock that throws reaches the last-resort handler.
  const svc = await service(t, {
    now: () => {
      throw new Error('clock failure');
    },
  });
  const res = await svc.submit('host', HOST);
  assert.equal(res.status, 500);
  assert.deepEqual(res.json, { ok: false, error: 'internal error' });
  assert.equal((await svc.request('GET', '/healthz')).status, 200);
});

test('an upstream failure that is not an Error is still answered 502 and refunds the attempt', async (t) => {
  const svc = await service(t, {
    routes: {
      [`POST ${DISCORD}`]: () => {
        throw null;
      },
    },
  });
  for (let i = 0; i < 6; i++) {
    const res = await svc.submit('host', HOST);
    assert.equal(res.status, 502);
    assert.deepEqual(res.json, { ok: false, error: 'could not record the submission, please try again later' });
  }
});

test('closing the server stops its housekeeping timer', async (t) => {
  const started = t.mock.method(globalThis, 'setInterval');
  const cleared = t.mock.method(globalThis, 'clearInterval');
  const server = createServer(readConfig(CONFIG), { fetch: upstream().fetch, log: { log() {}, warn() {}, error() {} } });
  assert.equal(started.mock.callCount(), 1);
  const timer = started.mock.calls[0].result;
  assert.equal(timer.hasRef(), false, 'the timer alone never keeps the process alive');
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => server.close(resolve));
  assert.deepEqual(cleared.mock.calls.map((call) => call.arguments[0]), [timer]);
});
