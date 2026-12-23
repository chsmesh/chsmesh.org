// The public snapshot served at /api/status/summary: its building blocks
// (time buckets, site status, the rows of each list) and buildSnapshot(),
// which puts them together from the store's state. Two words for one
// payload: the "snapshot" is what the store builds (store.snapshot()), and
// the "summary" is that snapshot plus server.mjs's `collector` field, as
// served and typed for the page (Summary in src/client/statusSummary.ts). Pure: no I/O, no state of
// its own, the time is always passed in as `t`; tested in
// test/status/summary.test.mjs and, through store.mjs snapshot(), in the
// store tests.

import { MINUTE, HOUR, DAY, hourStart, BLOCK_HOURS, blockStart } from './time.mjs';
import { round1 } from './sanitize.mjs';
import { areaRadiusM } from './locations.mjs';
import { fewestHops, gatewayCountSince } from './links.mjs';
import { HOP_BUCKETS } from './traffic.mjs';

/** @import { MeshNode, Gateway, StoreOptions } from './types.mjs' */
/** @import { HourBucket } from './traffic.mjs' */
/** @import { InfrastructureSite, SiteKind, SiteLocation } from './locations.mjs' */

/**
 * How a listed site is doing (the rules are in siteStatus).
 * @typedef {'up' | 'stale' | 'down' | 'unseen'} SiteStatus
 */

/**
 * The store options a site's status depends on.
 * @typedef {{ routerUpHours: number, unseenGraceDays: number }} StatusOptions
 */

/**
 * A site's status and when it was last heard (ISO time, null: never).
 * @typedef {{ status: SiteStatus, lastHeard: string | null }} SiteHealth
 */

/**
 * The store's state, as buildSnapshot() reads it. The site maps are keyed by
 * node id: `infraBlocks` holds the activity blocks each infrastructure site was heard
 * in, `infraGatewayHeard` and `infraFeederHeard` when gateways and feeders last
 * heard it, `infraSince` and `siteSince` when the collector started tracking
 * an infrastructure.json or site-locations.json site. The store seeds both
 * Since maps for every id on its list, so their `?? startedAt` fallbacks
 * below only satisfy the type checker.
 * @typedef {object} SnapshotState
 * @property {ReadonlyMap<string, MeshNode>} nodes
 * @property {ReadonlyMap<string, Gateway>} gateways
 * @property {ReadonlyMap<number, HourBucket>} hours
 * @property {ReadonlyMap<string, InfrastructureSite>} infra
 * @property {readonly SiteLocation[]} siteLocations
 * @property {ReadonlyMap<string, Set<number>>} infraBlocks
 * @property {ReadonlyMap<string, number>} infraGatewayHeard
 * @property {ReadonlyMap<string, number>} infraFeederHeard
 * @property {ReadonlyMap<string, number>} infraSince
 * @property {ReadonlyMap<string, number>} siteSince
 * @property {number} startedAt
 * @property {number | null} lastMessageAt
 * @property {number | null} lastFeedAt
 */

export const ACTIVITY_BLOCKS = (7 * 24) / BLOCK_HOURS; // a week of blocks

/**
 * @param {number[]} xs
 * @returns {number | null}
 */
export function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  // s is not empty, so neither read falls off the end.
  const upper = s[m] ?? NaN;
  return s.length % 2 ? upper : ((s[m - 1] ?? NaN) + upper) / 2;
}

/**
 * An ISO time for a time that may be missing (null or 0: null). Times that
 * are always set are written with new Date(ms).toISOString() directly.
 * @param {number | null} ms
 */
const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

/**
 * A listed site's status at `t`: heard within routerUpHours 'up', within a
 * day 'stale', longer ago 'down'. Never heard (lastHeardAt null): 'unseen'
 * for unseenGraceDays after it was listed at `listedAt`, then 'down'.
 * @param {number | null} lastHeardAt
 * @param {number} listedAt
 * @param {number} t
 * @param {StatusOptions} opt
 * @returns {SiteStatus}
 */
