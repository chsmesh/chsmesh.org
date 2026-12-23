import test from 'node:test';
import assert from 'node:assert/strict';
import { HOUR, DAY, hourStart, BLOCK_HOURS, blockStart } from '../../services/status/time.mjs';
import { round1 } from '../../services/status/sanitize.mjs';
import {
  ACTIVITY_BLOCKS, median, siteStatus, lastDayBuckets, hourlySeries, hopHistogram, activityBlocks,
  infrastructureRow, locationRow, siteHealth, gatewayRows, roleCounts, nodesToList, siteIcon,
} from '../../services/status/summary.mjs';
import { areaRadiusM } from '../../services/status/locations.mjs';
import { DEFAULTS } from '../../services/status/store.mjs';

const T = Date.parse('2026-11-28T13:20:00Z');
const OPT = DEFAULTS;
const UP = OPT.routerUpHours * HOUR;

test('time buckets: hours and 3-hour blocks', () => {
  assert.equal(new Date(hourStart(T)).toISOString(), '2026-11-28T13:00:00.000Z');
  assert.equal(BLOCK_HOURS, 3);
  assert.equal(new Date(blockStart(T)).toISOString(), '2026-11-28T12:00:00.000Z');
  assert.equal(ACTIVITY_BLOCKS, 56);
});

test('round1 and median', () => {
  assert.equal(round1(4.349), 4.3);
  assert.equal(round1(null), null);
  assert.equal(round1(NaN), null);
  assert.equal(round1(Infinity), null, 'a float32 reading can decode as Infinity');
  assert.equal(round1(-Infinity), null);
  assert.equal(round1(undefined), null);
  assert.equal(median([]), null);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
});

test('site status by age: up, stale, down; never heard is unseen, then down', () => {
  assert.equal(siteStatus(T - UP, T, T, OPT), 'up');
  assert.equal(siteStatus(T - UP - 1, T, T, OPT), 'stale');
  assert.equal(siteStatus(T - DAY, T, T, OPT), 'stale');
  assert.equal(siteStatus(T - DAY - 1, T, T, OPT), 'down');
  assert.equal(siteStatus(T - DAY - 1, T - 30 * DAY, T, OPT), 'down', 'a site heard ages by when it was heard, not when it was listed');
  assert.equal(siteStatus(null, T - OPT.unseenGraceDays * DAY, T, OPT), 'unseen');
  assert.equal(siteStatus(null, T - OPT.unseenGraceDays * DAY - 1, T, OPT), 'down');
});

test('hourly series, last day and hop histogram', () => {
  const hours = new Map([
    [hourStart(T), { packets: 3, text: 1, hops: [1, 2, 0, 0, 0, 0, 0, 0] }],
    [hourStart(T) - 23 * HOUR, { packets: 2, text: 0, hops: [0, 0, 1, 0, 0, 0, 0, 1] }],
    [hourStart(T) - 24 * HOUR, { packets: 9, text: 9, hops: [9, 9, 9, 9, 9, 9, 9, 9] }],
  ]);
  const series = hourlySeries(hours, T);
  assert.equal(series.length, 24);
  assert.deepEqual(series[0], { hour: '2026-11-27T14:00:00.000Z', packets: 2, text: 0 });
  assert.deepEqual(series[23], { hour: '2026-11-28T13:00:00.000Z', packets: 3, text: 1 });
  assert.deepEqual(series[10], { hour: '2026-11-28T00:00:00.000Z', packets: 0, text: 0 });
  const day = lastDayBuckets(hours, T);
  assert.equal(day.length, 2, 'the hour 24 hours back is out');
  assert.deepEqual(hopHistogram(day), [1, 2, 1, 0, 0, 0, 0, 1]);
});

test('activity blocks cover the last week, oldest first', () => {
  const heard = new Set([blockStart(T), blockStart(T) - 55 * BLOCK_HOURS * HOUR, blockStart(T) - 56 * BLOCK_HOURS * HOUR]);
  const a = activityBlocks(heard, T);
  assert.equal(a.length, ACTIVITY_BLOCKS);
  assert.equal(a[0], 1);
  assert.equal(a.at(-1), 1);
  assert.equal(a.reduce((x, y) => x + y, 0), 2, 'the block a week and three hours back is out');
});

test('an infrastructure row says where the latest evidence came from', () => {
  const base = { site: { id: '!e20c4c89', name: 'LoCoMT-DT1', area: 'Downtown', role: 'ROUTER' }, heard: new Set([blockStart(T)]), listedAt: T - DAY, name: 'LoCoMT-DT1' };
  const node = { role: 'ROUTER_LATE', telemetry: { channelUtilization: 12.5, at: T - HOUR }, pos: { lat: 32.78, lon: -79.93, at: T } };
  const row = infrastructureRow({ ...base, node, gatewayHeard: T - HOUR, feederHeard: T - 2 * HOUR }, T, OPT);
  assert.deepEqual({ ...row, activity: row.activity.length }, {
    id: '!e20c4c89', name: 'LoCoMT-DT1', area: 'Downtown', role: 'ROUTER_LATE', status: 'up', lastHeard: new Date(T - HOUR).toISOString(), lastHeardSource: 'gateway',
    activity: ACTIVITY_BLOCKS, activityPct: 2, channelUtilization: 12.5, pos: { lat: 32.78, lon: -79.93 },
  });
  assert.equal(infrastructureRow({ ...base, gatewayHeard: T - 2 * HOUR, feederHeard: T - HOUR }, T, OPT).lastHeardSource, 'feeder');
  const quiet = infrastructureRow({ ...base, site: { id: '!e20c4c89' }, gatewayHeard: 0, feederHeard: 0, name: '!e20c4c89' }, T, OPT);
  assert.equal(quiet.status, 'unseen');
  assert.equal(quiet.name, '!e20c4c89', 'the row shows the name it is given');
  assert.equal(quiet.role, null);
  assert.equal(quiet.lastHeard, null);
  assert.equal(quiet.lastHeardSource, null);
  assert.equal(quiet.channelUtilization, null);
  assert.equal(quiet.pos, null);
  const oldTelemetry = { telemetry: { channelUtilization: 9, at: T - DAY } };
  assert.equal(infrastructureRow({ ...base, node: oldTelemetry, gatewayHeard: T, feederHeard: 0 }, T, OPT).channelUtilization, null);
});

