// Gateway links: which gateways uploaded a node's packets, when, and over how
// few hops (a node's `heardBy`), and the relay credit that link evidence
// allows. Pure: no I/O, no state; tested in test/status/links.test.mjs.
//
// A link is { at, hops, hopsAt }: last used at `at`; `hops` is the fewest
// relays that gateway saw in the active window, `hopsAt` when it saw that
// count. A saved link is checked once, by savedLink().

import { MAX_HOPS } from './sanitize.mjs';

/**
 * One gateway's link to a node.
 * @typedef {{ at: number, hops: number | null, hopsAt: number }} Link
 */

/**
 * A node's links by gateway id.
 * @typedef {Record<string, Link>} HeardBy
 */

/**
 * One-hop evidence for a link (see oneHopEvidence).
 * @typedef {'yes' | 'maybe' | 'no'} Evidence
 */

/**
 * @param {unknown} x
 * @returns {x is number}
 */
const isTime = (x) => typeof x === 'number' && Number.isFinite(x);

/**
 * @param {unknown} x
 * @returns {x is number}
 */
const isHopCount = (x) => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= MAX_HOPS;

/**
 * A link as saved, rebuilt from what the file holds, or null when it is not
 * usable (no `at` or `hopsAt` time). A hop count that hopCount() could not
 * have produced reads as unknown (null).
 * @param {unknown} v
 * @returns {Link | null}
 */
export function savedLink(v) {
  if (!v || typeof v !== 'object') return null;
  const { at, hops, hopsAt } = /** @type {{ at?: unknown, hops?: unknown, hopsAt?: unknown }} */ (v);
  if (!isTime(at) || !isTime(hopsAt)) return null;
  return { at, hops: isHopCount(hops) ? hops : null, hopsAt };
}

/**
 * Drop the links used longest ago, in place, until at most `max` remain.
 * @param {HeardBy} heardBy
 * @param {number} max
 */
export function trimLinks(heardBy, max) {
  const keys = Object.keys(heardBy);
  if (keys.length <= max) return;
  keys.sort((a, b) => (heardBy[a]?.at ?? 0) - (heardBy[b]?.at ?? 0));
  for (const k of keys.slice(0, keys.length - max)) delete heardBy[k];
}

/**
 * The link after the gateway uploads the node's packet again at `t`, `hops`
 * relays out (null: unknown). The fewest hops are kept, but only while that
 * best observation (hopsAt) is itself younger than `windowMs`. Once it ages
 * out the current count replaces it, so a path that no longer exists stops
 * being reported.
 * @param {Link | undefined} prev
 * @param {number | null} hops
 * @param {number} t
 * @param {number} windowMs
 * @returns {Link}
 */
export function nextLink(prev, hops, t, windowMs) {
  const prevHops = prev?.hops ?? null;
  const prevHopsAt = prev?.hopsAt ?? null;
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
 * @param {Link | undefined} link
 * @param {number} t
 * @param {{ upMs: number, activeMs: number }} windows
 * @returns {Evidence}
 */
export function oneHopEvidence(link, t, { upMs, activeMs }) {
  if (!link) return 'no';
  if (link.hops === 0 && link.hopsAt >= t - upMs) return 'yes';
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
  const hs = Object.values(heardBy).flatMap((v) => (v.at >= since && v.hops !== null ? [v.hops] : []));
  return hs.length ? Math.min(...hs) : null;
}

/**
 * How many gateways uploaded the node's packets since `since`.
 * @param {HeardBy} heardBy
 * @param {number} since
 * @returns {number}
 */
export const gatewayCountSince = (heardBy, since) => Object.values(heardBy).filter((v) => v.at >= since).length;
