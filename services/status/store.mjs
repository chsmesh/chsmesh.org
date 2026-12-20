// Rolling network-status state built from MQTT uploads, and the public
// snapshot served to /status. Pure: no I/O, clock injected, so it is tested
// directly (test/status/store.test.mjs).
//
// Privacy rules applied in snapshot():
//   - message text is never stored or published, only counted
//   - positions are rounded to POSITION_DECIMALS (about 1 km)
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
// listed sites are labelled from infrastructure.json (or by id) rather than the mesh,
// names are cleaned (cleanName) and positions outside the region are dropped.

import { PORTNUM, DEFAULT_KEY, decryptPacket, decodeUser, decodePosition, decodeTelemetry, decodeMapReport, nodeId, roleName } from './mesh.mjs';
import { hardwareName } from './hardware.mjs';
import { cleanLocations, siteIcon, areaRadiusM } from './locations.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const POSITION_DECIMALS = 2;
export const BLOCK_HOURS = 3; // infrastructure activity is shown in 3-hour blocks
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

export const NAME_MAX = Object.freeze({ long: 40, short: 8 }); // characters kept of a node's names

const FEED_SKEW_MS = 5 * MINUTE; // a feeder clock this far ahead is still believed

const round = (x, d = POSITION_DECIMALS) => (x === null || x === undefined ? null : Math.round(x * 10 ** d) / 10 ** d);
const round1 = (x) => (x === null || x === undefined || Number.isNaN(x) ? null : Math.round(x * 10) / 10);
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// A gateway is named by its node id. Anything else in that slot (part of a
// channel name containing '/', for example) must never be stored.
const GATEWAY_ID = /^![0-9a-f]{8}$/;
const gatewayId = (s) => {
  const id = String(s ?? '').toLowerCase();
  return GATEWAY_ID.test(id) ? id : '';
};

// C0 and C1 control characters, DEL, the line and paragraph separators, and
// the Unicode bidi controls (ALM, LRM, RLM, embeddings, overrides, isolates).
// A node name carrying these could reorder or hide the text around it.
const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g;

/**
 * A name from the mesh made safe to show: control and bidi characters removed,
 * trimmed, and cut to `max` characters (code points, so an emoji is never
 * split). Returns '' when nothing usable is left.
 */
export function cleanName(s, max) {
  if (typeof s !== 'string') return '';
  return Array.from(s.replace(UNSAFE_NAME_CHARS, '').trim()).slice(0, max).join('').trim();
}

const validBounds = (b) =>
  !!b && [b.south, b.west, b.north, b.east].every(Number.isFinite) && b.south >= -90 && b.north <= 90 && b.west >= -180 && b.east <= 180 && b.south < b.north && b.west < b.east;

/**
 * Parse STATUS_POSITION_BOUNDS: "south,west,north,east" in degrees, or "off"
 * for no regional check (null). Returns undefined when it is not usable, so
 * the caller can warn and keep the default.
 */
export function parseBounds(text) {
  const s = String(text ?? '').trim().toLowerCase();
  if (s === 'off' || s === 'none') return null;
  const parts = s.split(',').map((x) => x.trim());
  if (parts.length !== 4 || parts.some((x) => x === '')) return undefined;
  const [south, west, north, east] = parts.map(Number);
  const b = { south, west, north, east };
  return validBounds(b) ? b : undefined;
}

const lastByte = (id) => parseInt(id.slice(1), 16) & 0xff;
// When a gateway link was last used. Old state stored the time alone.
const linkAt = (v) => (v && typeof v === 'object' ? v.at : v) ?? 0;

/**
 * Parse an upload topic under the root: <root>/2/e/<channel>/<gateway> or
 * <root>/2/map/... Returns null for anything else (JSON, stat, feeders).
 * The gateway is the last segment, so a channel name may contain '/'; it is
 * null unless it is a node id.
 */
export function parseTopic(topic, root) {
  if (!topic.startsWith(`${root}/`)) return null;
  const parts = topic.slice(root.length + 1).split('/');
  if (parts[0] !== '2') return null;
  if (parts[1] === 'e' && parts.length >= 4) {
    return { kind: 'packet', channel: parts.slice(2, -1).join('/'), gateway: gatewayId(parts.at(-1)) || null };
  }
  if (parts[1] === 'map') return { kind: 'map' };
  return null;
}

