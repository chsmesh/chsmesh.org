// Gateway links: which gateways uploaded a node's packets, when, and over how
// few hops (a node's `heardBy`), and the relay credit that link evidence
// allows. Pure: no I/O, no state; tested in test/status/links.test.mjs.
//
// A link is { at, hops, hopsAt }: last used at `at`; `hops` is the fewest
// relays that gateway saw in the active window, `hopsAt` when it saw that
// count. State saved by older versions stored the time alone, as a number.

/**
 * One gateway's link to a node. `hopsAt` is missing from links saved before
 * it was added; `at` stands in for it then.
 * @typedef {{ at: number, hops: number | null, hopsAt?: number }} Link
 */

/**
 * A node's links by gateway id. A link restored from older state may be the
 * time alone.
 * @typedef {Record<string, Link | number>} HeardBy
 */

/**
 * One-hop evidence for a link (see oneHopEvidence).
 * @typedef {'yes' | 'maybe' | 'no'} Evidence
 */

/**
 * When a gateway link was last used. Old state stored the time alone.
 * @param {Link | number | undefined} v
 * @returns {number}
 */
export const linkAt = (v) => (v && typeof v === 'object' ? v.at : v) ?? 0;

/**
 * Drop the links used longest ago, in place, until at most `max` remain.
 * @param {HeardBy} heardBy
 * @param {number} max
 */
export function trimLinks(heardBy, max) {
  const keys = Object.keys(heardBy);
  if (keys.length <= max) return;
  keys.sort((a, b) => linkAt(heardBy[a]) - linkAt(heardBy[b]));
  for (const k of keys.slice(0, keys.length - max)) delete heardBy[k];
}

/**
 * The link after the gateway uploads the node's packet again at `t`, `hops`
 * relays out (null: unknown). The fewest hops are kept, but only while that
 * best observation (hopsAt) is itself younger than `windowMs`. Once it ages
 * out the current count replaces it, so a path that no longer exists stops
 * being reported.
 * @param {Link | number | undefined} prev
 * @param {number | null} hops
 * @param {number} t
 * @param {number} windowMs
 * @returns {Link}
 */
export function nextLink(prev, hops, t, windowMs) {
  const prevLink = prev && typeof prev === 'object' ? prev : null;
  const prevHops = prevLink ? prevLink.hops : null;
  const prevHopsAt = prevLink ? prevLink.hopsAt ?? prevLink.at : null;
  const keep = prevHopsAt !== null && prevHops !== null && t - prevHopsAt < windowMs && (hops === null || prevHops < hops);
  return keep ? { at: t, hops: prevHops, hopsAt: prevHopsAt } : { at: t, hops, hopsAt: t };
}

/**
 * Does this link show its node reaching the gateway in one hop?
 *   'yes'   it was uploaded at 0 hops within `upMs` of `t`
 *   'maybe' within `activeMs`, either at 0 hops but too long ago to count,
 *           or with an unknown hop count (hop_start 0, which includes nodes
 *           set to hop limit 0 that can only arrive directly)
 *   'no'    otherwise
 * @param {Link | number | undefined} link
 * @param {number} t
 * @param {{ upMs: number, activeMs: number }} windows
 * @returns {Evidence}
 */
export function oneHopEvidence(link, t, { upMs, activeMs }) {
  if (!link || typeof link !== 'object') return 'no';
  if (link.hops === 0 && (link.hopsAt ?? link.at) >= t - upMs) return 'yes';
  if ((link.hops === 0 || link.hops === null) && link.at >= t - activeMs) return 'maybe';
  return 'no';
}

/**
 * Which of the candidates sharing a relay byte transmitted the copy, or null
 * when that is not clear. One candidate: that one. Several: only a clear
 * winner, namely exactly one with one-hop evidence 'yes' and none with
 * 'maybe'. `evidenceOf(id)` gives that evidence; without it (no uploading
 * gateway known) several candidates are always ambiguous.
 * @param {string[]} candidates
 * @param {((id: string) => Evidence) | null} [evidenceOf]
 * @returns {string | null}
 */
export function pickRelay(candidates, evidenceOf = null) {
  const [only] = candidates;
  if (candidates.length === 1 && only !== undefined) return only;
  if (candidates.length > 1 && evidenceOf) {
    /** @type {[string, Evidence][]} */
    const near = candidates.map((id) => [id, evidenceOf(id)]);
    const [nearest, ...others] = near.filter(([, e]) => e !== 'no');
    if (nearest && !others.length && nearest[1] === 'yes') return nearest[0];
  }
  return null;
}

/**
 * The fewest hops over the node's links used since `since`, or null.
 * @param {HeardBy} heardBy
 * @param {number} since
 * @returns {number | null}
 */
export function fewestHops(heardBy, since) {
  const hs = Object.values(heardBy).flatMap((v) => (v && typeof v === 'object' && v.at >= since && v.hops !== null ? [v.hops] : []));
  return hs.length ? Math.min(...hs) : null;
}

/**
 * How many gateways uploaded the node's packets since `since`.
 * @param {HeardBy} heardBy
 * @param {number} since
 * @returns {number}
 */
export const linksSince = (heardBy, since) => Object.values(heardBy).filter((v) => linkAt(v) >= since).length;
