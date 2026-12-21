// Packet counts for the status store: each packet counted once however many
// gateways upload it, bucketed by hour with its hop count and whether it was
// a text message. Pure: the caller passes the time in.

import { MAX_HOPS } from './sanitize.mjs';
import { hourStart } from './time.mjs';

const HOP_BUCKETS = MAX_HOPS + 1;

/**
 * A saved count: a whole number of at least 0, else 0.
 * @param {unknown} n
 */
const count = (n) => (typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : 0);

/**
 * One hour's packets: each counted once, how many were text messages, and
 * how many arrived at each hop count (0..MAX_HOPS).
 * @typedef {{ packets: number, text: number, hops: number[] }} HourBucket
 */

/**
 * An hour as saved: [hourStart, bucket]. Hours saved by earlier versions
 * also carry per-channel counts, which restore() drops.
 * @typedef {[number | string, HourBucket & { channels?: unknown }]} SavedHour
 */

/**
 * @param {{ maxSeen: number, dedupeMs: number }} limits
 *   `maxSeen` packet keys are remembered for de-duplication, each for
 *   `dedupeMs` (prune drops older ones).
 */
export function createTraffic({ maxSeen, dedupeMs }) {
  // hourStart -> { packets, text, hops: [0..7] }  (no per-channel counts: channel
  // names, private ones included, are neither published nor kept on disk)
  /** @type {Map<number, HourBucket>} */
  const hours = new Map();
  // packet key -> first seen ms, for counting each packet once across gateways
  /** @type {Map<string, number>} */
  const seen = new Map();

  /** @param {number} t */
  const hour = (t) => {
    const k = hourStart(t);
    let h = hours.get(k);
    if (!h) {
      h = { packets: 0, text: 0, hops: new Array(HOP_BUCKETS).fill(0) };
      hours.set(k, h);
    }
    return h;
  };

  // Count each packet once, however many gateways upload it. Returns whether
  // this is the first copy.
  /**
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
    if (hops !== null) {
      const bucket = Math.min(hops, MAX_HOPS);
      h.hops[bucket] = (h.hops[bucket] ?? 0) + 1;
    }
    return true;
  }

  /**
   * A text message was among the packets counted at `t`.
   * @param {number} t
   */
  const countText = (t) => {
    hour(t).text++;
  };

  /**
   * Forget de-duplication keys older than dedupeMs and hours before `cutoff`.
   * @param {number} t
   * @param {number} cutoff
   */
  function prune(t, cutoff) {
    for (const [k, v] of seen) if (t - v > dedupeMs) seen.delete(k);
    for (const k of hours.keys()) if (k < cutoff) hours.delete(k);
  }

  /** @returns {[number, HourBucket][]} */
  const serialize = () => [...hours.entries()];

  // Each saved hour is rebuilt in the shape hour() makes, so a damaged entry
  // can neither abort the load nor break the snapshot later: a missing or bad
  // count reads 0. Per-channel counts that earlier versions saved are dropped.
  /** @param {Iterable<SavedHour> | null | undefined} saved */
  function restore(saved) {
    if (!Array.isArray(saved)) return;
    for (const pair of saved) {
      if (!Array.isArray(pair)) continue;
      const [k, entry] = pair;
      const key = Number(k);
      if (!Number.isFinite(key) || !entry || typeof entry !== 'object') continue;
      const hops = Array.isArray(entry.hops) ? entry.hops : [];
      hours.set(key, { packets: count(entry.packets), text: count(entry.text), hops: Array.from({ length: HOP_BUCKETS }, (_, i) => count(hops[i])) });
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
