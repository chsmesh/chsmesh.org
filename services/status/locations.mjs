// The two site lists the store is given, checked here: the listed
// infrastructure sites (infrastructure.json) and the approximate,
// owner-opted-in map locations for routers and MQTT gateways
// (site-locations.json). Pure: no I/O, tested in test/status/locations.test.mjs.
//
// Privacy rules for the map locations:
//   - a node is placed from this list only if its owner added it (by PR); a
//     node that is not listed is never placed from it
//   - coordinates are never exact: they are rounded to `precision` decimal
//     places, at most MAX_PRECISION (2 places, about 1 km), when the list is
//     read, whatever the file says
//   - a location outside the region (the store's positionBounds) is dropped

import { POSITION_DECIMALS, NAME_MAX, cleanNodeId, cleanName, roundPosition, isCoordinate, inBounds } from './sanitize.mjs';

/** @import { Bounds } from './sanitize.mjs' */

/**
 * A site listed in infrastructure.json, checked by cleanInfrastructure:
 * `id` is a lower-case node id, `name` and `area` are its public labels, and
 * `role` is shown until the node reports its own.
 * @typedef {{ id: string, name?: string, area?: string, role?: string }} InfrastructureSite
 */

/**
 * What a site-locations.json entry is: a router, an MQTT gateway, or both.
 * @typedef {'router' | 'gateway' | 'both'} SiteKind
 */

/**
 * A checked site-locations.json entry, its position already rounded.
 * @typedef {{ id: string, kind: SiteKind, precision: number, pos: { lat: number, lon: number } }} SiteLocation
 */

export const MAX_PRECISION = POSITION_DECIMALS; // the most decimal places kept: the site-wide rule, about 1 km
/** @type {readonly SiteKind[]} */
const KINDS = Object.freeze(['router', 'gateway', 'both']);
/**
 * @param {unknown} kind
 * @returns {kind is SiteKind}
 */
const isKind = (kind) => KINDS.some((k) => k === kind);

const KM_PER_DEGREE = 111.32;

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
  const pos = { lat: roundPosition(lat, precision), lon: roundPosition(lon, precision) };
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
    const id = cleanNodeId(entry?.id);
    if (!id) {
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

/** @type {readonly ('name' | 'area' | 'role')[]} */
const SITE_LABELS = ['name', 'area', 'role'];

/**
 * The infrastructure sites from the raw infrastructure.json `sites` array.
 * An entry without a valid node id is skipped with a warning; the rest still
 * load, under the lower-cased id, and the first entry for an id wins (a
 * repeat is skipped with a warning, as cleanLocations does). Its name, area and role are published
 * as they are cleaned here (cleanName: a string, control and bidi characters
 * removed, trimmed, at most NAME_MAX.long characters); one that is not usable
 * is left out with a warning and the site is kept. Nothing else in an entry
 * is kept.
 * @param {unknown} list
 * @param {{ warn?: (message: string) => void }} [options]
 * @returns {InfrastructureSite[]}
 */
export function cleanInfrastructure(list, { warn = () => {} } = {}) {
  /** @type {Map<string, InfrastructureSite>} */
  const sites = new Map();
  for (const entry of Array.isArray(list) ? list : []) {
    const raw = /** @type {Record<string, unknown> | null} */ (entry);
    const id = cleanNodeId(raw?.id);
    if (!id) {
      warn('infrastructure.json: ignoring an entry without a valid node id (!xxxxxxxx).');
      continue;
    }
    if (sites.has(id)) {
      warn(`infrastructure.json: ${id} is listed twice; the first entry is used.`);
      continue;
    }
    /** @type {InfrastructureSite} */
    const site = { id };
    for (const key of SITE_LABELS) {
      if (raw?.[key] === undefined || raw[key] === null) continue;
      const value = cleanName(raw[key], NAME_MAX.long);
      if (value) site[key] = value;
      else warn(`infrastructure.json: ${id} has an unusable ${key}; it is left out.`);
    }
    sites.set(id, site);
  }
  return [...sites.values()];
}
