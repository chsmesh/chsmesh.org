// Rolling network-status state built from MQTT uploads; summary.mjs
// buildSnapshot() turns it into the public snapshot served to /status. Pure:
// no I/O, clock injected, so it is tested directly (test/status/store.test.mjs).
//
// Privacy rules applied here and in the snapshot:
//   - message text is never stored or published, only counted
//   - positions are rounded to POSITION_DECIMALS (sanitize.mjs, about 1 km)
//   - only LongFast (the public default key) is decoded; packets on every
//     other channel are counted in the totals, and channel names are neither
//     published nor stored
//   - broker usernames never appear; gateways are shown by node name
//   - feeder reports (ingestFeed) only mark infrastructure sites as heard;
//     feeder (member) names, text and positions from them are never kept
//
// Everything arriving over MQTT is self-reported and unauthenticated: any
// client that can publish to the broker can claim any sender id, gateway id,
// name or position. So the state is bounded by hard caps (DEFAULTS.max*),
// infrastructure sites are labelled from infrastructure.json (or by id) rather than the mesh,
// names are cleaned (cleanName) and positions outside the region are dropped.

import { PORTNUM, decryptPacket, decodeUser, decodePosition, decodeTelemetry, decodeMapReport, roleName } from './mesh.mjs';
import { hardwareName } from './hardware.mjs';
import { cleanInfrastructure, cleanLocations } from './locations.mjs';
import { NAME_MAX, cleanNodeId, cleanName, roundPosition, round1, isFiniteNumber, isCount, inRegion, validBounds, parseTopic, hopCount, senderId, feedNodeId, feedTime, hasSignal } from './sanitize.mjs';
import { savedLink, trimLinks, nextLink, oneHopEvidence, pickRelay } from './links.mjs';
import { MINUTE, HOUR, DAY, hourStart, blockStart } from './time.mjs';
import { buildSnapshot } from './summary.mjs';
import { createTraffic } from './traffic.mjs';

/** @import { HeardBy } from './links.mjs' */
/** @import { Topic } from './sanitize.mjs' */
/** @import { MeshData, MeshPacket } from './mesh.mjs' */
/** @import { SavedHour } from './traffic.mjs' */
/** @import { MeshNode, Gateway, StoreOptions, Telemetry } from './types.mjs' */
/** @import { InfrastructureSite } from './locations.mjs' */

/**
 * The saved-state format serialize() writes and load() reads. Bump it when
 * the shape changes, and convert the older version in load(), so the formats
 * still accepted are listed in one place. load() refuses any other version.
 */
const SAVED_STATE_VERSION = 1;

/**
 * What serialize() returns, and load() takes back once it has been through
 * JSON. load() checks every field again: a field that is missing or damaged
 * restores nothing, and the rest still loads.
 * @typedef {object} SavedState
 * @property {typeof SAVED_STATE_VERSION} version
 * @property {number} startedAt
 * @property {number | null} lastMessageAt
 * @property {MeshNode[]} nodes
 * @property {[string, Gateway][]} gateways
 * @property {SavedHour[]} hours
 * @property {[string, number[]][]} infraBlocks
 * @property {[string, number][]} infraLast the infraGatewayHeard map (saved
 *   under its older name: renaming the key needs a SAVED_STATE_VERSION bump)
 * @property {[string, number][]} infraSince
 * @property {[string, number][]} siteSince
 * @property {[string, number][]} infraFeed the infraFeederHeard map (saved
 *   under its older name, as infraLast is)
 * @property {number | null} lastFeedAt
 */

/**
 * One upload as the store reads it: the decoded ServiceEnvelope (mesh.mjs).
 * @typedef {{ packet?: MeshPacket | null, gatewayId?: string }} Upload
 */

/**
 * A feeder report's JSON body (an rx or a nodedb report). Every field is
 * the feeder's claim and is checked before use.
 * @typedef {{ from?: unknown, via_mqtt?: unknown, snr?: unknown, rssi?: unknown, ts?: unknown, nodes?: unknown }} FeedReport
 */

/**
 * What ingest() recorded, for tests and logs: nothing (not an upload topic
 * under the root, no packet, or a packet with no single sender), a map report from `from`, or a packet with
 * whether this was its first copy and the port it decoded to (null: not
 * decoded).
 * @typedef {{ ignored: true }
 *   | { map: true, from: string }
 *   | { from: string, gateway: string | null, channel: string, first: boolean, decoded: number | null }} IngestResult
 */

/**
 * What ingestFeed() credited, for the tests: nothing (and why), whether an rx
 * report's sender was credited, or the sites a nodedb report credited. An
 * ignored report is not an error: via_mqtt copies and downlinks are ordinary
 * feeder traffic, so server.mjs counts only reports that are not JSON.
 * @typedef {{ ignored: true, reason: string } | { from: string, credited: boolean } | { credited: string[] }} FeedResult
 */

