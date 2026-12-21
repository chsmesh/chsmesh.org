// Cloudflare Turnstile: the server-side token check. turnstileVerdict() is
// pure; createTurnstileVerifier() calls siteverify through an injected fetch.

import { errorMessage, isPlainObject } from './util.mjs';
import { UPSTREAM_TIMEOUT_MS } from './http.mjs';

export const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
// Cloudflare documents a token as at most 2048 characters.
const TOKEN_MAX_LENGTH = 2048;

// Interpret a Cloudflare Turnstile siteverify response. `success` alone is
// not enough: the token must have been minted for this site's hostname and
// for the expected form action, otherwise a token harvested on another page
// (or another site sharing the key) could be replayed here.
// https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
/**
 * @param {unknown} result
 * @param {{ hostname: string, action: string }} expected
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function turnstileVerdict(result, { hostname, action }) {
  if (!isPlainObject(result) || result.success !== true) {
    const codes = isPlainObject(result) && Array.isArray(result['error-codes']) ? result['error-codes'] : [];
    return { ok: false, reason: codes.length ? `siteverify: ${codes.join(', ')}` : 'siteverify: not successful' };
  }
  if (hostname && result.hostname !== hostname) {
    return { ok: false, reason: `hostname mismatch: token for ${result.hostname ?? '(none)'}, expected ${hostname}` };
  }
  if (action && result.action !== action) {
    return { ok: false, reason: `action mismatch: token for ${result.action ?? '(none)'}, expected ${action}` };
  }
  return { ok: true };
}

/**
 * Server-side Turnstile check. The returned `verify(token, ip, kind)`
 * resolves true when the token is valid (or Turnstile is not configured,
 * which server.mjs allows only without a GITHUB_TOKEN), false otherwise; the reason is logged, never sent to the client. `kind`
 * must match the `submit-<kind>` action the form renders the widget with
 * (see SubmissionForm.astro).
 *
 * @param {{ secret: string, siteOrigin: string, fetch: typeof globalThis.fetch, log: Pick<Console, 'log' | 'error'> }} options
 */
export function createTurnstileVerifier({ secret, siteOrigin, fetch, log }) {
  // Read once: server.mjs refuses to start with a SITE_ORIGIN that does not parse.
  const hostname = siteOrigin ? new URL(siteOrigin).hostname : '';
  /**
   * @param {unknown} token
   * @param {string} ip
   * @param {string} kind
   * @returns {Promise<boolean>}
   */
  return async function verify(token, ip, kind) {
    if (!secret) return true;
    if (typeof token !== 'string' || !token || token.length > TOKEN_MAX_LENGTH) {
      log.log(`Turnstile: missing token (${kind}) from ${ip}`);
      return false;
    }
    let result;
    try {
      const res = await fetch(SITEVERIFY_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ secret, response: token, remoteip: ip }),
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      result = await res.json();
    } catch (error) {
      log.error(`Turnstile: siteverify request failed: ${errorMessage(error)}`);
      return false;
    }
    const verdict = turnstileVerdict(result, {
      hostname,
      action: `submit-${kind}`,
    });
    if (!verdict.ok) log.log(`Turnstile: rejected (${kind}) from ${ip}: ${verdict.reason}`);
    return verdict.ok;
  };
}
