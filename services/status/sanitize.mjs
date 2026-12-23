// Checks applied to self-reported, unauthenticated mesh input before the store
// keeps any of it: node and gateway ids, names, coordinates, metrics, upload
// topics and feeder report fields. Also the home of metric rounding
// (roundPosition, round1), shared by the store and the snapshot. Pure: no
// I/O, no state; tested in test/status/sanitize.test.mjs.

import { nodeId, MAX_HOPS } from './mesh.mjs';
import { MINUTE } from './time.mjs';

export const POSITION_DECIMALS = 2; // decimal places kept of a position, about 1 km
export const NAME_MAX = Object.freeze({ long: 40, short: 8 }); // characters kept of a node's names
export const FEED_SKEW_MS = 5 * MINUTE; // a feeder clock this far ahead is still believed

// A node id, lower-case: every node is named this way, gateways and listed
// sites included. Anything else in a gateway slot (part of a channel name
// containing '/', for example) must never be stored.
export const NODE_ID = /^![0-9a-f]{8}$/;

/**
 * A finite number: what a saved time or reading must be.
 * @param {unknown} x
 * @returns {x is number}
 */
export const isFiniteNumber = (x) => typeof x === 'number' && Number.isFinite(x);

/**
 * A saved count: a whole number of at least 0.
 * @param {unknown} x
 * @returns {x is number}
 */
export const isCount = (x) => typeof x === 'number' && Number.isInteger(x) && x >= 0;

/**
 * A region box in degrees, edges included.
 * @typedef {{ south: number, west: number, north: number, east: number }} Bounds
 */

/**
 * The node id the string `s` names, lower-cased, or null when it is not one
 * (or not a string).
 * @param {unknown} s
 * @returns {string | null}
 */
export function cleanNodeId(s) {
  if (typeof s !== 'string') return null;
  const id = s.toLowerCase();
  return NODE_ID.test(id) ? id : null;
}

// C0 and C1 control characters, DEL, the line and paragraph separators, and
// the Unicode bidi controls (ALM, LRM, RLM, embeddings, overrides, isolates).
// A node name carrying these could reorder or hide the text around it.
const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g;

/**
 * A name from the mesh made safe to show: control and bidi characters removed,
 * trimmed, and cut to `max` characters (code points, so an emoji is never
 * split). Returns '' when nothing usable is left.
 * @param {unknown} s
 * @param {number} max
 * @returns {string}
 */
export function cleanName(s, max) {
  if (typeof s !== 'string') return '';
  return Array.from(s.replace(UNSAFE_NAME_CHARS, '').trim()).slice(0, max).join('').trim();
}

/**
 * Position rounded to `d` decimal places.
 * @param {number} x
 * @param {number} [d]
 * @returns {number}
 */
export const roundPosition = (x, d = POSITION_DECIMALS) => Math.round(x * 10 ** d) / 10 ** d;

/**
 * A reported metric (telemetry percent) to one decimal place; null when it is
 * missing or not a finite number (a float32 reading can decode as NaN or
 * Infinity).
 * @param {number | null | undefined} x
 * @returns {number | null}
 */
export const round1 = (x) => (isFiniteNumber(x) ? Math.round(x * 10) / 10 : null);

/**
 * A real coordinate: finite, latitude -90..90, longitude -180..180. Callers
 * check that both are numbers first (inRegion does it for its own callers).
 * @param {number} lat
 * @param {number} lon
 * @returns {boolean}
 */
export const isCoordinate = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

/**
 * Inside `bounds` ({ south, west, north, east }), edges included.
 * @param {number} lat
 * @param {number} lon
 * @param {Bounds} b
 */
export const inBounds = (lat, lon, b) => lat >= b.south && lat <= b.north && lon >= b.west && lon <= b.east;

/**
 * A real coordinate inside the region; `bounds` null means anywhere.
 * @param {unknown} lat
 * @param {unknown} lon
 * @param {Bounds | null} bounds
 * @returns {boolean}
 */
export const inRegion = (lat, lon, bounds) =>
  typeof lat === 'number' && typeof lon === 'number' && isCoordinate(lat, lon) && (!bounds || inBounds(lat, lon, bounds));

