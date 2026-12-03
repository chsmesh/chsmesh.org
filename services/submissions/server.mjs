// chsmesh.org submissions service.
//
// Two jobs, both same-origin behind nginx (`location ^~ /api/`):
//
//   POST /api/submit/{guide,meetup,resource}
//       Accept the JSON payload the site's SubmissionForm already produces,
//       validate it, write the content file to a new branch, open a pull
//       request, and notify a private Discord channel. Anonymous users never
//       touch GitHub directly; the fine-grained token stays here.
//
//   POST /api/submit/build
//       The same, for the gallery at /builds/, with one to six photos sent
//       base64-encoded in the JSON body. Each is stripped of metadata and
//       committed to the pull request alongside the entry.
//
//   POST /api/submit/host
//       A relay host offer from /relay-sites/. Contact only: validated and
//       forwarded to the private Discord channel, never written to GitHub.
//
//   GET  /api/auth, /api/auth/callback
//       Decap/Sveltia-compatible GitHub OAuth handshake for the CMS at
//       /admin/, so no third-party authenticator is needed.
//
// Runtime: Node 22+, no dependencies. See docs/cms-and-submissions.md.

import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { KINDS, CONTACT_KINDS, SPECS, contactNotice, createRateLimiter, isPlainObject, parseRequestTarget, rateLimitKey, submissionNotice, validate, buildFile, slugify, pullRequestBody, pullRequestLabels, trippedHoneypot, turnstileVerdict, workflowBranch, zonedDate } from './lib.mjs';

// Request body cap for every kind that does not set its own `maxBodyBytes`
// (only `build`, which carries photos). nginx enforces the same two limits.
const MAX_BODY_BYTES = 64 * 1024;
// How much of an oversized body is read and discarded after the 413 has been
// sent, before the connection is dropped.
const OVERSIZE_DRAIN_BYTES = 1024 * 1024;
const RATE_LIMIT = { windowMs: 60 * 60 * 1000, max: 5 }; // accepted submissions per client per kind
// Every content submission is public on GitHub the moment its pull request
// opens, before a moderator has seen it. These two caps bound what a spammer
// with many addresses can put there: a ceiling on pull requests opened per
// hour by everyone together, and a refusal to open more while this many
// submissions are still waiting for review.
const GLOBAL_LIMIT = { windowMs: 60 * 60 * 1000, max: 20 };
const MAX_OPEN_SUBMISSIONS = 25;
// Outbound calls are abandoned after this long, so a stalled upstream cannot
// hold a request (and its body, up to 13 MB) in memory indefinitely. nginx
// gives a build submission 60 s in all.
const UPSTREAM_TIMEOUT_MS = 15_000;

/** The service's settings, read from the environment (or any object like it). */
export function readConfig(source = process.env) {
  const env = (name, fallback = '') => (source[name] ?? fallback).trim();
  return {
    port: Number(env('PORT', '3000')),
    siteOrigin: env('SITE_ORIGIN').replace(/\/$/, ''),
    githubToken: env('GITHUB_TOKEN'),
    githubRepo: env('GITHUB_REPO', 'chsmesh/chsmesh.org'),
    githubBaseBranch: env('GITHUB_BASE_BRANCH', 'main'),
    discordWebhookUrl: env('DISCORD_WEBHOOK_URL'),
    turnstileSecret: env('TURNSTILE_SECRET'),
    oauthClientId: env('GITHUB_OAUTH_CLIENT_ID'),
    oauthClientSecret: env('GITHUB_OAUTH_CLIENT_SECRET'),
    oauthScope: env('GITHUB_OAUTH_SCOPE', 'public_repo'),
  };
}

/** What an operator should know about the settings before the first request. */
export function configWarnings(config) {
  const warnings = [];
  if (!config.siteOrigin) warnings.push('SITE_ORIGIN is unset; cross-origin submissions will not be rejected and OAuth is disabled.');
  if (!config.githubToken) warnings.push('GITHUB_TOKEN is unset; submissions will be rejected with 503.');
  if (!config.discordWebhookUrl) warnings.push('DISCORD_WEBHOOK_URL is unset; relay host offers will be rejected with 503.');
  if (config.githubToken && !config.turnstileSecret) warnings.push('TURNSTILE_SECRET is unset; anyone can open public pull requests with a script. Set it in production.');
  return warnings;
}

