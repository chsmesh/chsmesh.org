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
import { fileURLToPath } from 'node:url';
import { parseRequestTarget, sendJson, sendText } from './http.mjs';
import { createGitHubClient } from './github.mjs';
import { createDiscordNotifier } from './discord.mjs';
import { createTurnstileVerifier } from './turnstile.mjs';
import { createSubmitHandler } from './submit.mjs';
import { CONTENT_KINDS } from './specs.mjs';
import { CALLBACK_JS, createOAuthHandlers } from './oauth.mjs';
import { errorStack } from './util.mjs';

/**
 * The service's settings, read from the environment (or any object like it).
 * @param {Record<string, string | undefined>} [source]
 */
export function readConfig(source = process.env) {
  /**
   * A variable that is unset or blank (`PORT=` in a compose file) gets the
   * fallback, as configWarnings() and configErrors() treat it as unset.
   * @param {string} name
   * @param {string} [fallback]
   */
  const env = (name, fallback = '') => (source[name] ?? '').trim() || fallback;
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

/**
 * What an operator should know about the settings before the first request.
 * @param {ReturnType<typeof readConfig>} config
 * @returns {string[]}
 */
export function configWarnings(config) {
  const warnings = [];
  if (!config.siteOrigin) warnings.push('SITE_ORIGIN is unset; cross-origin submissions will not be rejected and OAuth is disabled.');
  if (!config.githubToken) warnings.push(`GITHUB_TOKEN is unset; ${CONTENT_KINDS.join(', ')} submissions will be rejected with 503.`);
  if (!config.discordWebhookUrl) warnings.push('DISCORD_WEBHOOK_URL is unset; relay host offers will be rejected with 503.');
  return warnings;
}

/**
 * Is `value` an http(s) origin, such as https://chsmesh.org?
 * @param {string} value
 */
function isOrigin(value) {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value;
  } catch {
    return false;
  }
}

/**
 * Settings the service refuses to start without. A SITE_ORIGIN that is set
 * must be an origin: the Turnstile and sign-in checks read its hostname. A
 * GITHUB_TOKEN lets the service open real pull requests, and a
 * DISCORD_WEBHOOK_URL lets it post relay host offers to the moderators'
 * channel, so with either set it must not run without the protections in
 * front of them: Turnstile (else anyone can open pull requests or flood the
 * channel with a script) and the origin check (else another site's form
 * can post here; it does not stop a script, which sends no Origin). With
 * neither (local development) nothing else is required.
 * @param {{ githubToken?: string | null, discordWebhookUrl?: string | null, turnstileSecret?: string | null, siteOrigin?: string | null }} config
 * @returns {string[]}
 */
export function configErrors(config) {
  if (config.siteOrigin && !isOrigin(config.siteOrigin)) {
    return [`SITE_ORIGIN must be an origin such as https://chsmesh.org, not ${JSON.stringify(config.siteOrigin)}.`];
  }
  /** @type {{ name: string, does: string }[]} */
  const triggers = [];
  if (config.githubToken) triggers.push({ name: 'GITHUB_TOKEN', does: 'this service can open real pull requests' });
  if (config.discordWebhookUrl) triggers.push({ name: 'DISCORD_WEBHOOK_URL', does: "relay host offers are posted to the moderators' Discord channel" });
  if (!triggers.length) return [];
  const missing = [];
  if (!config.turnstileSecret) missing.push('TURNSTILE_SECRET');
  if (!config.siteOrigin) missing.push('SITE_ORIGIN');
  if (!missing.length) return [];
  const names = missing.join(' and ');
  const unset = `${names} ${missing.length > 1 ? 'are' : 'is'} unset`;
  return triggers.map(({ name, does }) => `${name} is set, so ${does}, but ${unset}. Set ${names}, or unset ${name} for local development.`);
}

/**
 * Build the HTTP server without starting it. `config` is what readConfig()
 * returns. Every outbound call goes through `deps.fetch` and every log line
 * through `deps.log`, so the tests can run the whole service with neither a
 * network nor a noisy console; `deps.now` is the clock (rate limits, entry dates).
 *
 * @param {ReturnType<typeof readConfig>} [config]
 * @param {{ fetch?: typeof globalThis.fetch, log?: Pick<Console, 'log' | 'warn' | 'error'>, now?: () => number }} [deps]
 * @returns {http.Server}
 */
export function createServer(config = readConfig(), deps = {}) {
  const fetch = deps.fetch ?? globalThis.fetch;
  const log = deps.log ?? globalThis.console;
  const now = deps.now ?? Date.now;

  const github = createGitHubClient({
    token: config.githubToken,
    repo: config.githubRepo,
    baseBranch: config.githubBaseBranch,
    fetch,
    log,
    now,
  });
  const discord = createDiscordNotifier({ webhookUrl: config.discordWebhookUrl, fetch, log });
  const verifyTurnstile = createTurnstileVerifier({ secret: config.turnstileSecret, siteOrigin: config.siteOrigin, fetch, log });
  const submit = createSubmitHandler({
    siteOrigin: config.siteOrigin,
    github,
    discord,
    verifyTurnstile,
    log,
    now,
  });
  const oauth = createOAuthHandlers({
    siteOrigin: config.siteOrigin,
    clientId: config.oauthClientId,
    clientSecret: config.oauthClientSecret,
    scope: config.oauthScope,
    fetch,
    log,
  });

  const server = http.createServer(async (req, res) => {
    // A target that does not parse must be answered, not thrown: an exception
    // here is outside the try below and would take the whole process down.
    const target = parseRequestTarget(req.url);
    if (!target) return sendJson(res, 400, { ok: false, error: 'bad request' });
    const { url, path } = target;
    try {
      if (path === '/healthz') return sendJson(res, 200, { ok: true });
      if (path === '/api/auth') return oauth.start(req, res, url);
      if (path === '/api/auth/callback') return await oauth.callback(req, res, url);
      if (path === '/api/auth/callback.js') return sendText(res, 200, CALLBACK_JS, 'text/javascript; charset=utf-8');
      const submitPath = path.match(/^\/api\/submit\/([a-z]+)$/);
      if (submitPath) return await submit.handle(req, res, submitPath[1]);
      return sendJson(res, 404, { ok: false, error: 'not found' });
    } catch (error) {
      // Last resort for a handler bug: logged for the operator, and the
      // client still gets an answer.
      log.error(`Unhandled error for ${req.method} ${path}: ${errorStack(error)}`);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'internal error' });
    }
  });

  server.on('close', () => submit.stop());
  return server;
}

/** Start the service the way the container does: settings from the environment. */
function start() {
  const config = readConfig();
  const errors = configErrors(config);
  if (errors.length) {
    for (const error of errors) console.error(`Refusing to start: ${error}`);
    process.exit(1);
  }
  for (const warning of configWarnings(config)) console.warn(warning);
  const server = createServer(config);
  server.listen(config.port, () => console.log(`submissions service listening on :${config.port} for ${config.siteOrigin || '(any origin)'}`));

  // Last line of defence: log and keep serving rather than exit on a promise
  // nobody awaited. Every handler above already catches its own errors.
  process.on('unhandledRejection', (reason) => {
    console.error(`Unhandled rejection: ${errorStack(reason)}`);
  });

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => server.close(() => process.exit(0)));
  }
  return server;
}

// Only when run as `node server.mjs`, not when a test imports this file.
function isMain() {
  try {
    const script = process.argv[1];
    return !!script && fs.realpathSync(script) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}
if (isMain()) start();