/**
 * The store createStore() returns.
 * @typedef {ReturnType<typeof createStore>} Store
 */

/** @type {Readonly<StoreOptions>} */
export const DEFAULTS = Object.freeze({
  retentionDays: 7,
  activeHours: 24, // a node counts as active if heard this recently
  gatewayOnlineMinutes: 30, // a gateway counts as online if it uploaded this recently
  routerUpHours: 6, // infrastructure is "up" if heard this recently, "stale" up to 24 h
  dedupeMinutes: 10,
  unseenGraceDays: 7, // a listed site never heard for this long after it was added counts as "down"
  // Hard caps, sized for a metro mesh (a few thousand nodes, a few hundred
  // gateways). When one is full the least recently heard entry makes room;
  // sites listed in infrastructure.json or site-locations.json are never evicted.
  maxNodes: 5000,
  maxGateways: 500,
  maxHeardBy: 32, // gateway links kept per node
  maxSeen: 20000, // packet keys kept for de-duplication
  maxSnapshotNodes: 1000, // nodes listed in the public snapshot, most recently heard first
  // Positions outside this box are not kept. The default covers South
  // Carolina and the neighbouring coast (Savannah to Wilmington) around
  // Charleston; null turns the regional check off.
  positionBounds: Object.freeze({ south: 30.5, west: -83.5, north: 35.5, east: -77.5 }),
});

const FEED_NODES_MAX = 1000; // nodes read from one feeder nodedb report
/** @type {readonly ('maxNodes' | 'maxGateways' | 'maxHeardBy' | 'maxSeen' | 'maxSnapshotNodes')[]} */
const CAPS = ['maxNodes', 'maxGateways', 'maxHeardBy', 'maxSeen', 'maxSnapshotNodes'];

/**
 * DEFAULTS overridden by `options`; unusable caps and bounds fall back to the default.
 * @param {Partial<StoreOptions>} [options]
 * @returns {StoreOptions}
 */
export function resolveOptions(options = {}) {
  /** @type {StoreOptions} */
  const opt = { ...DEFAULTS, ...Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)) };
  for (const k of CAPS) {
    if (!Number.isInteger(opt[k]) || opt[k] < 1) opt[k] = DEFAULTS[k];
  }
  if (opt.positionBounds !== null && !validBounds(opt.positionBounds)) opt.positionBounds = DEFAULTS.positionBounds;
  return opt;
}

/** @param {string} id */
const lastByte = (id) => parseInt(id.slice(1), 16) & 0xff;

/**
 * The uploading gateway: the one the topic names, else the envelope's claim; null when neither is a gateway id.
 * @param {Topic} where
 * @param {Upload} envelope
 * @returns {string | null}
 */
export const uploaderOf = (where, envelope) => (where.kind === 'packet' && where.gateway) || cleanNodeId(envelope.gatewayId);

/**
 * The decoded payload of a packet on the public LongFast channel, the only
 * one decoded; null for any other channel or a packet that does not decrypt.
 * Uploads arrive either encrypted or, from gateways with encryption off,
 * already decoded.
 * @param {Topic} where
 * @param {MeshPacket} p
 * @returns {MeshData | null}
 */
export const publicData = (where, p) => (where.channel === 'LongFast' ? (p.decoded ?? decryptPacket(p)) : null);

/**
 * A saved time or reading: a finite number, else null.
 * @param {unknown} value
 * @returns {number | null}
 */
const savedNumber = (value) => (isFiniteNumber(value) ? value : null);

/**
 * A saved role or hardware name, in the shape roleName() and hardwareName()
 * give it ("ROUTER_LATE", "HW_123"), else null.
 * @param {unknown} value
 * @returns {string | null}
 */
const savedLabel = (value) => (typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,39}$/.test(value) ? value : null);

/**
 * A saved telemetry reading: null unless it has a time; a utilization that
 * is not a finite number reads as not reported (null).
 * @param {unknown} value
 * @returns {Telemetry | null}
 */
function savedTelemetry(value) {
  if (!value || typeof value !== 'object') return null;
  const { channelUtilization, airUtilTx, at } = /** @type {Record<string, unknown>} */ (value);
  const time = savedNumber(at);
  return time === null ? null : { channelUtilization: savedNumber(channelUtilization), airUtilTx: savedNumber(airUtilTx), at: time };
}

/**
 * A gateway's saved upload counts, keeping only entries keyed by an hour
 * (a number) with a whole count of at least 0.
 * @param {unknown} value
 * @returns {Record<string, number>}
 */
