// Rolling network-status state built from MQTT uploads, and the public
// snapshot served to /status. Pure: no I/O, clock injected, so it is tested
// directly (test/status/store.test.mjs).
//
// Privacy rules applied in snapshot():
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
// listed sites are labelled from infrastructure.json (or by id) rather than the mesh,
// names are cleaned (cleanName) and positions outside the region are dropped.

import { PORTNUM, DEFAULT_KEY, decryptPacket, decodeUser, decodePosition, decodeTelemetry, decodeMapReport, nodeId, roleName } from './mesh.mjs';
import { hardwareName } from './hardware.mjs';
import { cleanLocations, siteIcon, areaRadiusM } from './locations.mjs';
import { NAME_MAX, GATEWAY_ID, gatewayId, cleanName, roundPosition, inRegion, validBounds, parseTopic, hopCount, feedNodeId, feedTime, hasSignal } from './sanitize.mjs';
import { linkAt, trimLinks, nextLink, oneHopEvidence, pickRelay, fewestHops, linksSince } from './links.mjs';
import { MINUTE, HOUR, DAY, BLOCK_HOURS, hourStart, blockStart, round1, median, lastDay, hourlySeries, hopHistogram, infrastructureRow, locationRow, gatewayRows, roleCounts, nodesToList } from './summary.mjs';
import { createTraffic } from './traffic.mjs';

// The store's public helpers, kept importable from here.
export { NAME_MAX, cleanName, parseBounds, parseTopic } from './sanitize.mjs';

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
const CAPS = ['maxNodes', 'maxGateways', 'maxHeardBy', 'maxSeen', 'maxSnapshotNodes'];

/** DEFAULTS overridden by `options`; unusable caps and bounds fall back to the default. */
export function resolveOptions(options = {}) {
  const opt = { ...DEFAULTS, ...Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)) };
  for (const k of CAPS) {
    if (!Number.isInteger(opt[k]) || opt[k] < 1) opt[k] = DEFAULTS[k];
  }
  if (opt.positionBounds !== null && !validBounds(opt.positionBounds)) opt.positionBounds = DEFAULTS.positionBounds;
  return opt;
}

const lastByte = (id) => parseInt(id.slice(1), 16) & 0xff;

/** The uploading gateway: the one the topic names, else the envelope's claim; null when neither is a gateway id. */
export const uploaderOf = (where, envelope) => (where.kind === 'packet' && where.gateway) || gatewayId(envelope.gatewayId) || null;

/**
 * The decoded payload of a packet on the public LongFast channel, the only
 * one decoded; null for any other channel or a packet that does not decrypt.
 * Uploads arrive either encrypted or, from gateways with encryption off,
 * already decoded.
 */
export const publicData = (where, p) => (where.channel === 'LongFast' ? (p.decoded ?? decryptPacket(p, DEFAULT_KEY)) : null);

/**
 * Copy saved [key, value] pairs into `map`, keeping only those `accept(key,
 * value)` allows and storing `revive(value)`. A missing or malformed list
 * restores nothing, and an entry that is not a [string, value] pair is skipped.
 */
export function restoreEntries(map, saved, accept = () => true, revive = (value) => value) {
  if (!Array.isArray(saved)) return;
  for (const entry of saved) {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
    const [key, value] = entry;
    if (accept(key, value)) map.set(key, revive(value));
  }
}

// A saved time is a finite number of milliseconds; anything else is dropped.
const savedTime = (value) => (Number.isFinite(value) ? value : null);