test('a location row shows the health it is given, with the gateway badge for an uploading site', () => {
  const loc = { id: '!aabbcc01', kind: 'router', precision: 1, pos: { lat: 32.8, lon: -79.9 } };
  const health = { status: 'stale', lastHeard: new Date(T - 8 * HOUR).toISOString() };
  const listed = locationRow({ loc, health, gateway: undefined, name: 'Site' }, T);
  assert.deepEqual(listed, {
    id: '!aabbcc01', name: 'Site', kind: 'router', icon: 'router', badge: false, status: 'stale', lastHeard: health.lastHeard,
    pos: { lat: 32.8, lon: -79.9 }, approximate: true, precision: 1, radiusM: areaRadiusM(1),
  });
  assert.notEqual(listed.pos, loc.pos, 'the position is copied');
  const own = locationRow({ loc, health, gateway: { lastUpload: T - HOUR }, name: '!aabbcc01' }, T);
  assert.equal(own.badge, true, 'uploading in the last day earns the gateway badge');
  assert.equal(locationRow({ loc, health, gateway: { lastUpload: T - DAY - 1 }, name: '!aabbcc01' }, T).badge, false);
});

test('site health: up, stale or down by when it was last heard; never heard is unseen, then down', () => {
  assert.deepEqual(siteHealth(T - HOUR, T, T, OPT), { status: 'up', lastHeard: new Date(T - HOUR).toISOString() });
  assert.deepEqual(siteHealth(T - 8 * HOUR, T, T, OPT), { status: 'stale', lastHeard: new Date(T - 8 * HOUR).toISOString() });
  assert.deepEqual(siteHealth(null, T - DAY, T, OPT), { status: 'unseen', lastHeard: null });
  assert.deepEqual(siteHealth(null, T - 8 * DAY, T, OPT), { status: 'down', lastHeard: null });
});

test('gateway rows: last day only, busiest first, uploads counted over 24 hours', () => {
  const gateways = new Map([
    ['!00000001', { lastUpload: T - 10 * 60_000, uploads: { [hourStart(T)]: 2 } }],
    ['!00000002', { lastUpload: T - 2 * HOUR, uploads: { [hourStart(T) - 2 * HOUR]: 5, [hourStart(T) - 24 * HOUR]: 50 } }],
    ['!00000003', { lastUpload: T - DAY - 1, uploads: { [hourStart(T) - 25 * HOUR]: 1 } }],
  ]);
  const rows = gatewayRows(gateways, T, 30 * 60_000, (id) => `name ${id}`);
  assert.deepEqual(rows, [
    { id: '!00000002', name: 'name !00000002', online: false, lastUpload: new Date(T - 2 * HOUR).toISOString(), uploads24h: 5 },
    { id: '!00000001', name: 'name !00000001', online: true, lastUpload: new Date(T - 10 * 60_000).toISOString(), uploads24h: 2 },
  ]);
});

test('role counts and the cut node list', () => {
  assert.deepEqual(roleCounts([{ role: 'ROUTER' }, { role: null }, { role: 'ROUTER' }]), { ROUTER: 2, UNKNOWN: 1 });
  const nodes = [1, 2, 3, 4, 5].map((i) => ({ id: `n${i}`, lastHeard: i }));
  assert.deepEqual(nodesToList(nodes, 10, () => false).map((n) => n.id), ['n5', 'n4', 'n3', 'n2', 'n1']);
  assert.deepEqual(nodesToList(nodes, 3, () => false).map((n) => n.id), ['n5', 'n4', 'n3']);
  assert.deepEqual(nodesToList(nodes, 3, (id) => id === 'n1').map((n) => n.id), ['n5', 'n4', 'n1'], 'a site stays on a cut list');
  assert.deepEqual(nodesToList(nodes, 1, (id) => id === 'n1' || id === 'n2').map((n) => n.id), ['n2', 'n1'], 'sites stay even past the cap');
});

test('icon: router, smaller gateway, and a router that is also a gateway gets a badge', () => {
  assert.deepEqual(siteIcon('router'), { icon: 'router', badge: false });
  assert.deepEqual(siteIcon('router', true), { icon: 'router', badge: true }, 'a listed router seen uploading to MQTT');
  assert.deepEqual(siteIcon('both'), { icon: 'router', badge: true });
  assert.deepEqual(siteIcon('gateway', true), { icon: 'gateway', badge: false });
});
