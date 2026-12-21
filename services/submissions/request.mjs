// Parsing the request line's target, kept free of I/O so it can be unit
// tested. The rate limiter is in rate-limit.mjs.

/**
 * Parse the request line's target. Returns `{ url, path }`, or null when the
 * target is not a plain absolute path: unparseable, protocol-relative, or
 * carrying dot segments or doubled slashes. nginx matches locations (and
 * counts rate limits) on the normalised path, so the service refuses anything
 * whose raw and normalised paths differ rather than guess what was meant.
 * @param {unknown} rawUrl
 * @returns {{ url: URL, path: string } | null}
 */
export function parseRequestTarget(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('/') || rawUrl.startsWith('//')) return null;
  let url;
  try {
    url = new URL(rawUrl, 'http://localhost');
  } catch {
    return null;
  }
  const [rawPath = ''] = rawUrl.split(/[?#]/, 1);
  if (url.host !== 'localhost' || url.pathname !== rawPath || /\/\/|%2e|%2f|%5c|\\/i.test(rawPath)) return null;
  return { url, path: url.pathname.replace(/\/+$/, '') || '/' };
}