export function createStore({ infrastructure = [], locations = [], root = 'msh/US/SC/LoCo', now = () => Date.now(), options = {}, warn = () => {} } = {}) {
  const opt = { ...DEFAULTS, ...Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)) };
  for (const k of ['maxNodes', 'maxGateways', 'maxHeardBy', 'maxSeen', 'maxSnapshotNodes']) {
    if (!Number.isInteger(opt[k]) || opt[k] < 1) opt[k] = DEFAULTS[k];
  }
  if (opt.positionBounds !== null && !validBounds(opt.positionBounds)) opt.positionBounds = DEFAULTS.positionBounds;
  const infra = new Map(infrastructure.map((s) => [s.id.toLowerCase(), s]));
  // Owner-opted-in approximate locations (site-locations.json), already rounded.
  const siteLocations = cleanLocations(locations, { bounds: opt.positionBounds, warn });
  const siteIds = new Set(siteLocations.map((l) => l.id));
  // Sites on either list keep their node and gateway entries: neither prune()
  // nor a full map drops them, so a quiet site reads "down", not "unseen".
  const kept = (id) => infra.has(id) || siteIds.has(id);

  // node id -> { id, longName, shortName, role, hw, firstHeard, lastHeard, pos, telemetry,
  //              heardBy: {gw: { at, hops, hopsAt }} } (hops = fewest relays that gateway saw
  //              in the active window, hopsAt = when it saw that count)
  const nodes = new Map();
  // gateway id -> { lastUpload, uploads: {hourStart: n} }
  const gateways = new Map();
  // hourStart -> { packets, text, hops: [0..7] }  (no per-channel counts: channel
  // names, private ones included, are neither published nor kept on disk)
  const hours = new Map();
  // infra id -> Set(blockStart ms) of blocks the node was heard in
  const infraBlocks = new Map();
  // infra id -> last time it was heard in any way (own packet, gateway upload, relay)
  const infraLast = new Map();
  // infra id -> last time a LoCoMesh feeder's node heard it over the air. Kept
  // apart from infraLast so the page can say where the evidence came from.
  const infraFeed = new Map();
  let lastFeedAt = null;
  // packet key -> first seen ms, for counting each packet once across gateways
  const seen = new Map();
  let lastMessageAt = null;
  let startedAt = now();
  // infra id -> when this collector started tracking the site, so a site that
  // is never heard ages from "unseen" to "down" instead of staying grey forever
  const infraSince = new Map([...infra.keys()].map((id) => [id, startedAt]));
  // site-locations id -> when this collector started tracking it, for the same
  // "unseen" to "down" ageing (sites also in infrastructure.json use infraSince)
  const siteSince = new Map([...siteIds].map((id) => [id, startedAt]));

  // last id byte -> Set(ids) of every listed site, known node and known
  // gateway, so a relay byte is resolved without scanning every node
  const byByte = new Map();
  const indexAdd = (id) => {
    const b = lastByte(id);
    if (!byByte.has(b)) byByte.set(b, new Set());
    byByte.get(b).add(id);
  };
  const indexDrop = (id) => {
    if (nodes.has(id) || gateways.has(id) || infra.has(id)) return;
    const b = lastByte(id);
    const set = byByte.get(b);
    if (set?.delete(id) && !set.size) byByte.delete(b);
  };
  for (const id of infra.keys()) indexAdd(id);

  const hourStart = (t) => Math.floor(t / HOUR) * HOUR;
  const blockStart = (t) => Math.floor(t / (BLOCK_HOURS * HOUR)) * BLOCK_HOURS * HOUR;

  // `nodes` and `gateways` are kept in least-recently-heard-first order: an
  // entry is moved to the end each time it is heard (touch), so the first
  // entry that is not a listed site is the one to evict when the map is full.
  const touch = (map, id, value) => {
    map.delete(id);
    map.set(id, value);
    indexAdd(id);
  };
  const evict = (map, max, keep) => {
    if (map.size <= max) return;
    for (const id of map.keys()) {
      if (kept(id) || id === keep) continue;
      map.delete(id);
      indexDrop(id);
      if (map.size <= max) return;
    }
  };

  const node = (id, t) => {
    const n = nodes.get(id) ?? { id, longName: null, shortName: null, role: null, hw: null, firstHeard: t, lastHeard: t, pos: null, telemetry: null, heardBy: {} };
    touch(nodes, id, n);
    evict(nodes, opt.maxNodes, id);
    return n;
  };

  // Drop the links used longest ago until at most `max` remain.
  const trimLinks = (heardBy, max) => {
    const keys = Object.keys(heardBy);
    if (keys.length <= max) return;
    keys.sort((a, b) => linkAt(heardBy[a]) - linkAt(heardBy[b]));
    for (const k of keys.slice(0, keys.length - max)) delete heardBy[k];
  };

  // A position is kept only when it is a real coordinate inside the region.
  const validPosition = (lat, lon) => {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return false;
    const b = opt.positionBounds;
    return !b || (lat >= b.south && lat <= b.north && lon >= b.west && lon <= b.east);
  };
  const setNames = (n, longName, shortName) => {
    const long = cleanName(longName, NAME_MAX.long);
    const short = cleanName(shortName, NAME_MAX.short);
    if (long) n.longName = long;
    if (short) n.shortName = short;
  };

  const hour = (t) => {
    const k = hourStart(t);
    let h = hours.get(k);
    if (!h) {
      h = { packets: 0, text: 0, hops: [0, 0, 0, 0, 0, 0, 0, 0] };
      hours.set(k, h);
    }
    return h;
  };

  const markBlock = (id, t) => {
    if (!infraBlocks.has(id)) infraBlocks.set(id, new Set());
    infraBlocks.get(id).add(blockStart(t));
  };

  const markInfra = (id, t) => {
    if (!infra.has(id)) return;
    infraLast.set(id, Math.max(infraLast.get(id) ?? 0, t));
    markBlock(id, t);
  };

  const markFeed = (id, t) => {
    if (!infra.has(id)) return false;
    infraFeed.set(id, Math.max(infraFeed.get(id) ?? 0, t));
    markBlock(id, t);
    return true;
  };

  const feedNodeId = (v) => {
    if (typeof v === 'number') return Number.isInteger(v) && v > 0 && v < 0xffffffff ? nodeId(v) : null;
    const s = String(v ?? '').toLowerCase();
    return GATEWAY_ID.test(s) ? s : null;
  };
  // A feeder's own timestamp (epoch seconds) as ms, or null when it is missing,
  // ahead of our clock by more than the allowed skew, or older than retention.
  // Feeders spool reports while offline and send them later, so the time a
  // report arrives says nothing about when the reception happened.
  const feedTime = (seconds, t) => {
    const ms = Number(seconds) * 1000;
    if (!Number.isFinite(ms) || ms <= 0 || ms > t + FEED_SKEW_MS || t - ms > opt.retentionDays * DAY) return null;
    return Math.min(ms, t);
  };
  const signal = (x) => typeof x === 'number' && Number.isFinite(x) && x !== 0;

  // Last byte of each infrastructure node, for crediting relays. Candidates
  // for a byte are every listed site plus every node heard, or uploading as a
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
  // Only a clear winner is credited: exactly one candidate with that evidence,
  // and no other candidate that might also be one hop from the gateway. A
  // candidate might be when the gateway heard it inside the active window
  // either directly but too long ago to count, or with an unknown hop count
  // (hop_start 0, which includes nodes set to hop limit 0 that can only
  // arrive directly). Otherwise the byte stays ambiguous. A credited relay
  // only marks the site as heard (last heard and activity); it never adds a
  // heardBy link, so a credit can never become evidence for a later one.
  //
  // Candidates come from byByte, so the cost is the ids sharing that byte,
  // not every node the collector knows.
  const oneHopEvidence = (id, gw, t) => {
    const h = nodes.get(id)?.heardBy?.[gw];
    if (!h || typeof h !== 'object') return 'no';
    if (h.hops === 0 && (h.hopsAt ?? h.at) >= t - opt.routerUpHours * HOUR) return 'yes';
    if ((h.hops === 0 || h.hops === null) && h.at >= t - opt.activeHours * HOUR) return 'maybe';
    return 'no';
  };

  const relayOwner = (byte, t, gw = null, from = null) => {
    const since = t - opt.activeHours * HOUR;
    const matches = [];
    for (const id of byByte.get(byte) ?? []) {
      if (id === gw || id === from) continue;
      if (infra.has(id) || nodes.get(id)?.lastHeard >= since || gateways.get(id)?.lastUpload >= since) matches.push(id);
    }
    let owner = null;
    if (matches.length === 1) owner = matches[0];
    else if (matches.length > 1 && gw) {
      const near = matches.map((id) => [id, oneHopEvidence(id, gw, t)]).filter(([, e]) => e !== 'no');
      if (near.length === 1 && near[0][1] === 'yes') owner = near[0][0];
    }
    return owner && infra.has(owner) ? owner : null;
  };

  function applyData(n, data, t) {
    try {
      if (data.portnum === PORTNUM.NODEINFO_APP) {
        const u = decodeUser(data.payload);
        setNames(n, u.longName, u.shortName);
        n.role = roleName(u.role);
        n.hw = hardwareName(u.hwModel);
      } else if (data.portnum === PORTNUM.POSITION_APP) {
        const p = decodePosition(data.payload);
        if (validPosition(p.lat, p.lon)) n.pos = { lat: round(p.lat), lon: round(p.lon), at: t };
      } else if (data.portnum === PORTNUM.TELEMETRY_APP) {
        const tm = decodeTelemetry(data.payload);
        const m = tm.device ?? tm.local;
        if (m && m.channelUtilization !== null) {
          n.telemetry = { channelUtilization: round1(m.channelUtilization), airUtilTx: round1(m.airUtilTx), at: t };
        }
      }
    } catch {
      // A malformed payload from one node must not break ingestion.
    }
  }

  /** Ingest one MQTT message. Returns what was recorded, for tests and logs. */
  function ingest(topic, envelope) {
    const t = now();
    const where = parseTopic(topic, root);
    if (!where || !envelope?.packet) return { ignored: true };
    lastMessageAt = t;
    const p = envelope.packet;
    const from = nodeId(p.from);
    // The topic names the uploading gateway; fall back to the envelope's claim.
    const gw = (where.kind === 'packet' && where.gateway) || gatewayId(envelope.gatewayId);

    if (gw) {
      const g = gateways.get(gw) ?? { lastUpload: t, uploads: {} };
      touch(gateways, gw, g);
      evict(gateways, opt.maxGateways, gw);
      g.lastUpload = t;
      const hk = hourStart(t);
      g.uploads[hk] = (g.uploads[hk] ?? 0) + 1;
      markInfra(gw, t);
    }

    const n = node(from, t);
    n.lastHeard = t;
    markInfra(from, t);

    if (where.kind === 'map') {
      const data = p.decoded;
      if (data?.portnum === PORTNUM.MAP_REPORT_APP) {
        try {
          const r = decodeMapReport(data.payload);
          setNames(n, r.longName, r.shortName);
          n.role = roleName(r.role);
          n.hw = hardwareName(r.hwModel);
          if (validPosition(r.lat, r.lon)) n.pos = { lat: round(r.lat), lon: round(r.lon), at: t };
        } catch {}
      }
      return { map: true, from };
    }

    const hops = p.hopStart > 0 && p.hopStart >= p.hopLimit ? Math.min(p.hopStart - p.hopLimit, 7) : null;
    if (gw) {
      // Keep the fewest hops this gateway saw, but only while that best
      // observation (hopsAt) is itself inside the active window. Once it ages
      // out the current count replaces it, so a path that no longer exists
      // stops being reported.
      const prev = n.heardBy[gw];
      const prevHopsAt = prev && typeof prev === 'object' ? prev.hopsAt ?? prev.at : null;
      const keep = prevHopsAt !== null && prev.hops !== null && t - prevHopsAt < opt.activeHours * HOUR && (hops === null || prev.hops < hops);
      n.heardBy[gw] = keep ? { at: t, hops: prev.hops, hopsAt: prevHopsAt } : { at: t, hops, hopsAt: t };
      if (!prev) trimLinks(n.heardBy, opt.maxHeardBy);
    }

    // The relay byte names whoever transmitted the copy the gateway heard.
    if (p.relayNode !== undefined && hops !== null && hops > 0) {
      const owner = relayOwner(p.relayNode & 0xff, t, gw || null, from);
      if (owner) markInfra(owner, t);
    }

    const key = `${from}:${p.id}`;
    const first = !seen.has(key);
    if (first) {
      // Full: forget the oldest key (Map order is insertion order). At worst a
      // late second copy of that packet is counted again.
      if (seen.size >= opt.maxSeen) seen.delete(seen.keys().next().value);
      seen.set(key, t);
      const h = hour(t);
      h.packets++;
      if (hops !== null) h.hops[Math.min(hops, 7)]++;
    }

    // Only the public LongFast channel is decoded. Uploads arrive either
    // encrypted or, from gateways with encryption off, already decoded.
    let data = null;
    if (where.channel === 'LongFast') data = p.decoded ?? decryptPacket(p, DEFAULT_KEY);
    if (data) {
      if (first && data.portnum === PORTNUM.TEXT_MESSAGE_APP) hour(t).text++;
      applyData(n, data, t);
    }
    return { from, gateway: gw || null, channel: where.channel, first, decoded: data?.portnum ?? null };
  }

  /**
   * Ingest one LoCoMesh feeder report: JSON on <prefix>/<member>/rx or
   * <prefix>/<member>/nodedb. Only infrastructure sites are credited, and only
   * for reception over the air: via_mqtt copies, and rx copies with neither SNR
   * nor RSSI (MQTT downlinks injected into the feeder's node), are ignored.
   * A reception is dated by the feeder's own clock (rx `ts`, nodedb
   * `last_heard`), not by when the report arrives: feeders spool reports while
   * offline and send them later. Feeder reports never add nodes, gateways or packet counts; those stay
   * "heard by gateways". Returns what was credited, for tests and logs.
   */
  function ingestFeed(topic, msg) {
    const t = now();
    const kind = String(topic).split('/').at(-1);
    if (!msg || typeof msg !== 'object') return { ignored: true };
    if (kind === 'rx') {
      const from = feedNodeId(msg.from);
      if (!from) return { ignored: true, reason: 'no sender' };
      if (msg.via_mqtt) return { ignored: true, reason: 'via_mqtt' };
      if (!signal(msg.snr) && !signal(msg.rssi)) return { ignored: true, reason: 'no signal report' };
      const heard = feedTime(msg.ts, t);
      if (heard === null) return { ignored: true, reason: 'no usable timestamp' };
      lastFeedAt = t;
      return { from, credited: markFeed(from, heard) };
    }
    if (kind === 'nodedb') {
      const credited = [];
      for (const n of Array.isArray(msg.nodes) ? msg.nodes.slice(0, 1000) : []) {
        if (!n || typeof n !== 'object' || n.via_mqtt) continue;
        const id = feedNodeId(n.id);
        if (!id || !infra.has(id)) continue;
        const heard = feedTime(n.last_heard, t);
        if (heard === null) continue;
        markFeed(id, heard);
        credited.push(id);
      }
      lastFeedAt = t;
      return { credited };
    }
    return { ignored: true, reason: 'unknown report' };
  }

  /** Drop everything older than the retention window. Call periodically. */
  function prune() {
    const t = now();
    const cutoff = t - opt.retentionDays * DAY;
    for (const [k, v] of seen) if (t - v > opt.dedupeMinutes * MINUTE) seen.delete(k);
    for (const k of hours.keys()) if (k < cutoff) hours.delete(k);
    // A gateway link is only ever read inside the active window.
    const linkCutoff = t - opt.activeHours * HOUR;
    for (const [id, n] of nodes) {
      if (n.lastHeard < cutoff && !kept(id)) {
        nodes.delete(id);
        indexDrop(id);
        continue;
      }
      for (const [gw, v] of Object.entries(n.heardBy)) if (linkAt(v) < linkCutoff) delete n.heardBy[gw];
    }
    for (const [id, g] of gateways) {
      if (g.lastUpload < cutoff && !kept(id)) {
        gateways.delete(id);
        indexDrop(id);
      } else for (const k of Object.keys(g.uploads)) if (Number(k) < cutoff) delete g.uploads[k];
    }
    for (const set of infraBlocks.values()) for (const b of set) if (b < cutoff) set.delete(b);
  }

  const fewestHops = (n, since) => {
    const hs = Object.values(n.heardBy)
      .filter((v) => v && typeof v === 'object' && v.at >= since && v.hops !== null)
      .map((v) => v.hops);
    return hs.length ? Math.min(...hs) : null;
  };

  // A listed site is always shown under its configured name: the name a node
  // broadcasts is unauthenticated, so anyone could rename a site on the page.
  const label = (id) => infra.get(id)?.name || nodes.get(id)?.longName || id;

  /** The public JSON served at /api/status/summary. */
  function snapshot() {
    const t = now();
    const activeSince = t - opt.activeHours * HOUR;
    const active = [...nodes.values()].filter((n) => n.lastHeard >= activeSince);

    const hourly = [];
    for (let i = 23; i >= 0; i--) {
      const k = hourStart(t) - i * HOUR;
      const h = hours.get(k);
      hourly.push({ hour: new Date(k).toISOString(), packets: h?.packets ?? 0, text: h?.text ?? 0 });
    }
    const day = [...hours.entries()].filter(([k]) => k >= hourStart(t) - 23 * HOUR).map(([, h]) => h);
    const hops = [0, 0, 0, 0, 0, 0, 0, 0];
    for (const h of day) h.hops.forEach((v, i) => (hops[i] += v));

    const blocks = (7 * 24) / BLOCK_HOURS;
    const firstBlock = blockStart(t) - (blocks - 1) * BLOCK_HOURS * HOUR;
    const infrastructure = [...infra.values()].map((s) => {
      const id = s.id.toLowerCase();
      const n = nodes.get(id);
      const heard = infraBlocks.get(id) ?? new Set();
      const activity = [];
      for (let i = 0; i < blocks; i++) activity.push(heard.has(firstBlock + i * BLOCK_HOURS * HOUR) ? 1 : 0);
      // A site heard as an ordinary node or gateway before it was listed has no
      // infraLast entry yet, so that evidence counts too.
      const gatewaySeen = Math.max(infraLast.get(id) ?? 0, n?.lastHeard ?? 0, gateways.get(id)?.lastUpload ?? 0);
      const feederSeen = infraFeed.get(id) ?? 0;
      const lastSeen = Math.max(gatewaySeen, feederSeen) || null;
      const age = lastSeen ? t - lastSeen : Infinity;
      const unseen = t - (infraSince.get(id) ?? startedAt) <= opt.unseenGraceDays * DAY ? 'unseen' : 'down';
      return {
        id,
        name: s.name ?? label(id),
        area: s.area ?? null,
        role: n?.role ?? s.role ?? null,
        status: lastSeen === null ? unseen : age <= opt.routerUpHours * HOUR ? 'up' : age <= DAY ? 'stale' : 'down',
        lastHeard: lastSeen ? new Date(lastSeen).toISOString() : null,
        lastHeardSource: lastSeen === null ? null : feederSeen > gatewaySeen ? 'feeder' : 'gateway',
        activity,
        activityPct: Math.round((activity.reduce((a, b) => a + b, 0) / blocks) * 100),
        channelUtilization: n?.telemetry && t - n.telemetry.at < DAY ? n.telemetry.channelUtilization : null,
        pos: n?.pos ? { lat: n.pos.lat, lon: n.pos.lon } : null,
      };
    });

    // Listed routers and gateways at their owner-given, rounded location, drawn
    // even when quiet. A node not in site-locations.json is never placed here.
    const infraById = new Map(infrastructure.map((r) => [r.id, r]));
    const sites = siteLocations.map((loc) => {
      const site = infraById.get(loc.id);
      const g = gateways.get(loc.id);
      const lastSeen = site ? (site.lastHeard ? Date.parse(site.lastHeard) : null) : Math.max(nodes.get(loc.id)?.lastHeard ?? 0, g?.lastUpload ?? 0) || null;
      const age = lastSeen ? t - lastSeen : Infinity;
      const unseen = t - (siteSince.get(loc.id) ?? startedAt) <= opt.unseenGraceDays * DAY ? 'unseen' : 'down';
      return {
        id: loc.id,
        // The configured name, else the node id: the popup says the owner
        // shared this spot, so it never shows a name broadcast over the mesh.
        name: infra.get(loc.id)?.name || loc.id,
        kind: loc.kind,
        ...siteIcon(loc.kind, g ? t - g.lastUpload <= DAY : false),
        status: site ? site.status : lastSeen === null ? unseen : age <= opt.routerUpHours * HOUR ? 'up' : age <= DAY ? 'stale' : 'down',
        lastHeard: lastSeen ? new Date(lastSeen).toISOString() : null,
        pos: { ...loc.pos },
        approximate: true,
        precision: loc.precision,
        radiusM: areaRadiusM(loc.precision),
      };
    });

    const online = [...gateways.entries()].filter(([, g]) => t - g.lastUpload <= opt.gatewayOnlineMinutes * MINUTE);
    const gatewayList = [...gateways.entries()]
      .filter(([, g]) => t - g.lastUpload <= DAY)
      .map(([id, g]) => ({
        id,
        name: label(id),
        online: t - g.lastUpload <= opt.gatewayOnlineMinutes * MINUTE,
        lastUpload: new Date(g.lastUpload).toISOString(),
        uploads24h: Object.entries(g.uploads).filter(([k]) => Number(k) >= hourStart(t) - 23 * HOUR).reduce((a, [, v]) => a + v, 0),
      }))
      .sort((a, b) => b.uploads24h - a.uploads24h);

    const recentUtil = [...nodes.values()].filter((n) => n.telemetry && t - n.telemetry.at <= 2 * HOUR).map((n) => n.telemetry.channelUtilization);

    const roles = {};
    for (const n of active) {
      const r = n.role ?? 'UNKNOWN';
      roles[r] = (roles[r] ?? 0) + 1;
    }

    // Most recently heard first, at most maxSnapshotNodes. When that cuts the
    // list, listed sites stay on it; totals.activeNodes still counts everyone.
    const byRecent = (a, b) => b.lastHeard - a.lastHeard;
    let listed = [...active].sort(byRecent);
    if (listed.length > opt.maxSnapshotNodes) {
      const sites = listed.filter((n) => infra.has(n.id));
      const others = listed.filter((n) => !infra.has(n.id)).slice(0, Math.max(0, opt.maxSnapshotNodes - sites.length));
      listed = [...sites, ...others].sort(byRecent);
    }
    const nodeList = listed
      .map((n) => ({
        id: n.id,
        name: infra.get(n.id)?.name || n.longName,
        shortName: n.shortName,
        role: n.role,
        hw: n.hw,
        lastHeard: new Date(n.lastHeard).toISOString(),
        hops: fewestHops(n, activeSince),
        gateways: Object.values(n.heardBy).filter((v) => (v?.at ?? v) >= activeSince).length,
        pos: n.pos ? { lat: n.pos.lat, lon: n.pos.lon } : null,
        infrastructure: infra.has(n.id),
      }));

    const up = infrastructure.filter((r) => r.status === 'up').length;
    return {
      generatedAt: new Date(t).toISOString(),
      collectorSince: new Date(startedAt).toISOString(),
      lastMessageAt: lastMessageAt ? new Date(lastMessageAt).toISOString() : null,
      scope:
        'Nodes heard by gateways uploading to the LoCoMesh MQTT server (mqtt.locomesh.cc). Nodes out of range of every gateway do not appear.' +
        (lastFeedAt !== null ? ' Infrastructure sites can also be marked heard by LoCoMesh feeders (member nodes that heard them over the air).' : ''),
      totals: {
        activeNodes: active.length,
        nodesListed: nodeList.length, // less than activeNodes when the list was cut to maxSnapshotNodes
        nodesWithPosition: active.filter((n) => n.pos).length,
        infrastructureUp: up,
        infrastructureTotal: infrastructure.length,
        infrastructureUnseen: infrastructure.filter((r) => r.status === 'unseen').length,
        gatewaysOnline: online.length,
        packets24h: day.reduce((a, h) => a + h.packets, 0),
        textMessages24h: day.reduce((a, h) => a + h.text, 0),
        channelUtilizationMedian: round1(median(recentUtil)),
      },
      roles,
      hops,
      hourly,
      blockHours: BLOCK_HOURS,
      infrastructure,
      sites,
      gateways: gatewayList,
      nodes: nodeList,
    };
  }

  /** Plain-object state for persistence across restarts. */
  function serialize() {
    return {
      version: 1,
      startedAt,
      lastMessageAt,
      nodes: [...nodes.values()],
      gateways: [...gateways.entries()],
      hours: [...hours.entries()],
      infraBlocks: [...infraBlocks.entries()].map(([id, set]) => [id, [...set]]),
      infraLast: [...infraLast.entries()],
      infraSince: [...infraSince.entries()],
      siteSince: [...siteSince.entries()],
      infraFeed: [...infraFeed.entries()],
      lastFeedAt,
    };
  }

  function load(state) {
    if (!state || state.version !== 1) return false;
    startedAt = state.startedAt ?? startedAt;
    lastMessageAt = state.lastMessageAt ?? null;
    // Earlier versions could save part of a channel name as a gateway id, and
    // saved per-channel counts; neither is kept.
    // Saved state is held to the same limits as live traffic: entries go in
    // oldest first so the caps keep the most recently heard, names are cleaned
    // again and positions checked again (state saved by an earlier version, or
    // under larger caps, may hold more than is now allowed).
    const savedNodes = (Array.isArray(state.nodes) ? state.nodes : [])
      .filter((n) => n && typeof n === 'object' && GATEWAY_ID.test(n.id) && Number.isFinite(n.lastHeard))
      .sort((a, b) => a.lastHeard - b.lastHeard);
    for (const n of savedNodes) {
      const heardBy = Object.fromEntries(Object.entries(n.heardBy ?? {}).filter(([gw]) => gatewayId(gw)));
      trimLinks(heardBy, opt.maxHeardBy);
      const pos = n.pos && validPosition(n.pos.lat, n.pos.lon) ? n.pos : null;
      touch(nodes, n.id, { ...n, longName: cleanName(n.longName, NAME_MAX.long) || null, shortName: cleanName(n.shortName, NAME_MAX.short) || null, pos, heardBy });
      evict(nodes, opt.maxNodes, n.id);
    }
    const savedGateways = (Array.isArray(state.gateways) ? state.gateways : [])
      .filter((e) => Array.isArray(e) && GATEWAY_ID.test(e[0]) && e[1] && typeof e[1] === 'object' && Number.isFinite(e[1].lastUpload))
      .sort((a, b) => a[1].lastUpload - b[1].lastUpload);
    for (const [id, g] of savedGateways) {
      touch(gateways, id, { ...g, uploads: g.uploads && typeof g.uploads === 'object' ? g.uploads : {} });
      evict(gateways, opt.maxGateways, id);
    }
    for (const [k, entry] of state.hours ?? []) {
      if (!entry || typeof entry !== 'object') continue; // a damaged entry must not abort the load
      const { channels, ...h } = entry;
      hours.set(Number(k), h);
    }
    for (const [id, list] of state.infraBlocks ?? []) infraBlocks.set(id, new Set(list));
    for (const [id, ms] of state.infraLast ?? []) infraLast.set(id, ms);
    // State saved before infraSince existed: those sites were tracked since the
    // collector started. A site missing from newer state was just added.
    if (!state.infraSince) for (const id of infra.keys()) infraSince.set(id, startedAt);
    for (const [id, ms] of state.infraSince ?? []) if (infra.has(id)) infraSince.set(id, ms);
    // State saved before siteSince existed predates site-locations.json, so
    // its sites were just added and keep the time set above.
    for (const [id, ms] of state.siteSince ?? []) if (siteIds.has(id) && Number.isFinite(ms)) siteSince.set(id, ms);
    for (const [id, ms] of state.infraFeed ?? []) if (infra.has(id) && Number.isFinite(ms)) infraFeed.set(id, ms);
    lastFeedAt = state.lastFeedAt ?? null;
    prune();
    return true;
  }

  return { ingest, ingestFeed, prune, snapshot, serialize, load, get size() { return { nodes: nodes.size, gateways: gateways.size, hours: hours.size, seen: seen.size }; } };
}
