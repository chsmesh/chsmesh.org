// GitHub OAuth for the CMS (Decap/Sveltia protocol). The CMS opens /api/auth
// in a popup; the callback page posts the token back to the opener. The
// callback's script is served as a separate file so it satisfies the
// site-wide CSP of script-src 'self' (nginx adds the headers to proxied
// responses too).

import crypto from 'node:crypto';
import { sendJson, sendText, UPSTREAM_TIMEOUT_MS } from './http.mjs';
import { errorDetail, errorMessage, isPlainObject, siteHostname } from './util.mjs';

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

// The callback page's script. It announces itself to the CMS window with
// `authorizing:<provider>`, sent only to SITE_ORIGIN, and replies with the
// sign-in outcome once, to the first answer from that origin carrying the
// same handshake. test/submissions/modules.test.mjs runs it.
export const CALLBACK_JS = `(() => {
  const { origin, provider, status, payload } = document.currentScript.dataset;
  const handshake = \`authorizing:\${provider}\`;
  const message = \`authorization:\${provider}:\${status}:\${payload}\`;
  const receive = (event) => {
    if (event.origin !== origin || event.data !== handshake) return;
    window.removeEventListener('message', receive);
    window.opener.postMessage(message, origin);
  };
  if (!window.opener) {
    document.body.textContent = 'Open this page from the CMS.';
    return;
  }
  window.addEventListener('message', receive);
  window.opener.postMessage(handshake, origin);
})();`;

/**
 * The cookies in a Cookie request header, by name. A pair with no name or no
 * value is skipped.
 * @param {string} [header] a Cookie request header
 * @returns {Record<string, string>}
 */
export function parseCookies(header = '') {
  /** @type {Record<string, string>} */
  const cookies = {};
  for (const part of header.split(';')) {
    // Only the first "=" separates the name: a value may hold more.
    const at = part.indexOf('=');
    if (at === -1) continue;
    const name = part.slice(0, at).trim();
    const value = part.slice(at + 1).trim();
    if (!name || !value) continue;
    // Any cookie set for the site arrives here. One of them not being valid
    // percent-encoding must not fail the sign-in.
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

/**
 * Text made safe for an HTML attribute value or body text: escapes &, " and <.
 * @param {unknown} value
 */
const escapeHtml = (value) => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/**
 * The /api/auth route handlers. The settings are readConfig()'s. A failed
 * token exchange is logged (never the code or a token) as well as shown in
 * the sign-in window.
 *
 * @param {{ siteOrigin: string, clientId: string, clientSecret: string, scope: string,
 *   fetch: typeof globalThis.fetch, log: Pick<Console, 'warn' | 'error'> }} options
 */
export function createOAuthHandlers({ siteOrigin, clientId, clientSecret, scope, fetch, log }) {
  // `Secure` cookies are dropped by browsers over plain http, which would break
  // the OAuth state check when testing against http://localhost.
  const cookieSecure = siteOrigin.startsWith('https://') ? '; Secure' : '';
  const redirectUri = `${siteOrigin}/api/auth/callback`;
  const expectedHost = siteHostname(siteOrigin);
  const ready = () => Boolean(siteOrigin && clientId && clientSecret);

  /**
   * @param {IncomingMessage} _req
   * @param {ServerResponse} res
   * @param {URL} url
   */
  function start(_req, res, url) {
    if (!ready()) return sendJson(res, 503, { ok: false, error: 'CMS sign-in is not configured' });
    const provider = url.searchParams.get('provider') ?? 'github';
    if (provider !== 'github') return sendJson(res, 400, { ok: false, error: 'unsupported provider' });
    // Sveltia sends the page's hostname (no port) as site_id. On localhost it
    // sends "cms.netlify.com" unless the admin page overrides site_domain, so
    // accept that placeholder for a local origin too.
    const siteId = url.searchParams.get('site_id');
    const allowedSiteIds = expectedHost === 'localhost' ? [expectedHost, 'cms.netlify.com'] : [expectedHost];
    if (siteId && !allowedSiteIds.includes(siteId)) {
      return sendJson(res, 403, { ok: false, error: `unknown site ${siteId}; open the CMS at ${siteOrigin}` });
    }

    const state = crypto.randomBytes(16).toString('hex');
    const authorize = new URL(GITHUB_AUTHORIZE_URL);
    authorize.searchParams.set('client_id', clientId);
    // The scope is ours to choose, never the caller's: the CMS needs exactly this.
    authorize.searchParams.set('scope', scope);
    authorize.searchParams.set('state', state);
    authorize.searchParams.set('redirect_uri', redirectUri);

    res.writeHead(302, {
      location: authorize.toString(),
      'cache-control': 'no-store',
      'set-cookie': `${STATE_COOKIE}=${state}; Path=/api/auth; Max-Age=${STATE_MAX_AGE_SECONDS}; HttpOnly${cookieSecure}; SameSite=Lax`,
    });
    res.end();
  }

  /**
   * Swap the code for a token. Resolves `{ status, payload }` for the page.
   * @param {string} code
   * @param {string} provider
   * @returns {Promise<SignIn>}
   */
  async function exchange(code, provider) {
    try {
      const tokenRes = await fetch(GITHUB_TOKEN_URL, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri }),
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      // GitHub answers 200 with a JSON object: access_token on success,
      // error and error_description otherwise. Anything else is no token;
      // another status (an outage, a rate limit page) is reported as such.
      if (!tokenRes.ok) throw new Error(`GitHub responded ${tokenRes.status}`);
      const token = await tokenRes.json();
      /** @type {Record<string, unknown>} */
      const fields = isPlainObject(token) ? token : {};
      if (typeof fields.access_token === 'string' && fields.access_token) return { status: 'success', payload: { provider, token: fields.access_token } };
      const found = [fields.error_description, fields.error].find((value) => typeof value === 'string' && value);
      const reason = typeof found === 'string' ? found : 'GitHub did not return a token';
      // A rotated client secret or a wrong callback URL shows up here.
      log.warn(`CMS sign-in failed: ${reason}`);
      return { status: 'error', payload: { error: reason } };
    } catch (error) {
      const reason = `token exchange failed: ${errorMessage(error)}`;
      // The log gets the cause chain; the sign-in window gets the message.
      log.error(`CMS sign-in failed: token exchange failed: ${errorDetail(error)}`);
      return { status: 'error', payload: { error: reason } };
    }
  }

  /**
   * @param {IncomingMessage} req
   * @param {ServerResponse} res
   * @param {URL} url
   */
  async function callback(req, res, url) {
    if (!ready()) return sendJson(res, 503, { ok: false, error: 'CMS sign-in is not configured' });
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
<body><p>${status === 'success' ? 'Signed in. This window will close.' : `Sign-in failed: ${escapeHtml(payload.error)}`}</p>
<script src="/api/auth/callback.js" data-origin="${escapeHtml(siteOrigin)}" data-provider="${provider}" data-status="${status}" data-payload="${escapeHtml(JSON.stringify(payload))}"></script>
</body></html>`;
    sendText(res, 200, html, 'text/html; charset=utf-8', { 'set-cookie': clearCookie, 'referrer-policy': 'no-referrer' });
  }

  return { start, callback };
}
