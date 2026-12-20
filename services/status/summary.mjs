// Building blocks of the public snapshot served at /api/status/summary: time
// buckets, site status, and the rows of each list. Pure: no I/O, no state, the
// time is always passed in as `t`; tested in test/status/summary.test.mjs.
// store.mjs snapshot() puts them together.

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export const BLOCK_HOURS = 3; // infrastructure activity is shown in 3-hour blocks
export const ACTIVITY_BLOCKS = (7 * 24) / BLOCK_HOURS; // a week of blocks

export const hourStart = (t) => Math.floor(t / HOUR) * HOUR;
export const blockStart = (t) => Math.floor(t / (BLOCK_HOURS * HOUR)) * BLOCK_HOURS * HOUR;

export const round1 = (x) => (x === null || x === undefined || Number.isNaN(x) ? null : Math.round(x * 10) / 10);

export const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

/**
 * 'up' if last heard within `upMs` of `t`, 'stale' within a day, else 'down'.
 * Never heard (lastSeen null): `neverHeard`, which is 'unseen' or 'down'.
 */
export function siteStatus(lastSeen, t, upMs, neverHeard) {
  if (lastSeen === null) return neverHeard;
  const age = t - lastSeen;
  return age <= upMs ? 'up' : age <= DAY ? 'stale' : 'down';
}

/** A site never heard reads 'unseen' for `graceMs` after it was listed, then 'down'. */
export const unseenOrDown = (listedAt, t, graceMs) => (t - listedAt <= graceMs ? 'unseen' : 'down');

/** The hour buckets that fall in the last 24 hours (the current hour and 23 before). */
export const lastDay = (hours, t) => [...hours.entries()].filter(([k]) => k >= hourStart(t) - 23 * HOUR).map(([, h]) => h);

/** Packets and text messages for each of the last 24 hours, oldest first. */
export function hourlySeries(hours, t) {
  const hourly = [];
  for (let i = 23; i >= 0; i--) {
    const k = hourStart(t) - i * HOUR;
    const h = hours.get(k);
    hourly.push({ hour: new Date(k).toISOString(), packets: h?.packets ?? 0, text: h?.text ?? 0 });
  }
  return hourly;
}

/** Packets by hop count (0..7), summed over the given hour buckets. */
export function hopHistogram(hourBuckets) {
  const hops = [0, 0, 0, 0, 0, 0, 0, 0];
  for (const h of hourBuckets) h.hops.forEach((v, i) => (hops[i] += v));
  return hops;
}

/** 1 or 0 for each block of the last week, oldest first: was it heard then? */
export function activityBlocks(heard, t) {
  const firstBlock = blockStart(t) - (ACTIVITY_BLOCKS - 1) * BLOCK_HOURS * HOUR;
  const activity = [];
  for (let i = 0; i < ACTIVITY_BLOCKS; i++) activity.push(heard.has(firstBlock + i * BLOCK_HOURS * HOUR) ? 1 : 0);
  return activity;
}

/**
 * One infrastructure row. `site` is the infrastructure.json entry; `node` the
 * node entry for it, if any; `gatewaySeen` and `feederSeen` the last time
 * gateways and feeders heard it (0 = never); `heard` its activity blocks;
 * `listedAt` when the collector started tracking it; `name` its fallback
 * label.
 */
export function infrastructureRow({ id, site, node, heard, gatewaySeen, feederSeen, listedAt, name }, t, opt) {
  const lastSeen = Math.max(gatewaySeen, feederSeen) || null;
  const activity = activityBlocks(heard, t);
  return {
    id,
    name: site.name ?? name,
    area: site.area ?? null,
    role: node?.role ?? site.role ?? null,
    status: siteStatus(lastSeen, t, opt.routerUpHours * HOUR, unseenOrDown(listedAt, t, opt.unseenGraceDays * DAY)),
    lastHeard: iso(lastSeen),
    lastHeardSource: lastSeen === null ? null : feederSeen > gatewaySeen ? 'feeder' : 'gateway',
    activity,
    activityPct: Math.round((activity.reduce((a, b) => a + b, 0) / ACTIVITY_BLOCKS) * 100),
    channelUtilization: node?.telemetry && t - node.telemetry.at < DAY ? node.telemetry.channelUtilization : null,
    pos: node?.pos ? { lat: node.pos.lat, lon: node.pos.lon } : null,
  };
}

/**
 * One approximate-location row. `row` is the site's infrastructure row when
 * it is also in infrastructure.json, which then decides its status and last
 * heard; otherwise `nodeLastHeard` and the gateway entry `gateway` do.
 * `siteIcon` and `areaRadiusM` come from locations.mjs.
 */
export function locationRow({ loc, row, gateway, nodeLastHeard, listedAt, name }, t, opt, { siteIcon, areaRadiusM }) {
  const lastSeen = row ? (row.lastHeard ? Date.parse(row.lastHeard) : null) : Math.max(nodeLastHeard ?? 0, gateway?.lastUpload ?? 0) || null;
  return {
    id: loc.id,
    // The configured name, else the node id: the popup says the owner
    // shared this spot, so it never shows a name broadcast over the mesh.
    name,
    kind: loc.kind,
    ...siteIcon(loc.kind, gateway ? t - gateway.lastUpload <= DAY : false),
    status: row ? row.status : siteStatus(lastSeen, t, opt.routerUpHours * HOUR, unseenOrDown(listedAt, t, opt.unseenGraceDays * DAY)),
    lastHeard: iso(lastSeen),
    pos: { ...loc.pos },
    approximate: true,
    precision: loc.precision,
    radiusM: areaRadiusM(loc.precision),
  };
}

/** Gateways that uploaded in the last day, busiest first. `label(id)` names one. */
export function gatewayRows(gateways, t, onlineMs, label) {
  return [...gateways.entries()]
    .filter(([, g]) => t - g.lastUpload <= DAY)
    .map(([id, g]) => ({
      id,
      name: label(id),
      online: t - g.lastUpload <= onlineMs,
      lastUpload: new Date(g.lastUpload).toISOString(),
      uploads24h: Object.entries(g.uploads).filter(([k]) => Number(k) >= hourStart(t) - 23 * HOUR).reduce((a, [, v]) => a + v, 0),
    }))
    .sort((a, b) => b.uploads24h - a.uploads24h);
}

/** How many nodes have each role ('UNKNOWN' when not known). */
export function roleCounts(nodes) {
  const roles = {};
  for (const n of nodes) {
    const r = n.role ?? 'UNKNOWN';
    roles[r] = (roles[r] ?? 0) + 1;
  }
  return roles;
}

/**
 * The nodes to list: most recently heard first, at most `max`. When that cuts
 * the list, nodes for which `isSite` holds stay on it.
 */
export function nodesToList(nodes, max, isSite) {
  const byRecent = (a, b) => b.lastHeard - a.lastHeard;
  const listed = [...nodes].sort(byRecent);
  if (listed.length <= max) return listed;
  const sites = listed.filter((n) => isSite(n.id));
  const others = listed.filter((n) => !isSite(n.id)).slice(0, Math.max(0, max - sites.length));
  return [...sites, ...others].sort(byRecent);
}
