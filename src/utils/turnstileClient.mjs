// Loads Cloudflare Turnstile for the submission forms, and only when someone
// starts to use one. A page view on its own never contacts Cloudflare.
//
// `render=explicit` stops the script from drawing anything itself;
// src/components/formTurnstile.ts renders a form's widget once this
// resolves. The origin is allowed in the CSP script-src and frame-src
// (security-headers.conf).
export const TURNSTILE_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

/** @type {Promise<void> | undefined} */
let loading;

/**
 * Add the Turnstile script to the page once. Every caller gets the same
 * promise. A failed download (offline, blocked) clears it, so the next
 * interaction with a form tries again.
 *
 * @param {Document} [doc]
 * @returns {Promise<void>} resolves once `window.turnstile` is there
 */
export function loadTurnstile(doc = document) {
  loading ??= new Promise((resolve, reject) => {
    const script = doc.createElement('script');
    script.src = TURNSTILE_SRC;
    script.addEventListener('load', () => resolve());
    script.addEventListener('error', () => {
      script.remove();
      loading = undefined;
      reject(new Error('Turnstile did not load'));
    });
    doc.head.append(script);
  });
  return loading;
}