export function createStore({ infrastructure = [], locations = [], root = 'msh/US/SC/LoCo', now = () => Date.now(), options = {}, warn = () => {} } = {}) {
  const opt = resolveOptions(options);
  const infra = new Map(infrastructure.map((s) => [s.id.toLowerCase(), s]));
  // Owner-opted-in approximate locations (site-locations.json), already rounded.
  const siteLocations = cleanLocations(locations, { bounds: opt.positionBounds, warn });
  const siteIds = new Set(siteLocations.map((l) => l.id));
  // Sites on either list keep their node and gateway entries: neither prune()
  // nor a full map drops them, so a quiet site reads "down", not "unseen".
  const kept = (id) => infra.has(id) || siteIds.has(id);

  // node id -> { id, longName, shortName, role, hw, firstHeard, lastHeard, pos, telemetry,
  //              heardBy: {gw: { at, hops, hopsAt }} } (see links.mjs)
  const nodes = new Map();
  // gateway id -> { lastUpload, uploads: {hourStart: n} }
  const gateways = new Map();
  // Packets per hour, each counted once (traffic.mjs).
  const traffic = createTraffic({ maxSeen: opt.maxSeen, dedupeMs: opt.dedupeMinutes * MINUTE });
  // infra id -> Set(blockStart ms) of blocks the node was heard in
  const infraBlocks = new Map();
  // infra id -> last time it was heard in any way (own packet, gateway upload, relay)
  const infraLast = new Map();
  // infra id -> last time a LoCoMesh feeder's node heard it over the air. Kept
  // apart from infraLast so the page can say where the evidence came from.
  const infraFeed = new Map();
  let lastFeedAt = null;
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

  // A position is kept only when it is a real coordinate inside the region.
  const validPosition = (lat, lon) => inRegion(lat, lon, opt.positionBounds);
  const setPosition = (n, lat, lon, t) => {
    if (validPosition(lat, lon)) n.pos = { lat: roundPosition(lat), lon: roundPosition(lon), at: t };
  };
  const setNames = (n, longName, shortName) => {
    const long = cleanName(longName, NAME_MAX.long);
    const short = cleanName(shortName, NAME_MAX.short);
    if (long) n.longName = long;
    if (short) n.shortName = short;
  };
  // NodeInfo and map reports both describe the node itself.
  const setIdentity = (n, u) => {
    setNames(n, u.longName, u.shortName);
    n.role = roleName(u.role);
    n.hw = hardwareName(u.hwModel);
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
  // Only a clear winner is credited (links.mjs pickRelay): exactly one
  // candidate with that evidence, and no other candidate that might also be
  // one hop from the gateway (oneHopEvidence 'maybe'). Otherwise the byte
  // stays ambiguous. A credited relay only marks the site as heard (last
  // heard and activity); it never adds a heardBy link, so a credit can never
  // become evidence for a later one.
  //
  // Candidates come from byByte, so the cost is the ids sharing that byte,
  // not every node the collector knows.
  const relayCandidates = (byte, t, gw, from) => {
    const since = t - opt.activeHours * HOUR;
    const matches = [];
    for (const id of byByte.get(byte) ?? []) {
      if (id === gw || id === from) continue;
      if (infra.has(id) || nodes.get(id)?.lastHeard >= since || gateways.get(id)?.lastUpload >= since) matches.push(id);
    }
    return matches;
  };
  const relayOwner = (byte, t, gw = null, from = null) => {
    const windows = { upMs: opt.routerUpHours * HOUR, activeMs: opt.activeHours * HOUR };
    const evidenceOf = gw ? (id) => oneHopEvidence(nodes.get(id)?.heardBy?.[gw], t, windows) : null;
    const owner = pickRelay(relayCandidates(byte, t, gw, from), evidenceOf);
    return owner && infra.has(owner) ? owner : null;
  };

  function applyData(n, data, t) {
    try {
      if (data.portnum === PORTNUM.NODEINFO_APP) {
        setIdentity(n, decodeUser(data.payload));
      } else if (data.portnum === PORTNUM.POSITION_APP) {
        const p = decodePosition(data.payload);
        setPosition(n, p.lat, p.lon, t);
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

  function applyMapReport(n, data, t) {
    if (data?.portnum !== PORTNUM.MAP_REPORT_APP) return;
    try {
      const r = decodeMapReport(data.payload);
      setIdentity(n, r);
      setPosition(n, r.lat, r.lon, t);
    } catch {
      // A malformed map report from one node must not break ingestion; the
      // upload still counts as hearing the node.
    }
  }

  // The gateway uploaded something at `t`.
  function recordUpload(gw, t) {
    const g = gateways.get(gw) ?? { lastUpload: t, uploads: {} };
    touch(gateways, gw, g);
    evict(gateways, opt.maxGateways, gw);
    g.lastUpload = t;
    const hk = hourStart(t);
    g.uploads[hk] = (g.uploads[hk] ?? 0) + 1;
    markInfra(gw, t);
  }

  function recordLink(n, gw, hops, t) {
    const prev = n.heardBy[gw];
    n.heardBy[gw] = nextLink(prev, hops, t, opt.activeHours * HOUR);
    if (!prev) trimLinks(n.heardBy, opt.maxHeardBy);
  }

  // The relay byte names whoever transmitted the copy the gateway heard. A
  // packet that came straight from its sender (0 hops), or whose hop count is
  // unknown (null), has no relay to credit.
  function creditRelay(p, hops, t, gw, from) {
    if (p.relayNode === undefined || !(hops > 0)) return;
    const owner = relayOwner(p.relayNode & 0xff, t, gw, from);
    if (owner) markInfra(owner, t);
  }

  /** Ingest one MQTT message. Returns what was recorded, for tests and logs. */
  function ingest(topic, envelope) {
    const t = now();
    const where = parseTopic(topic, root);
    if (!where || !envelope?.packet) return { ignored: true };
    lastMessageAt = t;
    const p = envelope.packet;
    const from = nodeId(p.from);
    const gw = uploaderOf(where, envelope);

    if (gw) recordUpload(gw, t);
    const n = node(from, t);
    n.lastHeard = t;
    markInfra(from, t);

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

  // One reception reported by a feeder's node.
  function feedRx(msg, t) {
    const from = feedNodeId(msg.from);
    if (!from) return { ignored: true, reason: 'no sender' };
    if (msg.via_mqtt) return { ignored: true, reason: 'via_mqtt' };
    if (!hasSignal(msg.snr) && !hasSignal(msg.rssi)) return { ignored: true, reason: 'no signal report' };
    const heard = feedTime(msg.ts, t, retentionMs());
    if (heard === null) return { ignored: true, reason: 'no usable timestamp' };
    lastFeedAt = t;
    return { from, credited: markFeed(from, heard) };
  }

  // A feeder node's whole node database: credit the sites it heard directly.
  function feedNodedb(msg, t) {
    const credited = [];
    for (const n of Array.isArray(msg.nodes) ? msg.nodes.slice(0, FEED_NODES_MAX) : []) {
      if (!n || typeof n !== 'object' || n.via_mqtt) continue;
      const id = feedNodeId(n.id);
      if (!id || !infra.has(id)) continue;
      const heard = feedTime(n.last_heard, t, retentionMs());
      if (heard === null) continue;
      markFeed(id, heard);
      credited.push(id);
    }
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
   * "heard by gateways". Returns what was credited, for tests and logs.
   */
  function ingestFeed(topic, msg) {
    const t = now();
    const kind = String(topic).split('/').at(-1);
    if (!msg || typeof msg !== 'object') return { ignored: true };
    if (kind === 'rx') return feedRx(msg, t);
    if (kind === 'nodedb') return feedNodedb(msg, t);
    return { ignored: true, reason: 'unknown report' };
  }

  function pruneNodes(cutoff, linkCutoff) {
    for (const [id, n] of nodes) {
      if (n.lastHeard < cutoff && !kept(id)) {
        nodes.delete(id);
        indexDrop(id);
        continue;
      }
      for (const [gw, v] of Object.entries(n.heardBy)) if (linkAt(v) < linkCutoff) delete n.heardBy[gw];
    }
  }

  function pruneGateways(cutoff) {
    for (const [id, g] of gateways) {
      if (g.lastUpload < cutoff && !kept(id)) {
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

  // A listed site is always shown under its configured name: the name a node
  // broadcasts is unauthenticated, so anyone could rename a site on the page.
  const label = (id) => infra.get(id)?.name || nodes.get(id)?.longName || id;

  function infrastructureRows(t) {
    return [...infra.values()].map((site) => {
      const id = site.id.toLowerCase();
      const n = nodes.get(id);
      return infrastructureRow(
        {
          id,
          site,
          node: n,
          heard: infraBlocks.get(id) ?? new Set(),
          // A site heard as an ordinary node or gateway before it was listed has no
          // infraLast entry yet, so that evidence counts too.
          gatewaySeen: Math.max(infraLast.get(id) ?? 0, n?.lastHeard ?? 0, gateways.get(id)?.lastUpload ?? 0),
          feederSeen: infraFeed.get(id) ?? 0,
          listedAt: infraSince.get(id) ?? startedAt,
          name: label(id),
        },
        t,
        opt,
      );
    });
  }

  // Listed routers and gateways at their owner-given, rounded location, drawn
  // even when quiet. A node not in site-locations.json is never placed here.
  function locationRows(infraRows, t) {
    const infraById = new Map(infraRows.map((r) => [r.id, r]));
    return siteLocations.map((loc) =>
      locationRow(
        {
          loc,
          row: infraById.get(loc.id),
          gateway: gateways.get(loc.id),
          nodeLastHeard: nodes.get(loc.id)?.lastHeard,
          listedAt: siteSince.get(loc.id) ?? startedAt,
          name: infra.get(loc.id)?.name || loc.id,
        },
        t,
        opt,
        { siteIcon, areaRadiusM },
      ),
    );
  }

  const nodeRow = (n, activeSince) => ({
    id: n.id,
    name: infra.get(n.id)?.name || n.longName,
    shortName: n.shortName,
    role: n.role,
    hw: n.hw,
    lastHeard: new Date(n.lastHeard).toISOString(),
    hops: fewestHops(n.heardBy, activeSince),
    gateways: linksSince(n.heardBy, activeSince),
    pos: n.pos ? { lat: n.pos.lat, lon: n.pos.lon } : null,
    infrastructure: infra.has(n.id),
  });

  /** The public JSON served at /api/status/summary. */
  function snapshot() {
    const t = now();
    const activeSince = t - opt.activeHours * HOUR;
    const active = [...nodes.values()].filter((n) => n.lastHeard >= activeSince);
    const day = lastDay(traffic.hours, t);
    const infrastructure = infrastructureRows(t);
    const onlineMs = opt.gatewayOnlineMinutes * MINUTE;
    const gatewaysOnline = [...gateways.values()].filter((g) => t - g.lastUpload <= onlineMs).length;
    const recentUtil = [...nodes.values()].filter((n) => n.telemetry && t - n.telemetry.at <= 2 * HOUR).map((n) => n.telemetry.channelUtilization);
    // Most recently heard first, at most maxSnapshotNodes. When that cuts the
    // list, listed sites stay on it; totals.activeNodes still counts everyone.
    const nodeList = nodesToList(active, opt.maxSnapshotNodes, (id) => infra.has(id)).map((n) => nodeRow(n, activeSince));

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
        infrastructureUp: infrastructure.filter((r) => r.status === 'up').length,
        infrastructureTotal: infrastructure.length,
        infrastructureUnseen: infrastructure.filter((r) => r.status === 'unseen').length,
        gatewaysOnline,
        packets24h: day.reduce((a, h) => a + h.packets, 0),
        textMessages24h: day.reduce((a, h) => a + h.text, 0),
        channelUtilizationMedian: round1(median(recentUtil)),
      },
      roles: roleCounts(active),
      hops: hopHistogram(day),
      hourly: hourlySeries(traffic.hours, t),
      blockHours: BLOCK_HOURS,
      infrastructure,
      sites: locationRows(infrastructure, t),
      gateways: gatewayRows(gateways, t, onlineMs, label),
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
      hours: traffic.serialize(),
      infraBlocks: [...infraBlocks.entries()].map(([id, set]) => [id, [...set]]),
      infraLast: [...infraLast.entries()],
      infraSince: [...infraSince.entries()],
      siteSince: [...siteSince.entries()],
      infraFeed: [...infraFeed.entries()],
      lastFeedAt,
    };
  }

  // Saved state is held to the same limits as live traffic: entries go in
  // oldest first so the caps keep the most recently heard, names are cleaned
  // again and positions checked again (state saved by an earlier version, or
  // under larger caps, may hold more than is now allowed). Earlier versions
  // could save part of a channel name as a gateway id; those links are dropped.
  function restoreNodes(saved) {
    const list = (Array.isArray(saved) ? saved : [])
      .filter((n) => n && typeof n === 'object' && GATEWAY_ID.test(n.id) && Number.isFinite(n.lastHeard))
      .sort((a, b) => a.lastHeard - b.lastHeard);
    for (const n of list) {
      const heardBy = Object.fromEntries(Object.entries(n.heardBy ?? {}).filter(([gw]) => gatewayId(gw)));
      trimLinks(heardBy, opt.maxHeardBy);
      const pos = n.pos && validPosition(n.pos.lat, n.pos.lon) ? n.pos : null;
      touch(nodes, n.id, { ...n, longName: cleanName(n.longName, NAME_MAX.long) || null, shortName: cleanName(n.shortName, NAME_MAX.short) || null, pos, heardBy });
      evict(nodes, opt.maxNodes, n.id);
    }
  }

  function restoreGateways(saved) {
    const list = (Array.isArray(saved) ? saved : [])
      .filter((e) => Array.isArray(e) && GATEWAY_ID.test(e[0]) && e[1] && typeof e[1] === 'object' && Number.isFinite(e[1].lastUpload))
      .sort((a, b) => a[1].lastUpload - b[1].lastUpload);
    for (const [id, g] of list) {
      touch(gateways, id, { ...g, uploads: g.uploads && typeof g.uploads === 'object' ? g.uploads : {} });
      evict(gateways, opt.maxGateways, id);
    }
  }

  const isTime = (_id, ms) => Number.isFinite(ms);
  const isListedAt = (id, ms) => infra.has(id) && Number.isFinite(ms);
  const isLocatedAt = (id, ms) => siteIds.has(id) && Number.isFinite(ms);

  function restoreSiteTimes(state) {
    restoreEntries(infraBlocks, state.infraBlocks, (_id, list) => Array.isArray(list), (list) => new Set(list.filter(Number.isFinite)));
    restoreEntries(infraLast, state.infraLast, isTime);
    // State saved before infraSince existed (or with it damaged): those sites
    // were tracked since the collector started. A site missing from newer
    // state was just added.
    if (!Array.isArray(state.infraSince)) for (const id of infra.keys()) infraSince.set(id, startedAt);
    restoreEntries(infraSince, state.infraSince, isListedAt);
    // State saved before siteSince existed predates site-locations.json, so
    // its sites were just added and keep the time set above.
    restoreEntries(siteSince, state.siteSince, isLocatedAt);
    restoreEntries(infraFeed, state.infraFeed, isListedAt);
  }

  /** Restore what serialize() saved. Returns false, changing nothing, for anything else. */
  function load(state) {
    if (!state || state.version !== 1) return false;
    startedAt = savedTime(state.startedAt) ?? startedAt;
    lastMessageAt = savedTime(state.lastMessageAt);
    restoreNodes(state.nodes);
    restoreGateways(state.gateways);
    traffic.restore(state.hours);
    restoreSiteTimes(state);
    lastFeedAt = savedTime(state.lastFeedAt);
    prune();
    return true;
  }

  return { ingest, ingestFeed, prune, snapshot, serialize, load, get size() { return { nodes: nodes.size, gateways: gateways.size, ...traffic.size }; } };
}
