// Gateway links: which gateways uploaded a node's packets, when, and over how
// few hops (a node's `heardBy`), and the relay credit that link evidence
// allows. Pure: no I/O, no state; tested in test/status/links.test.mjs.
//
// A link is { at, hops, hopsAt }: last used at `at`; `hops` is the fewest
// relays that gateway saw in the active window, `hopsAt` when it saw that
// count. State saved by older versions stored the time alone, as a number.

/** When a gateway link was last used. Old state stored the time alone. */
export const linkAt = (v) => (v && typeof v === 'object' ? v.at : v) ?? 0;

/** Drop the links used longest ago, in place, until at most `max` remain. */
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
 */
export function nextLink(prev, hops, t, windowMs) {
  const prevHopsAt = prev && typeof prev === 'object' ? prev.hopsAt ?? prev.at : null;
  const keep = prevHopsAt !== null && prev.hops !== null && t - prevHopsAt < windowMs && (hops === null || prev.hops < hops);
  return keep ? { at: t, hops: prev.hops, hopsAt: prevHopsAt } : { at: t, hops, hopsAt: t };
}

/**
 * Does this link show its node reaching the gateway in one hop?
 *   'yes'   it was uploaded at 0 hops within `upMs` of `t`
 *   'maybe' within `activeMs`, either at 0 hops but too long ago to count,
 *           or with an unknown hop count (hop_start 0, which includes nodes
 *           set to hop limit 0 that can only arrive directly)
 *   'no'    otherwise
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
 */
export function pickRelay(candidates, evidenceOf = null) {
  if (candidates.length === 1) return candidates[0];
  if (candidates.length > 1 && evidenceOf) {
    const near = candidates.map((id) => [id, evidenceOf(id)]).filter(([, e]) => e !== 'no');
    if (near.length === 1 && near[0][1] === 'yes') return near[0][0];
  }
  return null;
}

/** The fewest hops over the node's links used since `since`, or null. */
export function fewestHops(heardBy, since) {
  const hs = Object.values(heardBy)
    .filter((v) => v && typeof v === 'object' && v.at >= since && v.hops !== null)
    .map((v) => v.hops);
  return hs.length ? Math.min(...hs) : null;
}

/** How many gateways uploaded the node's packets since `since`. */
export const linksSince = (heardBy, since) => Object.values(heardBy).filter((v) => (v?.at ?? v) >= since).length;