export function siteStatus(lastHeardAt, listedAt, t, opt) {
  if (lastHeardAt === null) return t - listedAt <= opt.unseenGraceDays * DAY ? 'unseen' : 'down';
  const age = t - lastHeardAt;
  return age <= opt.routerUpHours * HOUR ? 'up' : age <= DAY ? 'stale' : 'down';
}

/**
 * @param {number | null} lastHeardAt
 * @param {number} listedAt
 * @param {number} t
 * @param {StatusOptions} opt
 * @returns {SiteHealth}
 */
export const siteHealth = (lastHeardAt, listedAt, t, opt) => ({ status: siteStatus(lastHeardAt, listedAt, t, opt), lastHeard: iso(lastHeardAt) });

/**
 * The start of the oldest hour bucket in the last 24 hours: the current hour
 * and the 23 before it.
 * @param {number} t
 */
const dayStart = (t) => hourStart(t) - 23 * HOUR;

/**
 * The hour buckets that fall in the last 24 hours (see dayStart).
 * @param {ReadonlyMap<number, HourBucket>} hours
 * @param {number} t
 * @returns {HourBucket[]}
 */
export const lastDayBuckets = (hours, t) => [...hours.entries()].filter(([k]) => k >= dayStart(t)).map(([, h]) => h);

/**
 * Packets and text messages for each of the last 24 hours, oldest first.
 * @param {ReadonlyMap<number, HourBucket>} hours
 * @param {number} t
 */
export function hourlySeries(hours, t) {
  const hourly = [];
  for (let i = 0; i < 24; i++) {
    const k = dayStart(t) + i * HOUR;
    const h = hours.get(k);
    hourly.push({ hour: new Date(k).toISOString(), packets: h?.packets ?? 0, text: h?.text ?? 0 });
  }
  return hourly;
}

/**
 * Packets by hop count (0..MAX_HOPS), summed over the given hour buckets.
 * @param {HourBucket[]} hourBuckets
 * @returns {number[]}
 */
export function hopHistogram(hourBuckets) {
  const hops = new Array(HOP_BUCKETS).fill(0);
  for (const h of hourBuckets) h.hops.forEach((v, i) => (hops[i] = (hops[i] ?? 0) + v));
  return hops;
}

/**
 * 1 or 0 for each block of the last week, oldest first: was it heard then?
 * @param {Set<number>} heard
 * @param {number} t
 * @returns {number[]}
 */
export function activityBlocks(heard, t) {
  const firstBlock = blockStart(t) - (ACTIVITY_BLOCKS - 1) * BLOCK_HOURS * HOUR;
  const activity = [];
  for (let i = 0; i < ACTIVITY_BLOCKS; i++) activity.push(heard.has(firstBlock + i * BLOCK_HOURS * HOUR) ? 1 : 0);
  return activity;
}

/**
 * One infrastructure row. `site` is the infrastructure.json entry; `node` the
 * node entry for it, if any; `gatewayHeard` and `feederHeard` the last time
 * gateways and feeders heard it (0 = never); `heard` its activity blocks;
 * `listedAt` when the collector started tracking it; `name` its display
 * name (see label() in buildSnapshot: the configured name, else the node's,
 * else the id).
 * @param {{ site: InfrastructureSite, node: MeshNode | undefined, heard: Set<number>,
 *   gatewayHeard: number, feederHeard: number, listedAt: number, name: string }} facts
 * @param {number} t
 * @param {StatusOptions} opt
 */