/**
 * A usable region box: finite edges, on the globe, south of north and west of east.
 * @param {Bounds | null | undefined} b
 * @returns {b is Bounds}
 */
export const validBounds = (b) =>
  !!b && [b.south, b.west, b.north, b.east].every(Number.isFinite) && b.south >= -90 && b.north <= 90 && b.west >= -180 && b.east <= 180 && b.south < b.north && b.west < b.east;

/**
 * Parse STATUS_POSITION_BOUNDS: "south,west,north,east" in degrees, or "off"
 * for no regional check (null). Returns undefined when it is not usable, so
 * the caller can warn and keep the default.
 * @param {string | null | undefined} text
 * @returns {Bounds | null | undefined}
 */
export function parseBounds(text) {
  const s = String(text ?? '').trim().toLowerCase();
  if (s === 'off' || s === 'none') return null;
  const parts = s.split(',').map((x) => x.trim());
  if (parts.length !== 4 || parts.some((x) => x === '')) return undefined;
  // parts has four entries, so the NaN defaults only satisfy the type checker.
  const [south = NaN, west = NaN, north = NaN, east = NaN] = parts.map(Number);
  const b = { south, west, north, east };
  return validBounds(b) ? b : undefined;
}

/**
 * What an upload topic names: a packet on a channel (with the uploading
 * gateway, when the topic names one), or a map report.
 * @typedef {{ kind: 'packet', channel: string, gateway: string | null } | { kind: 'map', channel?: undefined, gateway?: undefined }} Topic
 */

/**
 * Parse an upload topic under the root: <root>/2/e/<channel>/<gateway> or
 * <root>/2/map/... Returns null for anything else (JSON, stat, feeders).
 * The gateway is the last segment, so a channel name may contain '/'; it is
 * null unless it is a node id.
 * @param {string} topic
 * @param {string} root
 * @returns {Topic | null}
 */
export function parseTopic(topic, root) {
  if (!topic.startsWith(`${root}/`)) return null;
  const parts = topic.slice(root.length + 1).split('/');
  if (parts[0] !== '2') return null;
  if (parts[1] === 'e' && parts.length >= 4) {
    return { kind: 'packet', channel: parts.slice(2, -1).join('/'), gateway: cleanNodeId(parts.at(-1)) };
  }
  if (parts[1] === 'map') return { kind: 'map' };
  return null;
}

/**
 * How many relays a packet took to reach the gateway, from its hop_start and
 * hop_limit, capped at MAX_HOPS; null when unknown (hop_start 0 or less than
 * hop_limit).
 * @param {number} hopStart
 * @param {number} hopLimit
 * @returns {number | null}
 */
export const hopCount = (hopStart, hopLimit) => (hopStart > 0 && hopStart >= hopLimit ? Math.min(hopStart - hopLimit, MAX_HOPS) : null);

/**
 * The node id of a packet's sender, or null when it names no single node:
 * 0 (a packet decoded with no `from`) or 0xffffffff (broadcast).
 * @param {unknown} v
 * @returns {string | null}
 */
export const senderId = (v) => (typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 0xffffffff ? nodeId(v) : null);

/**
 * A node id in a feeder report (a number or "!xxxxxxxx"), or null.
 * @param {unknown} v
 * @returns {string | null}
 */
export function feedNodeId(v) {
  if (typeof v === 'number') return senderId(v);
  return cleanNodeId(v);
}

/**
 * A feeder's own timestamp (epoch seconds) as ms, or null when it is missing,
 * ahead of `t` by more than FEED_SKEW_MS, or older than `maxAgeMs`. Feeders
 * spool reports while offline and send them later, so the time a report
 * arrives says nothing about when the reception happened.
 * @param {unknown} seconds
 * @param {number} t
 * @param {number} maxAgeMs
 * @returns {number | null}
 */
export function feedTime(seconds, t, maxAgeMs) {
  const ms = Number(seconds) * 1000;
  if (!Number.isFinite(ms) || ms <= 0 || ms > t + FEED_SKEW_MS || t - ms > maxAgeMs) return null;
  return Math.min(ms, t);
}

/**
 * An SNR or RSSI reading that was actually taken (0 means none).
 * @param {unknown} x
 * @returns {boolean}
 */
export const hasSignal = (x) => isFiniteNumber(x) && x !== 0;
