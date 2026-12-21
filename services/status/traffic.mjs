// Packet counts for the status store: each packet counted once however many
// gateways upload it, bucketed by hour with its hop count and whether it was
// a text message. Pure: the caller passes the time in.

import { MAX_HOPS } from './sanitize.mjs';
import { hourStart } from './time.mjs';

export const HOP_BUCKETS = MAX_HOPS + 1; // hop counts 0..MAX_HOPS

/**
 * A saved count: a whole number of at least 0, else 0.
 * @param {unknown} n
 */
const savedCount = (n) => (typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : 0);

/**
 * One hour's packets: each counted once, how many were text messages, and
 * how many arrived at each hop count (0..MAX_HOPS).
 * @typedef {{ packets: number, text: number, hops: number[] }} HourBucket
 */

/**
 * An hour as saved: [hourStart, bucket].
 * @typedef {[number, HourBucket]} SavedHour
 */

/**
 * @param {{ maxSeen: number, dedupeMs: number }} limits
 *   `maxSeen` packet keys are remembered for de-duplication, each for
 *   `dedupeMs` (prune drops older ones).
 */
export function createTraffic({ maxSeen, dedupeMs }) {
  // By hour start. No per-channel counts: channel names, private ones
  // included, are neither published nor kept on disk.
  /** @type {Map<number, HourBucket>} */
  const hours = new Map();
  // packet key -> first seen ms, for counting each packet once across gateways
  /** @type {Map<string, number>} */
  const seen = new Map();

  /** @param {number} t */
  function hour(t) {
    const k = hourStart(t);
    let h = hours.get(k);
    if (!h) {
      h = { packets: 0, text: 0, hops: new Array(HOP_BUCKETS).fill(0) };
      hours.set(k, h);
    }
    return h;
  }

  /**
   * Count each packet once, however many gateways upload it. `hops` is
   * hopCount()'s: null, or 0..MAX_HOPS. Returns whether this is the first copy.
   * @param {string} key
   * @param {number | null} hops
   * @param {number} t
   */
  function countPacket(key, hops, t) {
    if (seen.has(key)) return false;
    // Full: forget the oldest key (Map order is insertion order). At worst a
    // late second copy of that packet is counted again.
    if (seen.size >= maxSeen) {
      const oldest = seen.keys().next();
      if (!oldest.done) seen.delete(oldest.value);
    }
    seen.set(key, t);
    const h = hour(t);
    h.packets++;
    if (hops !== null) h.hops[hops] = (h.hops[hops] ?? 0) + 1;
    return true;
  }

  /**
   * A text message was among the packets counted at `t`.
   * @param {number} t
   */
  function countText(t) {
    hour(t).text++;
  }

  /**
   * Forget de-duplication keys older than dedupeMs and hours before `cutoff`.
   * @param {number} t
   * @param {number} cutoff
   */
  function prune(t, cutoff) {
    for (const [k, v] of seen) if (t - v > dedupeMs) seen.delete(k);
    for (const k of hours.keys()) if (k < cutoff) hours.delete(k);
  }

  /** @returns {SavedHour[]} */
  function serialize() {
    return [...hours.entries()];
  }

  /**
   * Restore what serialize() saved, read back from JSON. Each saved hour is
   * rebuilt in the shape hour() makes, so a damaged entry can neither abort
   * the load nor break the snapshot later: a missing or bad count reads 0,
   * and anything that is not a list of [hourStart, bucket] pairs restores
   * nothing.
   * @param {unknown} saved
   */
  function restore(saved) {
    if (!Array.isArray(saved)) return;
    for (const pair of saved) {
      if (!Array.isArray(pair)) continue;
      const [k, entry] = pair;
      const key = Number(k);
      if (!Number.isFinite(key) || !entry || typeof entry !== 'object') continue;
      const hops = Array.isArray(entry.hops) ? entry.hops : [];
      hours.set(key, { packets: savedCount(entry.packets), text: savedCount(entry.text), hops: Array.from({ length: HOP_BUCKETS }, (_, i) => savedCount(hops[i])) });
    }
  }

  return {
    countPacket,
    countText,
    prune,
    serialize,
    restore,
    /** The hour buckets, for the snapshot to read. */
    hours,
    get size() {
      return { hours: hours.size, seen: seen.size };
    },
  };
}