export function infrastructureRow({ site, node, heard, gatewayHeard, feederHeard, listedAt, name }, t, opt) {
  const lastHeardAt = Math.max(gatewayHeard, feederHeard) || null;
  const { status, lastHeard } = siteHealth(lastHeardAt, listedAt, t, opt);
  const activity = activityBlocks(heard, t);
  return {
    id: site.id,
    name,
    area: site.area ?? null,
    role: node?.role ?? site.role ?? null,
    status,
    lastHeard,
    /** @type {'feeder' | 'gateway' | null} */
    lastHeardSource: lastHeardAt === null ? null : feederHeard > gatewayHeard ? 'feeder' : 'gateway',
    activity,
    activityPct: Math.round((activity.reduce((a, b) => a + b, 0) / ACTIVITY_BLOCKS) * 100),
    channelUtilization: node?.telemetry && t - node.telemetry.at < DAY ? node.telemetry.channelUtilization : null,
    pos: node?.pos ? { lat: node.pos.lat, lon: node.pos.lon } : null,
  };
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

/**
 * One approximate-location row. `health` is the site's status and last
 * heard; `gateway` its gateway entry, if any, which decides the gateway
 * badge; `name` its configured name, else the node id.
 * @param {{ loc: SiteLocation, health: SiteHealth, gateway: Gateway | undefined, name: string }} facts
 * @param {number} t
 */
export function locationRow({ loc, health, gateway, name }, t) {
  return {
    id: loc.id,
    // The configured name, else the node id: the popup says the owner
    // shared this spot, so it never shows a name broadcast over the mesh.
    name,
    kind: loc.kind,
    ...siteIcon(loc.kind, gateway ? t - gateway.lastUpload <= DAY : false),
    status: health.status,
    lastHeard: health.lastHeard,
    pos: { ...loc.pos },
    approximate: true,
    precision: loc.precision,
    radiusM: areaRadiusM(loc.precision),
  };
}

/**
 * Gateways that uploaded in the last day, busiest first. `label(id)` names one.
 * @param {ReadonlyMap<string, Gateway>} gateways
 * @param {number} t
 * @param {number} onlineMs
 * @param {(id: string) => string} label
 */
export function gatewayRows(gateways, t, onlineMs, label) {
  return [...gateways.entries()]
    .filter(([, g]) => t - g.lastUpload <= DAY)
    .map(([id, g]) => ({
      id,
      name: label(id),
      online: t - g.lastUpload <= onlineMs,
      lastUpload: new Date(g.lastUpload).toISOString(),
      uploads24h: Object.entries(g.uploads).filter(([k]) => Number(k) >= dayStart(t)).reduce((a, [, v]) => a + v, 0),
    }))
    .sort((a, b) => b.uploads24h - a.uploads24h);
}

/**
 * How many nodes have each role ('UNKNOWN' when not known).
 * @param {Iterable<{ role: string | null }>} nodes
 * @returns {Record<string, number>}
 */
export function roleCounts(nodes) {
  /** @type {Record<string, number>} */
  const roles = {};
  for (const n of nodes) {
    const r = n.role ?? 'UNKNOWN';
    roles[r] = (roles[r] ?? 0) + 1;
  }
  return roles;
}

/**
 * The nodes to list: most recently heard first, at most `max`. When that cuts
 * the list, nodes for which `isInfrastructure` holds stay on it.
 * @template {{ id: string, lastHeard: number }} N
 * @param {Iterable<N>} nodes
 * @param {number} max
 * @param {(id: string) => boolean} isInfrastructure
 * @returns {N[]}
 */
export function nodesToList(nodes, max, isInfrastructure) {
  /** @type {(a: N, b: N) => number} */
  const byRecent = (a, b) => b.lastHeard - a.lastHeard;
  const listed = [...nodes].sort(byRecent);
  if (listed.length <= max) return listed;
  const sites = listed.filter((n) => isInfrastructure(n.id));
  const others = listed.filter((n) => !isInfrastructure(n.id)).slice(0, Math.max(0, max - sites.length));
  return [...sites, ...others].sort(byRecent);
}

/**
 * The public JSON served at /api/status/summary (server.mjs adds
 * `collector`), built from the store's state at `t`.
 * @param {SnapshotState} state
 * @param {number} t
 * @param {StoreOptions} opt
 */
export function buildSnapshot(state, t, opt) {
  const { nodes, gateways, hours, infra, siteLocations } = state;

  // An infrastructure site is always shown under its configured name: the
  // name a node broadcasts is unauthenticated, so anyone could rename a site
  // on the page.
  /**
   * @param {string} id
   * @returns {string}
   */
  const label = (id) => infra.get(id)?.name || nodes.get(id)?.longName || id;

  const infrastructure = [...infra.values()].map((site) =>
    infrastructureRow(
      {
        site,
        node: nodes.get(site.id),
        heard: state.infraBlocks.get(site.id) ?? new Set(),
        gatewayHeard: state.infraGatewayHeard.get(site.id) ?? 0,
        feederHeard: state.infraFeederHeard.get(site.id) ?? 0,
        listedAt: state.infraSince.get(site.id) ?? state.startedAt,
        name: label(site.id),
      },
      t,
      opt,
    ),
  );

  // Listed routers and gateways at their owner-given, rounded location, drawn
  // even when quiet. A node not in site-locations.json is never placed here.
  // A site also in infrastructure.json shows that row's status; any other
  // goes by its own node and gateway entries.
  const infraById = new Map(infrastructure.map((r) => [r.id, r]));
  const sites = siteLocations.map((loc) => {
    const row = infraById.get(loc.id);
    const gateway = gateways.get(loc.id);
    const health = row
      ? { status: row.status, lastHeard: row.lastHeard }
      : siteHealth(Math.max(nodes.get(loc.id)?.lastHeard ?? 0, gateway?.lastUpload ?? 0) || null, state.siteSince.get(loc.id) ?? state.startedAt, t, opt);
    return locationRow({ loc, health, gateway, name: infra.get(loc.id)?.name || loc.id }, t);
  });

  const activeSince = t - opt.activeHours * HOUR;
  const active = [...nodes.values()].filter((n) => n.lastHeard >= activeSince);
  const dayBuckets = lastDayBuckets(hours, t);
  const onlineMs = opt.gatewayOnlineMinutes * MINUTE;
  const gatewaysOnline = [...gateways.values()].filter((g) => t - g.lastUpload <= onlineMs).length;
  // A node can report NaN or Infinity utilization, which round1 stores as
  // null; that is no reading, so it is left out of the median.
  const recentUtil = [...nodes.values()].flatMap(({ telemetry }) =>
    telemetry && telemetry.channelUtilization !== null && t - telemetry.at <= 2 * HOUR ? [telemetry.channelUtilization] : [],
  );
  // Most recently heard first, at most maxSnapshotNodes. When that cuts the
  // list, infrastructure sites stay on it; totals.activeNodes still counts everyone.
  const nodeList = nodesToList(active, opt.maxSnapshotNodes, (id) => infra.has(id)).map((n) => ({
    id: n.id,
    name: infra.get(n.id)?.name || n.longName,
    shortName: n.shortName,
    role: n.role,
    hw: n.hw,
    lastHeard: new Date(n.lastHeard).toISOString(),
    hops: fewestHops(n.heardBy, activeSince),
    gateways: gatewayCountSince(n.heardBy, activeSince),
    pos: n.pos ? { lat: n.pos.lat, lon: n.pos.lon } : null,
    infrastructure: infra.has(n.id),
  }));

  return {
    generatedAt: new Date(t).toISOString(),
    collectorSince: new Date(state.startedAt).toISOString(),
    lastMessageAt: iso(state.lastMessageAt),
    scope:
      'Nodes heard by gateways uploading to the LoCoMesh MQTT server (mqtt.locomesh.cc). Nodes out of range of every gateway do not appear.' +
      (state.lastFeedAt !== null ? ' Infrastructure sites can also be marked heard by LoCoMesh feeders (member nodes that heard them over the air).' : ''),
    totals: {
      activeNodes: active.length,
      nodesListed: nodeList.length, // less than activeNodes when the list was cut to maxSnapshotNodes
      nodesWithPosition: active.filter((n) => n.pos).length,
      infrastructureUp: infrastructure.filter((r) => r.status === 'up').length,
      infrastructureTotal: infrastructure.length,
      infrastructureUnseen: infrastructure.filter((r) => r.status === 'unseen').length,
      gatewaysOnline,
      packets24h: dayBuckets.reduce((a, h) => a + h.packets, 0),
      textMessages24h: dayBuckets.reduce((a, h) => a + h.text, 0),
      channelUtilizationMedian: round1(median(recentUtil)),
    },
    roles: roleCounts(active),
    hops: hopHistogram(dayBuckets),
    hourly: hourlySeries(hours, t),
    blockHours: BLOCK_HOURS,
    infrastructure,
    sites,
    gateways: gatewayRows(gateways, t, onlineMs, label),
    nodes: nodeList,
  };
}