/**
 * Build the HTTP server without starting it. `config` is what readConfig()
 * returns. Every outbound call goes through `deps.fetch` and every log line
 * through `deps.log`, so the tests can run the whole service with neither a
 * network nor a noisy console; `deps.now` is the rate limiters' clock.
 *
 * @param {ReturnType<typeof readConfig>} [config]
 * @param {{ fetch?: typeof globalThis.fetch, log?: Pick<Console, 'log' | 'warn' | 'error'>, now?: () => number }} [deps]
 * @returns {http.Server}
 */
export function createServer(config = readConfig(), deps = {}) {
  const fetch = deps.fetch ?? globalThis.fetch;
  const console = deps.log ?? globalThis.console;
  const now = deps.now ?? Date.now;

  const SITE_ORIGIN = config.siteOrigin;
  const GITHUB_TOKEN = config.githubToken;
  const GITHUB_REPO = config.githubRepo;
  const GITHUB_BASE_BRANCH = config.githubBaseBranch;
  const DISCORD_WEBHOOK_URL = config.discordWebhookUrl;
  const TURNSTILE_SECRET = config.turnstileSecret;
  const OAUTH_CLIENT_ID = config.oauthClientId;
  const OAUTH_CLIENT_SECRET = config.oauthClientSecret;
  const OAUTH_SCOPE = config.oauthScope;
  // `Secure` cookies are dropped by browsers over plain http, which would break
  // the OAuth state check when testing against http://localhost.
  const COOKIE_SECURE = SITE_ORIGIN.startsWith('https://') ? '; Secure' : '';

  // ---------------------------------------------------------------------------
  // Helpers

  function send(res, status, body, headers = {}) {
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(status, {
      'content-type': typeof body === 'string' ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(payload),
      ...headers,
    });
    res.end(payload);
  }

  function readJson(req, maxBytes) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size <= maxBytes) {
          chunks.push(chunk);
          return;
        }
        // Over the limit: keep nothing, and answer now. The rest of the body
        // is read and thrown away rather than the socket destroyed, because a
        // connection closed with the upload still arriving is reset, and the
        // client then sees a dropped connection instead of the 413. A sender
        // that carries on regardless is cut off.
        chunks.length = 0;
        reject(Object.assign(new Error('payload too large'), { status: 413 }));
        if (size > maxBytes + OVERSIZE_DRAIN_BYTES) req.destroy();
      });
      req.on('end', () => {
        try {
          resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
        } catch {
          reject(Object.assign(new Error('body is not valid JSON'), { status: 400 }));
        }
      });
      req.on('error', reject);
    });
  }

  function clientIp(req) {
    // nginx sets X-Real-IP; fall back to the socket for direct local testing.
    return req.headers['x-real-ip'] || req.socket.remoteAddress || 'unknown';
  }

  const perClient = createRateLimiter({ ...RATE_LIMIT, now });
  const everyone = createRateLimiter({ ...GLOBAL_LIMIT, now });
  const sweeper = setInterval(() => {
    perClient.sweep();
    everyone.sweep();
  }, RATE_LIMIT.windowMs);
  sweeper.unref();

  async function github(path, { method = 'GET', body } = {}) {
    const res = await fetch(`https://api.github.com${path}`, {
      method,
      headers: {
        authorization: `Bearer ${GITHUB_TOKEN}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'chsmesh-submissions',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (res.status === 404 && method === 'GET') return null;
    if (!res.ok) {
      const text = (await res.text()).slice(0, 300);
      throw Object.assign(new Error(`GitHub ${method} ${path} responded ${res.status}: ${text}`), { status: res.status });
    }
    return res.status === 204 ? null : res.json();
  }

  // Server-side Turnstile check. Returns true when the token is valid (or
  // Turnstile is not configured), false otherwise; the reason is logged, never
  // sent to the client. `kind` must match the `submit-<kind>` action the form
  // renders the widget with (see SubmissionForm.astro).
  async function verifyTurnstile(token, ip, kind) {
    if (!TURNSTILE_SECRET) return true;
    if (typeof token !== 'string' || !token || token.length > 2048) {
      console.log(`Turnstile: missing token (${kind}) from ${ip}`);
      return false;
    }
    let result;
    try {
      const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ secret: TURNSTILE_SECRET, response: token, remoteip: ip }),
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      result = await res.json();
    } catch (error) {
      console.error(`Turnstile: siteverify request failed: ${error.message}`);
      return false;
    }
    const verdict = turnstileVerdict(result, {
      hostname: SITE_ORIGIN ? new URL(SITE_ORIGIN).hostname : '',
      action: `submit-${kind}`,
    });
    if (!verdict.ok) console.log(`Turnstile: rejected (${kind}) from ${ip}: ${verdict.reason}`);
    return verdict.ok;
  }

  async function notifyDiscord({ kind, title, email, prUrl, labelled }) {
    if (!DISCORD_WEBHOOK_URL) return false;
    const res = await fetch(DISCORD_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(submissionNotice({ kind, title, email, prUrl, labelled })),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (!res.ok) console.error(`Discord webhook responded ${res.status}`);
    return res.ok;
  }

  // Contact-only kinds have no pull request to fall back on: the Discord
  // message is the only record, so a failed delivery must fail the request.
  async function notifyContact(kind, data, { suspect = false } = {}) {
    const res = await fetch(DISCORD_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(contactNotice(kind, data, { suspect })),
      // Answer 502 ourselves rather than let nginx time out on a request
      // Discord may still complete, which invites a duplicate retry.
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Discord webhook responded ${res.status}`);
  }

  // ---------------------------------------------------------------------------
  // Submissions

  // Write the entry and its attachments (photos) to `branch` as one commit on
  // top of `baseSha`, through the Git data API: the contents API takes one file
  // per commit and would leave a half-written entry if a later upload failed.
  async function commitWithAttachments(branch, baseSha, file, message) {
    const repo = `/repos/${GITHUB_REPO}`;
    const [baseCommit, ...blobs] = await Promise.all([
      github(`${repo}/git/commits/${baseSha}`),
      ...file.attachments.map((attachment) =>
        github(`${repo}/git/blobs`, { method: 'POST', body: { content: attachment.bytes.toString('base64'), encoding: 'base64' } })
      ),
    ]);
    if (!baseCommit) throw new Error(`base commit ${baseSha} not found`);
    const tree = await github(`${repo}/git/trees`, {
      method: 'POST',
      body: {
        base_tree: baseCommit.tree.sha,
        tree: [
          { path: file.path, mode: '100644', type: 'blob', content: file.content },
          ...file.attachments.map((attachment, index) => ({ path: attachment.path, mode: '100644', type: 'blob', sha: blobs[index].sha })),
        ],
      },
    });
    const commit = await github(`${repo}/git/commits`, { method: 'POST', body: { message, tree: tree.sha, parents: [baseSha] } });
    await github(`${repo}/git/refs/heads/${branch}`, { method: 'PATCH', body: { sha: commit.sha } });
  }

  // How many public submissions are waiting for review. Read from GitHub so the
  // figure survives a restart, and recognised by the title this service gives
  // its pull requests rather than by label: labelling can fail, and an
  // unlabelled submission is still public. A count that cannot be read throws,
  // so the submission is refused rather than let past the cap.
  const SUBMISSION_TITLE_RE = new RegExp(`^(${KINDS.map((kind) => SPECS[kind].label).join('|')}) submission: `);
  async function openSubmissionCount() {
    const open = await github(`/repos/${GITHUB_REPO}/pulls?state=open&base=${encodeURIComponent(GITHUB_BASE_BRANCH)}&per_page=100`);
    if (!Array.isArray(open)) throw new Error('could not list open pull requests');
    return open.filter((pr) => SUBMISSION_TITLE_RE.test(pr.title ?? '')).length;
  }
  // Pull requests being opened right now. They are not in GitHub's list yet, so
  // simultaneous submissions count each other toward the cap.
  let opening = 0;

  async function openPullRequest(kind, data, notes = []) {
    const today = zonedDate();
    const shortId = crypto.randomBytes(3).toString('hex');
    let slug = slugify(data.name ?? data.title);

    // The CMS ties a branch to its entry by slug, so the slug must be free both
    // on the base branch and among open workflow branches (another pending
    // submission or CMS draft with the same title).
    const probe = buildFile(kind, data, { slug, today });
    // Photos are named after the slug too. The commit would silently replace a
    // file already at one of those paths (an editor's upload, say), so a taken
    // photo name moves the slug the same way a taken entry name does.
    // Each path is asked for by name (at most six): a directory listing stops
    // at 1000 entries and would miss a collision in a large gallery.
    const [existingFile, existingBranch, base, ...existingPhotos] = await Promise.all([
      github(`/repos/${GITHUB_REPO}/contents/${probe.path}?ref=${encodeURIComponent(GITHUB_BASE_BRANCH)}`),
      github(`/repos/${GITHUB_REPO}/git/ref/heads/${workflowBranch(kind, slug)}`),
      github(`/repos/${GITHUB_REPO}/git/ref/heads/${encodeURIComponent(GITHUB_BASE_BRANCH)}`),
      ...(probe.attachments ?? []).map((attachment) =>
        github(`/repos/${GITHUB_REPO}/contents/${attachment.path}?ref=${encodeURIComponent(GITHUB_BASE_BRANCH)}`)
      ),
    ]);
    if (!base) throw new Error(`base branch ${GITHUB_BASE_BRANCH} not found`);
    if (existingFile || existingBranch || existingPhotos.some(Boolean)) slug = `${slug}-${shortId}`;

    const createBranch = (name) =>
      github(`/repos/${GITHUB_REPO}/git/refs`, { method: 'POST', body: { ref: `refs/heads/${name}`, sha: base.object.sha } });
    try {
      await createBranch(workflowBranch(kind, slug));
    } catch (error) {
      // 422: a simultaneous submission with the same title took the slug
      // between the probe and now.
      if (error.status !== 422 || slug.endsWith(`-${shortId}`)) throw error;
      slug = `${slug}-${shortId}`;
      await createBranch(workflowBranch(kind, slug));
    }

    const file = buildFile(kind, data, { slug, today });
    const branch = workflowBranch(kind, slug);

    let pr;
    try {
      const message = `content(${SPECS[kind].collection}): add ${slug} from public submission`;
      if (file.attachments?.length) {
        await commitWithAttachments(branch, base.object.sha, file, message);
      } else {
        await github(`/repos/${GITHUB_REPO}/contents/${file.path}`, {
          method: 'PUT',
          body: { message, content: Buffer.from(file.content, 'utf8').toString('base64'), branch },
        });
      }
      pr = await github(`/repos/${GITHUB_REPO}/pulls`, {
        method: 'POST',
        body: {
          title: `${SPECS[kind].label} submission: ${file.title}`.slice(0, 250),
          head: branch,
          base: GITHUB_BASE_BRANCH,
          body: pullRequestBody(kind, data, { path: file.path, hasContact: Boolean(DISCORD_WEBHOOK_URL), notes }),
        },
      });
    } catch (error) {
      // Don't leave a branch without a pull request in the CMS's namespace; it
      // would reserve the slug and could collide with an editor's draft.
      await github(`/repos/${GITHUB_REPO}/git/refs/heads/${branch}`, { method: 'DELETE' }).catch((cleanup) =>
        console.error(`Could not delete orphaned branch ${branch}: ${cleanup.message}`)
      );
      throw error;
    }

    // The status label is what puts the entry in the CMS Workflow view, so one
    // transient failure is worth a retry.
    let labelled = false;
    for (let attempt = 1; attempt <= 2 && !labelled; attempt++) {
      try {
        await github(`/repos/${GITHUB_REPO}/issues/${pr.number}/labels`, { method: 'POST', body: { labels: pullRequestLabels(kind) } });
        labelled = true;
      } catch (error) {
        console.error(`Could not label PR #${pr.number} (attempt ${attempt}); it will not appear in the CMS Workflow view: ${error.message}`);
      }
    }
    return { url: pr.html_url, number: pr.number, title: file.title, labelled };
  }

  async function handleSubmit(req, res, kind) {
    const contactOnly = CONTACT_KINDS.includes(kind);
    if (!contactOnly && !KINDS.includes(kind)) return send(res, 404, { ok: false, error: 'unknown submission kind' });
    if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'method not allowed' }, { allow: 'POST' });

    const origin = req.headers.origin;
    if (SITE_ORIGIN && origin && origin !== SITE_ORIGIN) return send(res, 403, { ok: false, error: 'cross-origin submissions are not accepted' });
    if (contactOnly ? !DISCORD_WEBHOOK_URL : !GITHUB_TOKEN) return send(res, 503, { ok: false, error: 'submissions are temporarily unavailable' });

    const ip = clientIp(req);
    const limitKey = `${kind}:${rateLimitKey(ip)}`;
    // The slot is taken before anything is awaited, so simultaneous requests
    // cannot all see room, and handed back if the submission is not accepted:
    // a typo, a failed check or an outage on our side does not cost a real
    // visitor one of their submissions. nginx bounds the attempts.
    const refundClient = perClient.take(limitKey);
    if (!refundClient) return send(res, 429, { ok: false, error: 'too many submissions, try again later' });
    const refuse = (status, body) => {
      refundClient();
      return send(res, status, body);
    };

    let payload;
    try {
      payload = await readJson(req, SPECS[kind].maxBodyBytes ?? MAX_BODY_BYTES);
    } catch (error) {
      return refuse(error.status ?? 400, { ok: false, error: error.message });
    }

    if (!isPlainObject(payload)) return refuse(400, { ok: false, errors: ['body must be a JSON object'] });

    // Honeypot: the real form never fills the trap field (HONEYPOT_FIELD in
    // lib.mjs); bots do. Pretend success.
    // A contact-only offer has no other record and its form is all identity
    // fields a browser may autofill, so it is delivered flagged instead.
    const honeypot = trippedHoneypot(payload);
    if (honeypot && !contactOnly) {
      console.log(`Dropped honeypot submission (${kind}) from ${ip}`);
      return send(res, 200, { ok: true });
    }
    // The form sends the widget token as `turnstileToken`; accept Cloudflare's
    // default field name too for anyone posting the raw form encoding.
    if (!(await verifyTurnstile(payload.turnstileToken ?? payload['cf-turnstile-response'], ip, kind))) {
      return refuse(400, { ok: false, error: 'verification failed, please retry' });
    }

    const { ok, errors, notes, data } = validate(kind, payload);
    if (!ok) return refuse(400, { ok: false, errors });

    if (contactOnly) {
      try {
        await notifyContact(kind, data, { suspect: honeypot });
        // The offer's details stay out of the logs; Discord has them.
        console.log(`Forwarded ${kind} offer to the moderators' channel`);
        return send(res, 200, { ok: true });
      } catch (error) {
        console.error(`Could not forward ${kind} offer: ${error.message}`);
        return refuse(502, { ok: false, error: 'could not record the submission, please try again later' });
      }
    }

    const refundGlobal = everyone.take('pr');
    if (!refundGlobal) {
      console.warn(`Refused ${kind} submission: ${GLOBAL_LIMIT.max} pull requests already opened this hour`);
      return refuse(503, { ok: false, error: 'we are receiving a lot of submissions right now, please try again later' });
    }
    opening += 1;
    let opened = false;
    try {
      if ((await openSubmissionCount()) + opening - 1 >= MAX_OPEN_SUBMISSIONS) {
        console.warn(`Refused ${kind} submission: ${MAX_OPEN_SUBMISSIONS} submissions are already waiting for review`);
        return send(res, 503, { ok: false, error: 'our review queue is full right now, please try again in a few days' });
      }
      const pr = await openPullRequest(kind, data, notes);
      opened = true;
      const notified = await notifyDiscord({ kind, title: pr.title, email: data.submitterEmail, prUrl: pr.url, labelled: pr.labelled }).catch((error) => {
        console.error(`Discord notification failed: ${error.message}`);
        return false;
      });
      if (!notified) console.log(`Submission PR #${pr.number} (${kind}) from ${data.submitterEmail}`);
      return send(res, 200, { ok: true, pullRequest: pr.url });
    } catch (error) {
      console.error(`Submission failed (${kind}): ${error.message}`);
      if (!res.headersSent) send(res, 502, { ok: false, error: 'could not record the submission, please try again later' });
    } finally {
      opening -= 1;
      // Nothing was published: neither the visitor nor the hourly total pays.
      if (!opened) {
        refundClient();
        refundGlobal();
      }
    }
  }

  // ---------------------------------------------------------------------------
  // GitHub OAuth for the CMS (Decap/Sveltia protocol). The CMS opens
  // /api/auth in a popup; the callback page posts the token back to the opener.
  // The callback's script is served as a separate file so it satisfies the
  // site-wide CSP of script-src 'self' (nginx adds the headers to proxied
  // responses too).

  const CALLBACK_JS = `(function () {
  var el = document.currentScript;
  var origin = el.dataset.origin, provider = el.dataset.provider;
  var message = 'authorization:' + provider + ':' + el.dataset.status + ':' + el.dataset.payload;
  function receive(event) {
    if (event.origin !== origin || event.data !== 'authorizing:' + provider) return;
    window.removeEventListener('message', receive);
    window.opener.postMessage(message, event.origin);
  }
  if (!window.opener) { document.body.textContent = 'Open this page from the CMS.'; return; }
  window.addEventListener('message', receive);
  window.opener.postMessage('authorizing:' + provider, origin);
})();`;

  function parseCookies(header = '') {
    return Object.fromEntries(
      header
        .split(';')
        .map((part) => {
          // Only the first "=" separates the name: a value may hold more.
          const at = part.indexOf('=');
          return at === -1 ? [] : [part.slice(0, at).trim(), part.slice(at + 1).trim()];
        })
        .filter(([k, v]) => k && v)
        .map(([k, v]) => {
          // Any cookie set for the site arrives here. One of them not being
          // valid percent-encoding must not fail the sign-in.
          try {
            return [k, decodeURIComponent(v)];
          } catch {
            return [k, v];
          }
        })
    );
  }

  function oauthReady() {
    return Boolean(SITE_ORIGIN && OAUTH_CLIENT_ID && OAUTH_CLIENT_SECRET);
  }

  function handleAuthStart(_req, res, url) {
    if (!oauthReady()) return send(res, 503, { ok: false, error: 'CMS sign-in is not configured' });
    const provider = url.searchParams.get('provider') ?? 'github';
    if (provider !== 'github') return send(res, 400, { ok: false, error: 'unsupported provider' });
    // Sveltia sends the page's hostname (no port) as site_id. On localhost it
    // sends "cms.netlify.com" unless the admin page overrides site_domain, so
    // accept that placeholder for a local origin too.
    const siteId = url.searchParams.get('site_id');
    const expectedHost = new URL(SITE_ORIGIN).hostname;
    const allowedSiteIds = expectedHost === 'localhost' ? [expectedHost, 'cms.netlify.com'] : [expectedHost];
    if (siteId && !allowedSiteIds.includes(siteId)) {
      return send(res, 403, { ok: false, error: `unknown site ${siteId}; open the CMS at ${SITE_ORIGIN}` });
    }

    const state = crypto.randomBytes(16).toString('hex');
    const authorize = new URL('https://github.com/login/oauth/authorize');
    authorize.searchParams.set('client_id', OAUTH_CLIENT_ID);
    // The scope is ours to choose, never the caller's: the CMS needs exactly this.
    authorize.searchParams.set('scope', OAUTH_SCOPE);
    authorize.searchParams.set('state', state);
    authorize.searchParams.set('redirect_uri', `${SITE_ORIGIN}/api/auth/callback`);

    res.writeHead(302, {
      location: authorize.toString(),
      'cache-control': 'no-store',
      'set-cookie': `chsmesh_oauth_state=${state}; Path=/api/auth; Max-Age=600; HttpOnly${COOKIE_SECURE}; SameSite=Lax`,
    });
    res.end();
  }

  async function handleAuthCallback(req, res, url) {
    if (!oauthReady()) return send(res, 503, { ok: false, error: 'CMS sign-in is not configured' });
    const provider = 'github';
    const clearCookie = `chsmesh_oauth_state=; Path=/api/auth; Max-Age=0; HttpOnly${COOKIE_SECURE}; SameSite=Lax`;
    const state = url.searchParams.get('state');
    const code = url.searchParams.get('code');
    const { chsmesh_oauth_state: expected } = parseCookies(req.headers.cookie);

    let status = 'error';
    let payload = { error: 'sign-in failed' };
    if (!code || !state || !expected || state !== expected) {
      payload = { error: 'invalid or expired sign-in state; close this window and try again' };
    } else {
      try {
        const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify({
            client_id: OAUTH_CLIENT_ID,
            client_secret: OAUTH_CLIENT_SECRET,
            code,
            redirect_uri: `${SITE_ORIGIN}/api/auth/callback`,
          }),
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        });
        const token = await tokenRes.json();
        if (token.access_token) {
          status = 'success';
          payload = { provider, token: token.access_token };
        } else {
          payload = { error: token.error_description || token.error || 'GitHub did not return a token' };
        }
      } catch (error) {
        payload = { error: `token exchange failed: ${error.message}` };
      }
    }

    const attr = (value) => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Signing in to CHS Mesh CMS</title></head>
