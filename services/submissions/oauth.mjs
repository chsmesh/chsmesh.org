// GitHub OAuth for the CMS (Decap/Sveltia protocol). The CMS opens /api/auth
// in a popup; the callback page posts the token back to the opener. The
// callback's script is served as a separate file so it satisfies the
// site-wide CSP of script-src 'self' (nginx adds the headers to proxied
// responses too).

import crypto from 'node:crypto';
import { send, UPSTREAM_TIMEOUT_MS } from './http.mjs';

export const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
export const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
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

export function parseCookies(header = '') {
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
  const ready = () => Boolean(siteOrigin && oauthClientId && oauthClientSecret);

  function start(_req, res, url) {
    if (!ready()) return send(res, 503, { ok: false, error: 'CMS sign-in is not configured' });
    const provider = url.searchParams.get('provider') ?? 'github';
    if (provider !== 'github') return send(res, 400, { ok: false, error: 'unsupported provider' });
    // Sveltia sends the page's hostname (no port) as site_id. On localhost it
    // sends "cms.netlify.com" unless the admin page overrides site_domain, so
    // accept that placeholder for a local origin too.
    const siteId = url.searchParams.get('site_id');
    const expectedHost = new URL(siteOrigin).hostname;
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
  async function exchange(code, provider) {
    try {
      const tokenRes = await fetch(GITHUB_TOKEN_URL, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ client_id: oauthClientId, client_secret: oauthClientSecret, code, redirect_uri: redirectUri }),
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      const token = await tokenRes.json();
      if (token.access_token) return { status: 'success', payload: { provider, token: token.access_token } };
      return { status: 'error', payload: { error: token.error_description || token.error || 'GitHub did not return a token' } };
    } catch (error) {
      return { status: 'error', payload: { error: `token exchange failed: ${error.message}` } };
    }
  }

  async function callback(req, res, url) {
    if (!ready()) return send(res, 503, { ok: false, error: 'CMS sign-in is not configured' });
    const provider = 'github';
    const clearCookie = `${STATE_COOKIE}=; Path=/api/auth; Max-Age=0; HttpOnly${cookieSecure}; SameSite=Lax`;
    const state = url.searchParams.get('state');
    const code = url.searchParams.get('code');
    const { [STATE_COOKIE]: expected } = parseCookies(req.headers.cookie);

    const { status, payload } =
      !code || !state || !expected || state !== expected
        ? { status: 'error', payload: { error: 'invalid or expired sign-in state; close this window and try again' } }
        : await exchange(code, provider);

    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Signing in to CHS Mesh CMS</title></head>
<body><p>${status === 'success' ? 'Signed in. This window will close.' : `Sign-in failed: ${attr(payload.error)}`}</p>
<script src="/api/auth/callback.js" data-origin="${attr(siteOrigin)}" data-provider="${provider}" data-status="${status}" data-payload="${attr(JSON.stringify(payload))}"></script>
</body></html>`;
    send(res, 200, html, { 'set-cookie': clearCookie, 'referrer-policy': 'no-referrer' });
  }

  return { start, callback };
}
