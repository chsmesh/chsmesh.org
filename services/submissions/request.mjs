// Request plumbing kept free of I/O so it can be unit tested: request target
// parsing, the rate limit key for a client address, and the rate limiter.

import net from 'node:net';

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

/**
 * The key a client is rate limited under. An IPv6 client controls its whole
 * /64, so the limit applies to the prefix; IPv4-mapped addresses count as the
 * IPv4 address they carry.
 * @param {unknown} ip
 * @returns {string}
 */
export function rateLimitKey(ip) {
  const [address = ''] = String(ip ?? '').split('%', 1);
  if (!net.isIPv6(address)) return address || 'unknown';
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1];
  if (mapped) return mapped;
  const [head, tail = ''] = address.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  // An embedded dotted quad at the end stands for two groups.
  const rightGroups = right.length + (right.at(-1)?.includes('.') ? 1 : 0);
  const groups = address.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - rightGroups)).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16)).join(':')}::/64`;
}

/**
 * Sliding-window limiter. `blocked` only looks, `hit` records: the caller
 * records a hit once a submission is accepted, so a typo in the form does not
 * cost a real visitor one of their attempts.
 * @param {{ windowMs: number, max: number, maxKeys?: number, now?: () => number }} options
 */
export function createRateLimiter({ windowMs, max, maxKeys = 50_000, now = Date.now }) {
  /** @type {Map<string, number[]>} */
  const buckets = new Map();
  /** @param {string} key */
  const live = (key) => (buckets.get(key) ?? []).filter((t) => now() - t < windowMs);
  function sweep() {
    for (const key of buckets.keys()) {
      const hits = live(key);
      if (hits.length) buckets.set(key, hits);
      else buckets.delete(key);
    }
  }
  /**
   * @param {string} key
   * @param {number} at
   */
  function record(key, at) {
    if (!buckets.has(key) && buckets.size >= maxKeys) {
      sweep();
      // Still full of live keys: drop the oldest rather than grow.
      const [oldest] = buckets.keys();
      if (buckets.size >= maxKeys && oldest !== undefined) buckets.delete(oldest);
    }
    buckets.set(key, [...live(key), at]);
  }
  return {
    blocked: (/** @type {string} */ key) => live(key).length >= max,
    /**
     * Check and record in one step, with nothing awaited in between, so
     * simultaneous callers cannot all see room. Returns null when the key is
     * at its limit, otherwise a function that hands the slot back (once).
     * @param {string} key
     * @returns {(() => void) | null}
     */
    take(key) {
      if (live(key).length >= max) return null;
      // Record the very timestamp the refund looks for: reading the clock
      // twice could store a later one and lose the refund.
      const at = now();
      record(key, at);
      let refunded = false;
      return () => {
        if (refunded) return;
        refunded = true;
        const hits = buckets.get(key) ?? [];
        const index = hits.lastIndexOf(at);
        if (index === -1) return;
        hits.splice(index, 1);
        if (hits.length) buckets.set(key, hits);
        else buckets.delete(key);
      };
    },
    /** @param {string} key */
    hit(key) {
      record(key, now());
    },
    sweep,
    get size() {
      return buckets.size;
    },
  };
}