function savedUploads(value) {
  /** @type {Record<string, number>} */
  const uploads = {};
  if (!value || typeof value !== 'object') return uploads;
  for (const [hour, n] of Object.entries(value)) if (Number.isFinite(Number(hour)) && isCount(n)) uploads[hour] = n;
  return uploads;
}

/**
 * A saved position, kept only when it has a time and is a real coordinate
 * inside `bounds` (null: anywhere), and rounded as a live one is.
 * @param {unknown} value
 * @param {StoreOptions['positionBounds']} bounds
 * @returns {MeshNode['pos']}
 */
function savedPosition(value, bounds) {
  if (!value || typeof value !== 'object') return null;
  const { lat, lon, at } = /** @type {Record<string, unknown>} */ (value);
  const time = savedNumber(at);
  if (time === null || typeof lat !== 'number' || typeof lon !== 'number' || !inRegion(lat, lon, bounds)) return null;
  return { lat: roundPosition(lat), lon: roundPosition(lon), at: time };
}

/**
 * A saved node rebuilt field by field, held to the limits live traffic is,
 * or null without a node id and a last-heard time. Names are cleaned again,
 * the position checked and rounded again, role, hardware, telemetry and
 * links checked (at most `opt.maxHeardBy` links, keyed by gateway id), and
 * anything else in the entry dropped.
 * @param {unknown} value
 * @param {Pick<StoreOptions, 'positionBounds' | 'maxHeardBy'>} opt
 * @returns {MeshNode | null}
 */
function savedNode(value, opt) {
  if (!value || typeof value !== 'object') return null;
  const n = /** @type {Record<string, unknown>} */ (value);
  const lastHeard = savedNumber(n.lastHeard);
  // A saved id is stored lower-case, so one cleanNodeId() changes is damaged.
  const id = cleanNodeId(n.id);
  if (id === null || id !== n.id || lastHeard === null) return null;
  /** @type {HeardBy} */
  const heardBy = {};
  for (const [gw, saved] of Object.entries(n.heardBy ?? {})) {
    const link = cleanNodeId(gw) === gw ? savedLink(saved) : null;
    if (link) heardBy[gw] = link;
  }
  trimLinks(heardBy, opt.maxHeardBy);
  return {
    id,
    longName: cleanName(n.longName, NAME_MAX.long) || null,
    shortName: cleanName(n.shortName, NAME_MAX.short) || null,
    role: savedLabel(n.role),
    // hardwareName() once gave model 0 as "UNSET"; it means not known.
    hw: n.hw === 'UNSET' ? null : savedLabel(n.hw),
    firstHeard: savedNumber(n.firstHeard) ?? lastHeard,
    lastHeard,
    pos: savedPosition(n.pos, opt.positionBounds),
    telemetry: savedTelemetry(n.telemetry),
    heardBy,
  };
}

/**
 * A saved [id, gateway] pair rebuilt from its last-upload time and its
 * checked upload counts, or null without a node id and that time.
 * @param {unknown} value
 * @returns {[string, Gateway] | null}
 */
function savedGateway(value) {
  if (!Array.isArray(value)) return null;
  const [savedId, g] = value;
  const id = cleanNodeId(savedId);
  const lastUpload = g && typeof g === 'object' ? savedNumber(g.lastUpload) : null;
  if (id === null || id !== savedId || lastUpload === null) return null;
  return [id, { lastUpload, uploads: savedUploads(g.uploads) }];
}

/**
 * Copy saved [id, time] pairs into `map`, keeping those with a finite time
 * whose id `accept(id)` allows. A missing or malformed list restores nothing,
 * and an entry that is not a [string, number] pair is skipped.
 * @param {Map<string, number>} map
 * @param {unknown} saved
 * @param {(id: string) => boolean} [accept]
 */
export function restoreTimes(map, saved, accept = () => true) {
  if (!Array.isArray(saved)) return;
  for (const entry of saved) {
    if (!Array.isArray(entry)) continue;
    const [id, ms] = entry;
    if (typeof id === 'string' && savedNumber(ms) !== null && accept(id)) map.set(id, ms);
  }
}

/**
 * Copy saved [id, block starts] pairs into `map` as sets, keeping the finite
 * times of those whose id `accept(id)` allows. Malformed input is skipped as
 * in restoreTimes.
 * @param {Map<string, Set<number>>} map
 * @param {unknown} saved
 * @param {(id: string) => boolean} accept
 */
function restoreBlocks(map, saved, accept) {
  if (!Array.isArray(saved)) return;
  for (const entry of saved) {
    if (!Array.isArray(entry)) continue;
    const [id, blocks] = entry;
    if (typeof id === 'string' && Array.isArray(blocks) && accept(id)) map.set(id, new Set(blocks.filter(Number.isFinite)));
  }
}