<body><p>${status === 'success' ? 'Signed in. This window will close.' : `Sign-in failed: ${attr(payload.error)}`}</p>
<script src="/api/auth/callback.js" data-origin="${attr(SITE_ORIGIN)}" data-provider="${provider}" data-status="${status}" data-payload="${attr(JSON.stringify(payload))}"></script>
</body></html>`;
    send(res, 200, html, { 'set-cookie': clearCookie, 'referrer-policy': 'no-referrer' });
  }

  // ---------------------------------------------------------------------------
  // Router

  const server = http.createServer(async (req, res) => {
    // A target that does not parse must be answered, not thrown: an exception
    // here is outside the try below and would take the whole process down.
    const target = parseRequestTarget(req.url);
    if (!target) return send(res, 400, { ok: false, error: 'bad request' });
    const { url, path } = target;
    try {
      if (path === '/healthz') return send(res, 200, { ok: true });
      if (path === '/api/auth') return handleAuthStart(req, res, url);
      if (path === '/api/auth/callback') return await handleAuthCallback(req, res, url);
      if (path === '/api/auth/callback.js') {
        return send(res, 200, CALLBACK_JS, { 'content-type': 'text/javascript; charset=utf-8' });
      }
      const submit = path.match(/^\/api\/submit\/([a-z]+)$/);
      if (submit) return await handleSubmit(req, res, submit[1]);
      return send(res, 404, { ok: false, error: 'not found' });
    } catch (error) {
      console.error(`Unhandled error for ${req.method} ${path}: ${error.stack || error.message}`);
      if (!res.headersSent) send(res, 500, { ok: false, error: 'internal error' });
    }
  });

  server.on('close', () => clearInterval(sweeper));
  return server;
}

/** Start the service the way the container does: settings from the environment. */
export function start() {
  const config = readConfig();
  for (const warning of configWarnings(config)) console.warn(warning);
  const server = createServer(config);
  server.listen(config.port, () => console.log(`submissions service listening on :${config.port} for ${config.siteOrigin || '(any origin)'}`));

  // Last line of defence: log and keep serving rather than exit on a promise
  // nobody awaited. Every handler above already catches its own errors.
  process.on('unhandledRejection', (reason) => {
    console.error(`Unhandled rejection: ${reason?.stack || reason}`);
  });

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => server.close(() => process.exit(0)));
  }
  return server;
}

// Only when run as `node server.mjs`, not when a test imports this file.
function isMain() {
  try {
    return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}
if (isMain()) start();
