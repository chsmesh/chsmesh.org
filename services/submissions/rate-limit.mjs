// Rate limiting for the submit endpoint: the key a client is counted under,
// and a sliding-window limiter. No I/O, so it can be unit tested.

import net from 'node:net';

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
 * Sliding-window limiter. take() checks a key and records a hit in one
 * step, and hands back a function that returns the slot, so the caller can
 * refund a submission that is not accepted: a typo in the form does not cost
 * a real visitor one of their attempts. sweep() drops expired hits.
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
      // Still full of live keys: drop the least recently used rather than grow.
      const [oldest] = buckets.keys();
      if (buckets.size >= maxKeys && oldest !== undefined) buckets.delete(oldest);
    }
    // Re-inserted, so the map stays in order of last use: Map.set on a key
    // it already holds would keep the key's first position.
    const hits = [...live(key), at];
    buckets.delete(key);
    buckets.set(key, hits);
  }
  return {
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
    sweep,
    get size() {
      return buckets.size;
    },
  };
}