/**
 * A node's payload decoded by `decode`, or null when it is malformed: one
 * node's bad payload must not break ingestion. Only the decode is guarded;
 * an error in the store's own code after it is a bug, and reaches the
 * caller (server.mjs logs it as one).
 * @template T
 * @param {(payload: Buffer) => T} decode
 * @param {Buffer} payload
 * @returns {T | null}
 */
function decodeSafely(decode, payload) {
  try {
    return decode(payload);
  } catch {
    return null;
  }
}

/**
 * The status store. `infrastructure` is the raw infrastructure.json `sites`
 * list and `locations` the raw site-locations.json `locations` list, both
 * checked here (locations.mjs); `root` is the MQTT topic root uploads arrive
 * under, `now` the clock, and `warn` where problems with the lists are
 * reported.
 * @param {{ infrastructure?: unknown, locations?: unknown, root?: string, now?: () => number,
 *   options?: Partial<StoreOptions>, warn?: (message: string) => void }} [config]
 */
export function createStore({ infrastructure = [], locations = [], root = 'msh/US/SC/LoCo', now = () => Date.now(), options = {}, warn = () => {} } = {}) {
  const opt = resolveOptions(options);
  /** @type {Map<string, InfrastructureSite>} */
  const infra = new Map(cleanInfrastructure(infrastructure, { warn }).map((s) => [s.id, s]));
  // Owner-opted-in approximate locations (site-locations.json), already rounded.
  const siteLocations = cleanLocations(locations, { bounds: opt.positionBounds, warn });
  const siteIds = new Set(siteLocations.map((l) => l.id));
  // A listed site is one on either list (infrastructure.json or
  // site-locations.json); an infrastructure site is one in infrastructure.json
  // only. Listed sites keep their node and gateway entries: neither prune()
  // nor a full map drops them, so a quiet site reads "down", not "unseen".
  /** @param {string} id */
  const isListedSite = (id) => infra.has(id) || siteIds.has(id);

  /** @type {Map<string, MeshNode>} */
  const nodes = new Map();
  /** @type {Map<string, Gateway>} */
  const gateways = new Map();
  // Packets per hour, each counted once (traffic.mjs).
  const traffic = createTraffic({ maxSeen: opt.maxSeen, dedupeMs: opt.dedupeMinutes * MINUTE });
  // infra id -> Set(blockStart ms) of blocks the node was heard in
  /** @type {Map<string, Set<number>>} */
  const infraBlocks = new Map();
  // infra id -> last time gateway uploads showed it heard: its own packet, its
  // own upload, or a relay credited to it (and, from load(), its restored node
  // and gateway entries). Where the summary reads "heard by gateways" for an
  // infrastructure site; a site only in site-locations.json goes by its own
  // node and gateway entries instead. Saved as infraLast.
  /** @type {Map<string, number>} */
  const infraGatewayHeard = new Map();
  // infra id -> last time a LoCoMesh feeder's node heard it over the air. Kept
  // apart from infraGatewayHeard so the page can say where the evidence came from.
  // Saved as infraFeed.
  /** @type {Map<string, number>} */
  const infraFeederHeard = new Map();
  // When a feeder last sent a usable report: one that passed the checks
  // (feedRx, feedNodedb), whether or not it credited a site. The page only
  // mentions feeder evidence once there has been one. Empty, malformed or
  // via_mqtt-only reports are ignored and leave it alone.
  /** @type {number | null} */
  let lastFeedAt = null;
  /** @type {number | null} */
  let lastMessageAt = null;
  let startedAt = now();
  // infra id -> when this collector started tracking the site, so a site that
  // is never heard ages from "unseen" to "down" instead of staying grey forever
  const infraSince = new Map([...infra.keys()].map((id) => [id, startedAt]));
  // site-locations id -> when this collector started tracking it, for the same
  // "unseen" to "down" ageing (sites also in infrastructure.json use infraSince)
  const siteSince = new Map([...siteIds].map((id) => [id, startedAt]));

  // last id byte -> Set(ids) of every infrastructure site, known node and
  // known gateway, so a relay byte is resolved without scanning every node
  /** @type {Map<number, Set<string>>} */
  const byByte = new Map();
  /** @param {string} id */
  function indexAdd(id) {
    const b = lastByte(id);
    const set = byByte.get(b);
    if (set) set.add(id);
    else byByte.set(b, new Set([id]));
  }
  /** @param {string} id */
  function indexDrop(id) {
    if (nodes.has(id) || gateways.has(id) || infra.has(id)) return;
    const b = lastByte(id);
    const set = byByte.get(b);
    if (set?.delete(id) && !set.size) byByte.delete(b);
  }
  for (const id of infra.keys()) indexAdd(id);

  // `nodes` and `gateways` are kept in least-recently-heard-first order: an
  // entry is moved to the end each time it is heard (touch), so the first
  // entry that is not a listed site is the one to evict when the map is full.
  /**
   * @template V
   * @param {Map<string, V>} map
   * @param {string} id
   * @param {V} value
   */
  function touch(map, id, value) {
    map.delete(id);
    map.set(id, value);
    indexAdd(id);
  }
  /**
   * @param {Map<string, unknown>} map
   * @param {number} max
   * @param {string} justTouched the entry just added or heard, never the one evicted
   */
  function evict(map, max, justTouched) {
    if (map.size <= max) return;
    for (const id of map.keys()) {
      if (isListedSite(id) || id === justTouched) continue;
      map.delete(id);
      indexDrop(id);
      if (map.size <= max) return;
    }
  }

  /**
   * The node `id`, created if new, heard at `t`: its lastHeard set and moved
   * to the most recently heard end of `nodes`; a full map evicts the least
   * recently heard node to make room.
   * @param {string} id
   * @param {number} t
   * @returns {MeshNode}
   */
  function touchNode(id, t) {
    const n = nodes.get(id) ?? { id, longName: null, shortName: null, role: null, hw: null, firstHeard: t, lastHeard: t, pos: null, telemetry: null, heardBy: {} };
    n.lastHeard = t; // a node already known was last heard earlier
    touch(nodes, id, n);
    evict(nodes, opt.maxNodes, id);
    return n;
  }

  /**
   * Keep the position only when it is a real coordinate inside the region.
   * @param {MeshNode} n
   * @param {number | null} lat
   * @param {number | null} lon
   * @param {number} t
   */
  function setPosition(n, lat, lon, t) {
    // inRegion rejects null itself; the null checks only narrow the type for roundPosition.
    if (lat !== null && lon !== null && inRegion(lat, lon, opt.positionBounds)) n.pos = { lat: roundPosition(lat), lon: roundPosition(lon), at: t };
  }
  /**
   * @param {MeshNode} n
   * @param {unknown} longName
   * @param {unknown} shortName
   */
  function setNames(n, longName, shortName) {
    const long = cleanName(longName, NAME_MAX.long);
    const short = cleanName(shortName, NAME_MAX.short);
    if (long) n.longName = long;
    if (short) n.shortName = short;
  }
  /**
   * NodeInfo and map reports both describe the node itself.
   * @param {MeshNode} n
   * @param {{ longName: string, shortName: string, role: number, hwModel: number }} u
   */
  function setIdentity(n, u) {
    setNames(n, u.longName, u.shortName);
    n.role = roleName(u.role);
    n.hw = hardwareName(u.hwModel);
  }

  /**
   * @param {string} id
   * @param {number} t
   */
  function markBlock(id, t) {
    const blocks = infraBlocks.get(id);
    if (blocks) blocks.add(blockStart(t));
    else infraBlocks.set(id, new Set([blockStart(t)]));
  }

  /**
   * Mark the infrastructure site `id` heard at `t` in `heard`
   * (infraGatewayHeard or infraFeederHeard) and in its activity. Returns
   * whether `id` is an infrastructure site; anything else is left alone.
   * @param {Map<string, number>} heard
   * @param {string} id
   * @param {number} t
   */
  function markHeard(heard, id, t) {
    if (!infra.has(id)) return false;
    heard.set(id, Math.max(heard.get(id) ?? 0, t));
    markBlock(id, t);
    return true;
  }

  // Last byte of each infrastructure node, for crediting relays. Candidates
  // for a byte are every infrastructure site plus every node heard, or uploading as a
  // gateway, in the last activeHours (a node heard once and then gone quiet
  // stops competing once it leaves that window). The uploading gateway and the
  // packet's sender are never candidates: neither can be the last relay into
  // that gateway.
  //
  // One candidate: it gets the credit if it is a site. Several: the relay is
  // the last hop into the gateway, so prefer the candidate with evidence of
  // reaching that gateway in one hop, namely its own packets uploaded by that
  // gateway at 0 hops (heardBy[gw].hops === 0). That evidence must be as fresh
  // as "up" itself (routerUpHours): a credit marks the site heard now, so an
  // older direct reception would let a site that has gone off air keep
  // winning ties and showing up.
  //
  // Only a clear winner is credited (links.mjs pickRelay): exactly one
  // candidate with that evidence, and no other candidate that might also be
  // one hop from the gateway (oneHopEvidence 'maybe'). Otherwise the byte
  // stays ambiguous. A credited relay only marks the site as heard (last
  // heard and activity); it never adds a heardBy link, so a credit can never
  // become evidence for a later one.
  //
  // Candidates come from byByte, so the cost is the ids sharing that byte,
  // not every node the collector knows.
  /**
   * @param {number} byte
   * @param {number} t
   * @param {string | null} gw
   * @param {string | null} from
   */
  function relayCandidates(byte, t, gw, from) {
    const since = t - opt.activeHours * HOUR;
    const matches = [];
    for (const id of byByte.get(byte) ?? []) {
      if (id === gw || id === from) continue;
      if (infra.has(id) || (nodes.get(id)?.lastHeard ?? -Infinity) >= since || (gateways.get(id)?.lastUpload ?? -Infinity) >= since) matches.push(id);
    }
    return matches;
  }
  /**
   * @param {number} byte
   * @param {number} t
   * @param {string | null} gw
   * @param {string | null} from
   */
  function relayOwner(byte, t, gw, from) {
    const windows = { upMs: opt.routerUpHours * HOUR, activeMs: opt.activeHours * HOUR };
    const evidenceOf = gw ? (/** @type {string} */ id) => oneHopEvidence(nodes.get(id)?.heardBy?.[gw], t, windows) : null;
    const owner = pickRelay(relayCandidates(byte, t, gw, from), evidenceOf);
    return owner && infra.has(owner) ? owner : null;
  }

  /**
   * @param {MeshNode} n
   * @param {MeshData} data
   * @param {number} t
   */
  function applyData(n, data, t) {
    if (data.portnum === PORTNUM.NODEINFO_APP) {
      const u = decodeSafely(decodeUser, data.payload);
      if (u) setIdentity(n, u);
    } else if (data.portnum === PORTNUM.POSITION_APP) {
      const p = decodeSafely(decodePosition, data.payload);
      if (p) setPosition(n, p.lat, p.lon, t);
    } else if (data.portnum === PORTNUM.TELEMETRY_APP) {
      const tm = decodeSafely(decodeTelemetry, data.payload);
      const m = tm && (tm.device ?? tm.local);
      if (m && m.channelUtilization !== null) {
        n.telemetry = { channelUtilization: round1(m.channelUtilization), airUtilTx: round1(m.airUtilTx), at: t };
      }
    }
  }

  /**
   * @param {MeshNode} n
   * @param {MeshData | null} data
   * @param {number} t
   */
  function applyMapReport(n, data, t) {
    if (data?.portnum !== PORTNUM.MAP_REPORT_APP) return;
    // A malformed map report still counts as hearing the node.
    const r = decodeSafely(decodeMapReport, data.payload);
    if (!r) return;
    setIdentity(n, r);
    setPosition(n, r.lat, r.lon, t);
  }

  /**
   * The gateway uploaded something at `t`.
   * @param {string} gw
   * @param {number} t
   */
  function recordUpload(gw, t) {
    const g = gateways.get(gw) ?? { lastUpload: t, uploads: {} };
    g.lastUpload = t; // a gateway already known last uploaded earlier
    touch(gateways, gw, g);
    evict(gateways, opt.maxGateways, gw);
    const hk = hourStart(t);
    g.uploads[hk] = (g.uploads[hk] ?? 0) + 1;
    markHeard(infraGatewayHeard, gw, t);
  }

  /**
   * @param {MeshNode} n
   * @param {string} gw
   * @param {number | null} hops
   * @param {number} t
   */
  function recordLink(n, gw, hops, t) {
    const prev = n.heardBy[gw];
    n.heardBy[gw] = nextLink(prev, hops, t, opt.activeHours * HOUR);
    if (!prev) trimLinks(n.heardBy, opt.maxHeardBy);
  }

  /**
   * The relay byte names whoever transmitted the copy the gateway heard. A
   * packet that came straight from its sender (0 hops), or whose hop count is
   * unknown (null), has no relay to credit.
   * @param {MeshPacket} p
   * @param {number | null} hops
   * @param {number} t
   * @param {string | null} gw
   * @param {string} from
   */
  function creditRelay(p, hops, t, gw, from) {
    if (p.relayNode === undefined || !hops) return;
    const owner = relayOwner(p.relayNode & 0xff, t, gw, from);
    if (owner) markHeard(infraGatewayHeard, owner, t);
  }

  /**
   * Ingest one MQTT message.
   * @param {string} topic
   * @param {Upload | null | undefined} envelope
   * @returns {IngestResult}
   */
  function ingest(topic, envelope) {
    const t = now();
    const where = parseTopic(topic, root);
    if (!where || !envelope?.packet) return { ignored: true };
    const p = envelope.packet;
    // A packet with no single sender (no `from`, or broadcast) is malformed:
    // ignored outright, as one with no packet is, so it adds no node, link,
    // relay credit, packet count or gateway upload, and leaves lastMessageAt
    // (the last usable upload) alone. feedNodeId refuses the same ids.
    const from = senderId(p.from);
    if (!from) return { ignored: true };
    lastMessageAt = t;
    const gw = uploaderOf(where, envelope);

    if (gw) recordUpload(gw, t);
    const n = touchNode(from, t);
    markHeard(infraGatewayHeard, from, t);

    if (where.kind === 'map') {
      applyMapReport(n, p.decoded, t);
      return { map: true, from };
    }

    const hops = hopCount(p.hopStart, p.hopLimit);
    if (gw) recordLink(n, gw, hops, t);
    creditRelay(p, hops, t, gw, from);
    const first = traffic.countPacket(`${from}:${p.id}`, hops, t);

    const data = publicData(where, p);
    if (data) {
      if (first && data.portnum === PORTNUM.TEXT_MESSAGE_APP) traffic.countText(t);
      applyData(n, data, t);
    }
    return { from, gateway: gw, channel: where.channel, first, decoded: data?.portnum ?? null };
  }

  const retentionMs = () => opt.retentionDays * DAY;

  /**
   * One reception reported by a feeder's node.
   * @param {FeedReport} msg
   * @param {number} t
   * @returns {FeedResult}
   */
  function feedRx(msg, t) {
    const from = feedNodeId(msg.from);
    if (!from) return { ignored: true, reason: 'no sender' };
    if (msg.via_mqtt) return { ignored: true, reason: 'via_mqtt' };
    if (!hasSignal(msg.snr) && !hasSignal(msg.rssi)) return { ignored: true, reason: 'no signal report' };
    const heard = feedTime(msg.ts, t, retentionMs());
    if (heard === null) return { ignored: true, reason: 'no usable timestamp' };
    lastFeedAt = t;
    return { from, credited: markHeard(infraFeederHeard, from, heard) };
  }

  /**
   * A feeder node's whole node database: credit the sites it heard directly.
   * @param {FeedReport} msg
   * @param {number} t
   * @returns {FeedResult}
   */
  function feedNodedb(msg, t) {
    if (!Array.isArray(msg.nodes)) return { ignored: true, reason: 'no node list' };
    const credited = [];
    let usable = false;
    for (const n of msg.nodes.slice(0, FEED_NODES_MAX)) {
      if (!n || typeof n !== 'object' || n.via_mqtt) continue;
      const id = feedNodeId(n.id);
      if (!id) continue;
      const heard = feedTime(n.last_heard, t, retentionMs());
      if (heard === null) continue;
      // An entry that passes these checks makes the report usable, as an rx
      // report from a node that is not a site still is.
      usable = true;
      if (markHeard(infraFeederHeard, id, heard)) credited.push(id);
    }
    if (!usable) return { ignored: true, reason: 'no usable entry' };
    lastFeedAt = t;
    return { credited };
  }

  /**
   * Ingest one LoCoMesh feeder report: JSON on <prefix>/<member>/rx or
   * <prefix>/<member>/nodedb. Only infrastructure sites are credited, and only
   * for reception over the air: via_mqtt copies, and rx copies with neither SNR
   * nor RSSI (MQTT downlinks injected into the feeder's node), are ignored.
   * A reception is dated by the feeder's own clock (rx `ts`, nodedb
   * `last_heard`), not by when the report arrives: feeders spool reports while
   * offline and send them later. Feeder reports never add nodes, gateways or packet counts; those stay
   * "heard by gateways".
   * @param {string} topic
   * @param {unknown} msg
   * @returns {FeedResult}
   */
  function ingestFeed(topic, msg) {
    const t = now();
    const kind = String(topic).split('/').at(-1);
    if (!msg || typeof msg !== 'object') return { ignored: true, reason: 'not an object' };
    if (kind === 'rx') return feedRx(msg, t);
    if (kind === 'nodedb') return feedNodedb(msg, t);
    return { ignored: true, reason: 'unknown report' };
  }

  /**
   * @param {number} cutoff
   * @param {number} linkCutoff
   */
  function pruneNodes(cutoff, linkCutoff) {
    for (const [id, n] of nodes) {
      if (n.lastHeard < cutoff && !isListedSite(id)) {
        nodes.delete(id);
        indexDrop(id);
        continue;
      }
      for (const [gw, v] of Object.entries(n.heardBy)) if (v.at < linkCutoff) delete n.heardBy[gw];
    }
  }

  /** @param {number} cutoff */
  function pruneGateways(cutoff) {
    for (const [id, g] of gateways) {
      if (g.lastUpload < cutoff && !isListedSite(id)) {
        gateways.delete(id);
        indexDrop(id);
      } else for (const k of Object.keys(g.uploads)) if (Number(k) < cutoff) delete g.uploads[k];
    }
  }

  /** Drop everything older than the retention window. Call periodically. */
  function prune() {
    const t = now();
    const cutoff = t - retentionMs();
    traffic.prune(t, cutoff);
    // A gateway link is only ever read inside the active window.
    pruneNodes(cutoff, t - opt.activeHours * HOUR);
    pruneGateways(cutoff);
    for (const set of infraBlocks.values()) for (const b of set) if (b < cutoff) set.delete(b);
  }

  /** The public JSON served at /api/status/summary (summary.mjs buildSnapshot). */
  function snapshot() {
    return buildSnapshot(
      { nodes, gateways, hours: traffic.hours, infra, siteLocations, infraBlocks, infraGatewayHeard, infraFeederHeard, infraSince, siteSince, startedAt, lastMessageAt, lastFeedAt },
      now(),
      opt,
    );
  }

  /**
   * Plain-object state for persistence across restarts.
   * @returns {SavedState}
   */
  function serialize() {
    return {
      version: SAVED_STATE_VERSION,
      startedAt,
      lastMessageAt,
      nodes: [...nodes.values()],
      gateways: [...gateways.entries()],
      hours: traffic.serialize(),
      infraBlocks: [...infraBlocks.entries()].map(([id, set]) => [id, [...set]]),
      infraLast: [...infraGatewayHeard.entries()],
      infraSince: [...infraSince.entries()],
      siteSince: [...siteSince.entries()],
      infraFeed: [...infraFeederHeard.entries()],
      lastFeedAt,
    };
  }

  // Saved state is held to the same limits as live traffic: every node and
  // gateway is rebuilt field by field (savedNode, savedGateway), and entries
  // go in oldest first so the caps keep the most recently heard (state saved
  // under larger caps may hold more than is now allowed).
  /** @param {unknown} saved */
  function restoreNodes(saved) {
    const list = (Array.isArray(saved) ? saved : []).map((v) => savedNode(v, opt)).filter((n) => n !== null).sort((a, b) => a.lastHeard - b.lastHeard);
    for (const n of list) {
      touch(nodes, n.id, n);
      evict(nodes, opt.maxNodes, n.id);
    }
  }

  /** @param {unknown} saved */
  function restoreGateways(saved) {
    const list = (Array.isArray(saved) ? saved : []).map(savedGateway).filter((e) => e !== null).sort((a, b) => a[1].lastUpload - b[1].lastUpload);
    for (const [id, g] of list) {
      touch(gateways, id, g);
      evict(gateways, opt.maxGateways, id);
    }
  }

  /** @param {Record<string, unknown>} state */
  function restoreSiteState(state) {
    restoreBlocks(infraBlocks, state.infraBlocks, (id) => infra.has(id));
    // Live traffic only ever records infrastructure sites in these maps; saved entries
    // for a site no longer listed (or a damaged id) are left out the same way.
    restoreTimes(infraGatewayHeard, state.infraLast, (id) => infra.has(id));
    // A site heard as an ordinary node or gateway before it was listed has
    // that evidence in its node or gateway entry; carry it over, so that
    // infraGatewayHeard alone says when gateways last heard each site.
    for (const id of infra.keys()) {
      const heard = Math.max(infraGatewayHeard.get(id) ?? 0, nodes.get(id)?.lastHeard ?? 0, gateways.get(id)?.lastUpload ?? 0);
      if (heard) infraGatewayHeard.set(id, heard);
    }
    // A site missing from the saved lists was just added, and keeps the time
    // set when the store was created.
    restoreTimes(infraSince, state.infraSince, (id) => infra.has(id));
    restoreTimes(siteSince, state.siteSince, (id) => siteIds.has(id));
    restoreTimes(infraFeederHeard, state.infraFeed, (id) => infra.has(id));
  }

  /**
   * Restore what serialize() saved, read back from JSON. Returns false,
   * changing nothing, for anything that is not saved state of this version.
   * @param {unknown} state
   */
  function load(state) {
    if (!state || typeof state !== 'object') return false;
    const saved = /** @type {Record<string, unknown>} */ (state);
    if (saved.version !== SAVED_STATE_VERSION) return false;
    startedAt = savedNumber(saved.startedAt) ?? startedAt;
    lastMessageAt = savedNumber(saved.lastMessageAt);
    restoreNodes(saved.nodes);
    restoreGateways(saved.gateways);
    traffic.restore(saved.hours);
    restoreSiteState(saved);
    lastFeedAt = savedNumber(saved.lastFeedAt);
    prune();
    return true;
  }

  return {
    ingest,
    ingestFeed,
    prune,
    snapshot,
    serialize,
    load,
    get size() {
      return { nodes: nodes.size, gateways: gateways.size, ...traffic.size };
    },
  };
}
