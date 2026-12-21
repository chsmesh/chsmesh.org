// Approximate, owner-opted-in map locations for routers and MQTT gateways
// (site-locations.json). Pure: no I/O, tested in test/status/locations.test.mjs.
//
// Privacy rules:
//   - a node is placed from this list only if its owner added it (by PR); a
//     node that is not listed is never placed from it
//   - coordinates are never exact: they are rounded to `precision` decimal
//     places, at most MAX_PRECISION (2 places, about 1 km), when the list is
//     read, whatever the file says
//   - a location outside the region (the store's positionBounds) is dropped

import { GATEWAY_ID as ID, isCoordinate, inBounds } from './sanitize.mjs';

/** @import { Bounds } from './sanitize.mjs' */

/**
 * What a listed site is: a router, an MQTT gateway, or both.
 * @typedef {'router' | 'gateway' | 'both'} SiteKind
 */

/**
 * A checked site-locations.json entry, its position already rounded.
 * @typedef {{ id: string, kind: SiteKind, precision: number, pos: { lat: number, lon: number } }} SiteLocation
 */

export const MAX_PRECISION = 2; // decimal places kept, about 1 km
/** @type {readonly SiteKind[]} */
const KINDS = Object.freeze(['router', 'gateway', 'both']);
/**
 * @param {unknown} kind
 * @returns {kind is SiteKind}
 */
const isKind = (kind) => KINDS.some((k) => k === kind);

const KM_PER_DEGREE = 111.32;

/**
 * @param {number} x
 * @param {number} d
 */
const roundTo = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

/**
 * Decimal places to keep: an integer 0..MAX_PRECISION, MAX_PRECISION when missing or bad.
 * @param {unknown} value
 * @returns {number}
 */
export function precisionOf(value) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value > MAX_PRECISION) return MAX_PRECISION;
  return Math.max(0, value);
}

/**
 * Radius in metres of the shaded "somewhere in here" area for a precision:
 * half a rounding step of latitude (1.1 km at 2 places, 5.6 km at 1 place).
 * @param {unknown} precision
 * @returns {number}
 */
export function areaRadiusM(precision) {
  return Math.round((KM_PER_DEGREE * 1000) / 10 ** precisionOf(precision) / 2);
}

/**
 * One entry checked: `{ location }` ready to show, or `{ problem }`, the
 * reason it is dropped. `id` is the entry's lower-cased, already checked id.
 * @param {{ kind?: unknown, lat?: unknown, lon?: unknown, precision?: unknown }} entry
 * @param {string} id
 * @param {Bounds | null} [bounds]
 * @returns {{ location: SiteLocation, problem?: undefined } | { problem: string, location?: undefined }}
 */
export function checkLocation(entry, id, bounds = null) {
  if (!isKind(entry.kind)) return { problem: `${id} has kind "${entry.kind}"; expected one of ${KINDS.join(', ')}.` };
  const { lat, lon } = entry;
  if (typeof lat !== 'number' || typeof lon !== 'number' || !isCoordinate(lat, lon)) return { problem: `${id} has no valid lat/lon.` };
  const precision = precisionOf(entry.precision);
  const pos = { lat: roundTo(lat, precision), lon: roundTo(lon, precision) };
  if (bounds && !inBounds(pos.lat, pos.lon, bounds)) return { problem: `${id} is outside the region; not shown.` };
  return { location: { id, kind: entry.kind, precision, pos } };
}

/**
 * Validated list from the raw site-locations.json `locations` array: entries
 * with a bad id, kind or coordinate, or outside `bounds` (south, west, north,
 * east; null = anywhere) are dropped, coordinates are rounded, and the first
 * entry for an id wins. Nothing but id, kind, lat, lon and precision is kept.
 * @param {unknown} list
 * @param {{ bounds?: Bounds | null, warn?: (message: string) => void }} [options]
 * @returns {SiteLocation[]}
 */
export function cleanLocations(list, { bounds = null, warn = () => {} } = {}) {
  /** @type {Map<string, SiteLocation>} */
  const out = new Map();
  for (const entry of Array.isArray(list) ? list : []) {
    const id = typeof entry?.id === 'string' ? entry.id.toLowerCase() : '';
    if (!ID.test(id)) {
      warn(`site-locations.json: ignoring an entry without a valid node id (!xxxxxxxx).`);
      continue;
    }
    if (out.has(id)) {
      warn(`site-locations.json: ${id} is listed twice; the first entry is used.`);
      continue;
    }
    const { location, problem } = checkLocation(entry, id, bounds);
    if (location) out.set(id, location);
    else warn(`site-locations.json: ${problem}`);
  }
  return [...out.values()];
}

/**
 * Which icon the map draws: a router icon for a router (with a gateway badge
 * when it is listed as both, or is uploading to MQTT itself), a smaller
 * gateway icon for a gateway.
 * @param {SiteKind} kind
 * @param {boolean} [uploading]
 * @returns {{ icon: 'router' | 'gateway', badge: boolean }}
 */
export function siteIcon(kind, uploading = false) {
  if (kind === 'gateway') return { icon: 'gateway', badge: false };
  return { icon: 'router', badge: kind === 'both' || Boolean(uploading) };
}
