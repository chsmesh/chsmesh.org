// GitHub OAuth for the CMS (Decap/Sveltia protocol). The CMS opens /api/auth
// in a popup; the callback page posts the token back to the opener. The
// callback's script is served as a separate file so it satisfies the
// site-wide CSP of script-src 'self' (nginx adds the headers to proxied
// responses too).

import crypto from 'node:crypto';
import { send, sendText, UPSTREAM_TIMEOUT_MS } from './http.mjs';
import { errorMessage, isPlainObject } from './util.mjs';

/** @import { IncomingMessage, ServerResponse } from 'node:http' */

/**
 * The outcome of a sign-in, for the callback page to post to the CMS.
 * @typedef {{ status: 'success', payload: { provider: string, token: string } }
 *   | { status: 'error', payload: { error: string } }} SignIn
 */

const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const STATE_COOKIE = 'chsmesh_oauth_state';
// How long a sign-in may take between /api/auth and the callback.
const STATE_MAX_AGE_SECONDS = 600;

export const CALLBACK_JS = `(function () {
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

/**
 * @param {string} [header] a Cookie request header
 * @returns {Record<string, string>}
 */
export function parseCookies(header = '') {
  return Object.fromEntries(
    header
      .split(';')
      .flatMap((part) => {
        // Only the first "=" separates the name: a value may hold more.
        const at = part.indexOf('=');
        const k = at === -1 ? '' : part.slice(0, at).trim();
        const v = at === -1 ? '' : part.slice(at + 1).trim();
        /** @type {[string, string][]} */
        const pair = k && v ? [[k, v]] : [];
        return pair;
      })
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

/** @param {unknown} value */
const attr = (value) => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/**
 * The /api/auth route handlers. `config` is what readConfig() returns.
 *
 * @param {{ siteOrigin: string, oauthClientId: string, oauthClientSecret: string, oauthScope: string }} config
 * @param {{ fetch: typeof globalThis.fetch }} deps
 */
export function createOAuthHandlers(config, { fetch }) {
  const { siteOrigin, oauthClientId, oauthClientSecret, oauthScope } = config;
  // `Secure` cookies are dropped by browsers over plain http, which would break
  // the OAuth state check when testing against http://localhost.
  const cookieSecure = siteOrigin.startsWith('https://') ? '; Secure' : '';
  const redirectUri = `${siteOrigin}/api/auth/callback`;
  // Read once: server.mjs refuses to start with a SITE_ORIGIN that does not parse.
  const expectedHost = siteOrigin ? new URL(siteOrigin).hostname : '';
  const ready = () => Boolean(siteOrigin && oauthClientId && oauthClientSecret);

  /**
   * @param {IncomingMessage} _req
   * @param {ServerResponse} res
   * @param {URL} url
   */
  function start(_req, res, url) {
    if (!ready()) return send(res, 503, { ok: false, error: 'CMS sign-in is not configured' });
    const provider = url.searchParams.get('provider') ?? 'github';
    if (provider !== 'github') return send(res, 400, { ok: false, error: 'unsupported provider' });
    // Sveltia sends the page's hostname (no port) as site_id. On localhost it
    // sends "cms.netlify.com" unless the admin page overrides site_domain, so
    // accept that placeholder for a local origin too.
    const siteId = url.searchParams.get('site_id');
    const allowedSiteIds = expectedHost === 'localhost' ? [expectedHost, 'cms.netlify.com'] : [expectedHost];
    if (siteId && !allowedSiteIds.includes(siteId)) {
      return send(res, 403, { ok: false, error: `unknown site ${siteId}; open the CMS at ${siteOrigin}` });
    }

    const state = crypto.randomBytes(16).toString('hex');
    const authorize = new URL(GITHUB_AUTHORIZE_URL);
    authorize.searchParams.set('client_id', oauthClientId);
    // The scope is ours to choose, never the caller's: the CMS needs exactly this.
    authorize.searchParams.set('scope', oauthScope);
    authorize.searchParams.set('state', state);
    authorize.searchParams.set('redirect_uri', redirectUri);

    res.writeHead(302, {
      location: authorize.toString(),
      'cache-control': 'no-store',
      'set-cookie': `${STATE_COOKIE}=${state}; Path=/api/auth; Max-Age=${STATE_MAX_AGE_SECONDS}; HttpOnly${cookieSecure}; SameSite=Lax`,
    });
    res.end();
  }

  // Swap the code for a token. Resolves `{ status, payload }` for the page.
  /**
   * @param {string} code
   * @param {string} provider
   * @returns {Promise<SignIn>}
   */
  async function exchange(code, provider) {
    try {
      const tokenRes = await fetch(GITHUB_TOKEN_URL, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ client_id: oauthClientId, client_secret: oauthClientSecret, code, redirect_uri: redirectUri }),
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      // GitHub answers a JSON object: access_token on success, error and
      // error_description otherwise. Anything else is no token.
      const token = await tokenRes.json();
      /** @type {Record<string, unknown>} */
      const fields = isPlainObject(token) ? token : {};
      if (typeof fields.access_token === 'string' && fields.access_token) return { status: 'success', payload: { provider, token: fields.access_token } };
      const reason = [fields.error_description, fields.error].find((value) => typeof value === 'string' && value);
      return { status: 'error', payload: { error: typeof reason === 'string' ? reason : 'GitHub did not return a token' } };
    } catch (error) {
      return { status: 'error', payload: { error: `token exchange failed: ${errorMessage(error)}` } };
    }
  }

  /**
   * @param {IncomingMessage} req
   * @param {ServerResponse} res
   * @param {URL} url
   */
  async function callback(req, res, url) {
    if (!ready()) return send(res, 503, { ok: false, error: 'CMS sign-in is not configured' });
    const provider = 'github';
    const clearCookie = `${STATE_COOKIE}=; Path=/api/auth; Max-Age=0; HttpOnly${cookieSecure}; SameSite=Lax`;
    const state = url.searchParams.get('state');
    const code = url.searchParams.get('code');
    const { [STATE_COOKIE]: expected } = parseCookies(req.headers.cookie);

    /** @type {SignIn} */
    const { status, payload } =
      !code || !state || !expected || state !== expected
        ? { status: 'error', payload: { error: 'invalid or expired sign-in state; close this window and try again' } }
        : await exchange(code, provider);

    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Signing in to CHS Mesh CMS</title></head>
<body><p>${status === 'success' ? 'Signed in. This window will close.' : `Sign-in failed: ${attr(payload.error)}`}</p>
<script src="/api/auth/callback.js" data-origin="${attr(siteOrigin)}" data-provider="${provider}" data-status="${status}" data-payload="${attr(JSON.stringify(payload))}"></script>
</body></html>`;
    sendText(res, 200, html, 'text/html; charset=utf-8', { 'set-cookie': clearCookie, 'referrer-policy': 'no-referrer' });
  }

  return { start, callback };
}
