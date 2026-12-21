// Mesh data is self-reported and unauthenticated. These tests forge traffic
// (arbitrary senders, gateways, names and positions) and check that the store
// stays inside its caps and does not let it relabel or relocate things.

import test from 'node:test';
import assert from 'node:assert/strict';
import { PORTNUM } from '../../services/status/mesh.mjs';
import { createStore, DEFAULTS } from '../../services/status/store.mjs';
import { cleanName, parseBounds, NAME_MAX } from '../../services/status/sanitize.mjs';

const ROOT = 'msh/US/SC/LoCo';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const INFRA = [
  { id: '!e20c4c89', name: 'LoCoMT-DT1', area: 'Downtown' },
  { id: '!fb5105a5', name: 'LoCoMT-MtP1', area: 'Mount Pleasant' },
];
const DT1 = 0xe20c4c89;

function clockAt(iso) {
  let t = Date.parse(iso);
  const now = () => t;
  now.advance = (ms) => (t += ms);
  return now;
}

const hex = (n) => `!${(n >>> 0).toString(16).padStart(8, '0')}`;
const topic = (gw = '!3d506c26', channel = 'LongFast') => `${ROOT}/2/e/${channel}/${gw}`;

// Just enough protobuf encoding for User and Position payloads.
const str = (field, s) => {
  const b = Buffer.from(s, 'utf8');
  assert.ok(b.length < 128);
  return Buffer.concat([Buffer.from([(field << 3) | 2, b.length]), b]);
};
const sfixed32 = (field, n) => {
  const b = Buffer.alloc(5);
  b[0] = (field << 3) | 5;
  b.writeInt32LE(n, 1);
  return b;
};
const user = (longName, shortName = '') => Buffer.concat([str(2, longName), ...(shortName ? [str(3, shortName)] : [])]);
const position = (lat, lon) => Buffer.concat([sfixed32(1, Math.round(lat * 1e7)), sfixed32(2, Math.round(lon * 1e7))]);
const mapReport = (longName, lat, lon) => Buffer.concat([str(1, longName), sfixed32(9, Math.round(lat * 1e7)), sfixed32(10, Math.round(lon * 1e7))]);

let nextId = 1;
/** A decoded envelope as mesh.mjs would hand it to the store. */
const packet = (from, { portnum = null, payload = Buffer.alloc(0), hopStart = 3, hopLimit = 3, relayNode, id = nextId++ } = {}) => ({
  channelId: 'LongFast',
  gatewayId: '',
  packet: { from, to: 0xffffffff, id, hopStart, hopLimit, relayNode, encrypted: null, decoded: portnum === null ? null : { portnum, payload } },
});

test('forged senders cannot grow the node table past its cap; the least recently heard goes first', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const store = createStore({ infrastructure: INFRA, root: ROOT, now, options: { maxNodes: 50 } });
  store.ingest(topic(), packet(DT1));
  store.ingest(topic(), packet(0x00000001)); // the oldest ordinary node
  store.ingest(topic(), packet(0x00000002));
  for (let i = 0; i < 500; i++) {
    now.advance(1000);
    store.ingest(topic(), packet(0x10000000 + i));
    if (i === 100) store.ingest(topic(), packet(0x00000002)); // heard again: no longer the oldest
  }
  assert.equal(store.size.nodes, 50);
  const ids = store.serialize().nodes.map((n) => n.id);
  assert.ok(ids.includes('!e20c4c89'), 'a listed site is never evicted, however long ago it was heard');
  assert.ok(!ids.includes('!00000001'));
  assert.ok(!ids.includes('!00000002'));
  assert.ok(ids.includes(hex(0x10000000 + 499)), 'the newest node is kept');
  assert.ok(!ids.includes(hex(0x10000000 + 400)), 'older forged nodes made room');
  assert.deepEqual(ids.slice(1), Array.from({ length: 49 }, (_, i) => hex(0x10000000 + 451 + i)), 'exactly the 49 most recent remain beside the site');
});

test('a node heard again is kept ahead of nodes heard only earlier', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const store = createStore({ root: ROOT, now, options: { maxNodes: 3 } });
  for (const from of [1, 2, 3]) {
    store.ingest(topic(), packet(from));
    now.advance(1000);
  }
  store.ingest(topic(), packet(1));
  store.ingest(topic(), packet(4));
  assert.deepEqual(store.serialize().nodes.map((n) => n.id).sort(), ['!00000001', '!00000003', '!00000004']);
});

test('forged gateway ids cannot grow the gateway table past its cap', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const store = createStore({ infrastructure: INFRA, root: ROOT, now, options: { maxGateways: 10 } });
  store.ingest(topic('!e20c4c89'), packet(7)); // a listed site uploading as a gateway
  for (let i = 0; i < 200; i++) {
    now.advance(1000);
    store.ingest(topic(hex(0x20000000 + i)), packet(7));
  }
  assert.equal(store.size.gateways, 10);
  const ids = store.serialize().gateways.map(([id]) => id);
  assert.ok(ids.includes('!e20c4c89'), 'a listed site is never evicted');
  assert.ok(ids.includes(hex(0x20000000 + 199)));
  assert.ok(!ids.includes(hex(0x20000000)));
  assert.ok(store.snapshot().gateways.length <= 10);
});

test('gateway links per node are capped and dropped once they leave the active window', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const store = createStore({ root: ROOT, now, options: { maxHeardBy: 4 } });
  for (let i = 0; i < 40; i++) {
    now.advance(1000);
    store.ingest(topic(hex(0x20000000 + i)), packet(7));
  }
  const links = () => Object.keys(store.serialize().nodes.find((n) => n.id === '!00000007').heardBy);
  assert.deepEqual(links(), [36, 37, 38, 39].map((i) => hex(0x20000000 + i)), 'the most recently used links are kept');
  assert.equal(store.snapshot().nodes[0].gateways, 4);

  // Kept alive by one gateway only: the other links age out on prune.
  now.advance(25 * HOUR);
  store.ingest(topic(hex(0x20000000 + 39)), packet(7));
  store.prune();
  assert.deepEqual(links(), [hex(0x20000000 + 39)]);
});

test('the de-duplication table is capped', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const store = createStore({ root: ROOT, now, options: { maxSeen: 100 } });
  for (let i = 0; i < 1000; i++) store.ingest(topic(), packet(7));
  assert.equal(store.size.seen, 100);
  assert.equal(store.snapshot().totals.packets24h, 1000);
  // A recent packet uploaded by a second gateway is still counted once.
  const again = packet(7, { id: nextId - 1 });
  assert.equal(store.ingest(topic('!7b91d1d4'), again).first, false);
});

test('the snapshot lists at most maxSnapshotNodes, most recent first, and still counts everyone', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const store = createStore({ infrastructure: INFRA, root: ROOT, now, options: { maxSnapshotNodes: 20 } });
  store.ingest(topic(), packet(DT1)); // heard first, so it is the oldest
  for (let i = 0; i < 300; i++) {
    now.advance(1000);
    store.ingest(topic(), packet(0x10000000 + i));
  }
  const s = store.snapshot();
  assert.equal(s.nodes.length, 20);
  assert.equal(s.totals.activeNodes, 301, 'the total is not cut');
  assert.equal(s.totals.nodesListed, 20);
  assert.equal(s.roles.UNKNOWN, 301);
  assert.equal(s.nodes[0].id, hex(0x10000000 + 299));
  assert.deepEqual(s.nodes.map((n) => n.lastHeard), [...s.nodes.map((n) => n.lastHeard)].sort().reverse());
  assert.equal(s.nodes.at(-1).id, '!e20c4c89', 'a listed site stays on a cut list');
  assert.equal(s.nodes.filter((n) => !n.infrastructure).length, 19);

  // Below the cap nothing changes.
  const small = createStore({ infrastructure: INFRA, root: ROOT, now });
  small.ingest(topic(), packet(1));
  small.ingest(topic(), packet(2));
  assert.equal(small.snapshot().totals.nodesListed, 2);
  assert.equal(small.snapshot().totals.activeNodes, 2);
});

test('caps have defaults sized for a metro mesh and unusable values fall back to them', () => {
  assert.deepEqual(
    { nodes: DEFAULTS.maxNodes, gateways: DEFAULTS.maxGateways, heardBy: DEFAULTS.maxHeardBy, seen: DEFAULTS.maxSeen, listed: DEFAULTS.maxSnapshotNodes },
    { nodes: 5000, gateways: 500, heardBy: 32, seen: 20000, listed: 1000 },
  );
  const now = clockAt('2026-11-14T15:00:00Z');
  const store = createStore({ root: ROOT, now, options: { maxNodes: 0, maxGateways: -5, maxSeen: NaN, maxSnapshotNodes: undefined, maxHeardBy: 'lots', positionBounds: { south: 5 } } });
  for (let i = 0; i < 20; i++) store.ingest(topic(hex(0x20000000 + i)), packet(0x10000000 + i));
  assert.deepEqual(store.size, { nodes: 20, gateways: 20, hours: 1, seen: 20 });
  // The default region still applies.
  store.ingest(topic(), packet(1, { portnum: PORTNUM.POSITION_APP, payload: position(48.85, 2.35) }));
  assert.equal(store.snapshot().nodes.find((n) => n.id === '!00000001').pos, null);
});

test('relay credit looks only at ids sharing the byte, and forgets evicted and pruned nodes', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const store = createStore({ infrastructure: INFRA, root: ROOT, now, options: { maxNodes: 4 } });
  const lastHeard = () => store.snapshot().infrastructure.find((r) => r.id === '!e20c4c89').lastHeard;
  const relayed = () => store.ingest(topic(), packet(0x00000042, { hopStart: 3, hopLimit: 2, relayNode: 0x89 }));

  // Alone on byte 0x89, the site gets the credit.
  relayed();
  assert.equal(lastHeard(), '2026-11-14T15:00:00.000Z');

  // Another node ending in 0x89 makes the byte ambiguous.
  now.advance(HOUR);
  store.ingest(topic(), packet(0x11111189));
  relayed();
  assert.equal(lastHeard(), '2026-11-14T15:00:00.000Z', 'no credit while two candidates share the byte');

  // Once that node is evicted by newer ones it stops competing.
  now.advance(HOUR);
  for (const from of [0x51, 0x52, 0x53, 0x54]) store.ingest(topic(), packet(from));
  assert.ok(!store.serialize().nodes.some((n) => n.id === '!11111189'));
  relayed();
  assert.equal(lastHeard(), '2026-11-14T17:00:00.000Z');

  // The same after retention prunes a competitor.
  store.ingest(topic(), packet(0x22222289));
  now.advance(8 * 24 * HOUR);
  store.prune();
  relayed();
  assert.equal(lastHeard(), new Date(now()).toISOString());
});

test('a gateway that is also a candidate keeps competing for its byte after its node entry is evicted', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const store = createStore({ infrastructure: INFRA, root: ROOT, now, options: { maxNodes: 2 } });
  store.ingest(topic('!33333389'), packet(0x61)); // !33333389 uploads as a gateway and shares DT1's byte
  for (const from of [0x62, 0x63, 0x64]) store.ingest(topic('!3d506c26'), packet(from));
  store.ingest(topic('!3d506c26'), packet(0x42, { hopStart: 3, hopLimit: 2, relayNode: 0x89 }));
  assert.equal(store.snapshot().infrastructure.find((r) => r.id === '!e20c4c89').lastHeard, null, 'still ambiguous');
});

test('saved state larger than the caps is cut down on load, keeping the most recent and every listed site', () => {
  const t0 = Date.parse('2026-11-14T15:00:00Z');
  const state = {
    version: 1,
    startedAt: t0 - 24 * HOUR,
    lastMessageAt: t0,
    nodes: [
      { id: '!e20c4c89', longName: 'LoCoMT-DT1', shortName: 'DT1', role: 'ROUTER', hw: null, firstHeard: t0 - 20 * HOUR, lastHeard: t0 - 20 * HOUR, pos: null, telemetry: null, heardBy: {} },
      ...Array.from({ length: 2000 }, (_, i) => ({
        id: hex(0x10000000 + i), longName: null, shortName: null, role: null, hw: null, firstHeard: t0 - HOUR, lastHeard: t0 - HOUR + i * 1000, pos: null, telemetry: null,
        heardBy: Object.fromEntries(Array.from({ length: 50 }, (_, g) => [hex(0x20000000 + g), { at: t0 - HOUR + g, hops: 0, hopsAt: t0 - HOUR + g }])),
      })).reverse(), // saved newest first: load must not rely on file order
      { id: 'not-a-node', lastHeard: t0 },
      null,
      { id: '!0000beef' }, // no lastHeard
    ],
    gateways: [
      ...Array.from({ length: 300 }, (_, g) => [hex(0x20000000 + g), { lastUpload: t0 - HOUR + g * 1000, uploads: {} }]),
      ['LongFast', { lastUpload: t0, uploads: {} }],
      ['!0000aaaa', null],
    ],
    hours: [],
  };
  const store = createStore({ infrastructure: INFRA, root: ROOT, now: clockAt('2026-11-14T15:00:00Z'), options: { maxNodes: 100, maxGateways: 20, maxHeardBy: 8 } });
  assert.equal(store.load(state), true);
  assert.equal(store.size.nodes, 100);
  assert.equal(store.size.gateways, 20);
  const saved = store.serialize();
  const ids = saved.nodes.map((n) => n.id);
  assert.ok(ids.includes('!e20c4c89'));
  assert.ok(ids.includes(hex(0x10000000 + 1999)));
  assert.ok(!ids.includes(hex(0x10000000)));
  assert.ok(saved.nodes.every((n) => Object.keys(n.heardBy).length <= 8));
  assert.deepEqual(Object.keys(saved.nodes.at(-1).heardBy), Array.from({ length: 8 }, (_, g) => hex(0x20000000 + 42 + g)));
  assert.deepEqual(saved.gateways.map(([id]) => id), Array.from({ length: 20 }, (_, g) => hex(0x20000000 + 280 + g)));

  // The eviction order survives the load: the next new node pushes out the oldest loaded one.
  store.ingest(topic(), packet(0x99));
  assert.ok(!store.serialize().nodes.some((n) => n.id === hex(0x10000000 + 1901)));
  assert.ok(store.serialize().nodes.some((n) => n.id === hex(0x10000000 + 1902)));
});

test('names and positions in saved state are cleaned again on load', () => {
  const t0 = Date.parse('2026-11-14T15:00:00Z');
  const node = (id, extra) => ({ id, longName: null, shortName: null, role: null, hw: null, firstHeard: t0, lastHeard: t0, pos: null, telemetry: null, heardBy: {}, ...extra });
  const store = createStore({ root: ROOT, now: clockAt('2026-11-14T15:00:00Z') });
  store.load({
    version: 1,
    nodes: [
      node('!00000001', { longName: 'Evil‮live', shortName: '\u0007E⁦V', pos: { lat: 48.85, lon: 2.35, at: t0 } }),
      node('!00000002', { longName: 'Fine', pos: { lat: 32.78, lon: -79.93, at: t0 } }),
      node('!00000003', { longName: '‮⁦', pos: { lat: 'x', lon: null } }),
    ],
  });
  const byId = Object.fromEntries(store.snapshot().nodes.map((n) => [n.id, n]));
  assert.equal(byId['!00000001'].name, 'Evillive');
  assert.equal(byId['!00000001'].shortName, 'EV');
  assert.equal(byId['!00000001'].pos, null);
  assert.deepEqual(byId['!00000002'].pos, { lat: 32.78, lon: -79.93 });
  assert.equal(byId['!00000003'].name, null);
  assert.equal(byId['!00000003'].pos, null);
});

test('a listed site keeps its configured name whatever the mesh claims', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const store = createStore({ infrastructure: INFRA, root: ROOT, now });
  // Forged NODEINFO and map report from the site's id, and the site uploading as a gateway.
  store.ingest(topic('!e20c4c89'), packet(DT1, { portnum: PORTNUM.NODEINFO_APP, payload: user('Totally Down - call 555', 'BAD') }));
  store.ingest(`${ROOT}/2/map/`, packet(0xfb5105a5, { portnum: PORTNUM.MAP_REPORT_APP, payload: mapReport('Renamed', 32.8, -79.86) }));
  const s = store.snapshot();
  assert.equal(s.infrastructure.find((r) => r.id === '!e20c4c89').name, 'LoCoMT-DT1');
  assert.equal(s.gateways.find((g) => g.id === '!e20c4c89').name, 'LoCoMT-DT1');
  assert.equal(s.nodes.find((n) => n.id === '!e20c4c89').name, 'LoCoMT-DT1');
  assert.equal(s.nodes.find((n) => n.id === '!fb5105a5').name, 'LoCoMT-MtP1');
  assert.ok(!JSON.stringify(s).includes('Totally Down'));
  assert.ok(!JSON.stringify(s).includes('Renamed'));

  // An unlisted node is still shown under its own name, and a site without a
  // configured name falls back to the mesh name.
  const loose = createStore({ infrastructure: [{ id: '!e20c4c89' }], root: ROOT, now });
  loose.ingest(topic('!00000005'), packet(5, { portnum: PORTNUM.NODEINFO_APP, payload: user('Member Node') }));
  loose.ingest(topic('!e20c4c89'), packet(DT1, { portnum: PORTNUM.NODEINFO_APP, payload: user('DT1 on air') }));
  const l = loose.snapshot();
  assert.equal(l.nodes.find((n) => n.id === '!00000005').name, 'Member Node');
  assert.equal(l.gateways.find((g) => g.id === '!00000005').name, 'Member Node');
  assert.equal(l.infrastructure[0].name, 'DT1 on air');
});

test('names lose control and bidi characters and are capped by character, not by code unit', () => {
  assert.equal(cleanName('  Plain Name  ', 40), 'Plain Name');
  assert.equal(cleanName('a\u0000b\u001fc\u007fd\u0085e\u009ff', 40), 'abcdef');
  assert.equal(cleanName('line\nbreak\ttab sep ', 40), 'linebreaktabsep');
  // LRM, RLM, ALM, embeddings and overrides (202A-202E), isolates (2066-2069).
  assert.equal(cleanName('‎‏؜A‪‫‬‭‮B⁦⁧⁨⁩C', 40), 'ABC');
  assert.equal(cleanName('x'.repeat(100), NAME_MAX.long).length, 40);
  assert.equal(cleanName('📡'.repeat(10), 4), '📡📡📡📡', 'an emoji is never cut in half');
  assert.equal(cleanName('Café 📡 Ñandú', 40), 'Café 📡 Ñandú', 'ordinary non-ASCII names are untouched');
  assert.equal(cleanName('‮⁦\u0007', 40), '');
  assert.equal(cleanName(undefined, 40), '');
  assert.equal(cleanName(42, 40), '');

  const now = clockAt('2026-11-14T15:00:00Z');
  const store = createStore({ root: ROOT, now });
  store.ingest(topic(), packet(1, { portnum: PORTNUM.NODEINFO_APP, payload: user('Good Name', 'GN') }));
  // A name that is nothing but stripped characters does not erase the old one.
  store.ingest(topic(), packet(1, { portnum: PORTNUM.NODEINFO_APP, payload: user('‮⁦', '\u0007') }));
  store.ingest(topic(), packet(2, { portnum: PORTNUM.NODEINFO_APP, payload: user('‮gnp.exe⁦ node\u0000' + 'y'.repeat(60), 'S‮HORTNAME') }));
  const s = store.snapshot();
  assert.deepEqual([s.nodes.find((n) => n.id === '!00000001').name, s.nodes.find((n) => n.id === '!00000001').shortName], ['Good Name', 'GN']);
  const two = s.nodes.find((n) => n.id === '!00000002');
  assert.equal(two.name, 'gnp.exe node' + 'y'.repeat(28));
  assert.equal(two.shortName, 'SHORTNAM');
  assert.doesNotMatch(JSON.stringify(s), /\\u202e|\\u2066|\\u0000|[‮⁦\u0000]/i);
});

test('positions outside valid ranges or outside the region are not kept', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const store = createStore({ root: ROOT, now });
  const pos = (from) => store.snapshot().nodes.find((n) => n.id === hex(from)).pos;
  const send = (from, lat, lon) => store.ingest(topic(), packet(from, { portnum: PORTNUM.POSITION_APP, payload: position(lat, lon) }));

  send(1, 32.7765, -79.9311); // Charleston
  assert.deepEqual(pos(1), { lat: 32.78, lon: -79.93 }, 'in region, still rounded to about 1 km');
  send(1, 48.8566, 2.3522); // Paris: a forged or misconfigured position
  assert.deepEqual(pos(1), { lat: 32.78, lon: -79.93 }, 'an out-of-region position does not replace a good one');

  send(2, 95, -79.93); // not a latitude
  assert.equal(pos(2), null);
  send(3, 32.78, 190); // not a longitude
  assert.equal(pos(3), null);
  send(4, 40.7128, -74.006); // New York: valid, but not the Lowcountry
  assert.equal(pos(4), null);
  send(5, 34.0, -81.03); // Columbia, SC: inside the generous default box
  assert.deepEqual(pos(5), { lat: 34, lon: -81.03 });
  send(6, 32.08, -81.09); // Savannah
  assert.deepEqual(pos(6), { lat: 32.08, lon: -81.09 });

  // Map reports go through the same check.
  store.ingest(`${ROOT}/2/map/`, packet(7, { portnum: PORTNUM.MAP_REPORT_APP, payload: mapReport('Far Away', 51.5, -0.12) }));
  assert.equal(pos(7), null);
  assert.equal(store.snapshot().nodes.find((n) => n.id === '!00000007').name, 'Far Away', 'the rest of the report is still used');
  assert.equal(store.snapshot().totals.nodesWithPosition, 3);
});

test('the region is configurable and can be turned off, but impossible coordinates never pass', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const send = (store, from, lat, lon) => store.ingest(topic(), packet(from, { portnum: PORTNUM.POSITION_APP, payload: position(lat, lon) }));
  const pos = (store, from) => store.snapshot().nodes.find((n) => n.id === hex(from)).pos;

  const tight = createStore({ root: ROOT, now, options: { positionBounds: parseBounds('32.5,-80.3,33.1,-79.6') } });
  send(tight, 1, 32.78, -79.93);
  send(tight, 2, 34.0, -81.03);
  assert.deepEqual(pos(tight, 1), { lat: 32.78, lon: -79.93 });
  assert.equal(pos(tight, 2), null);

  const open = createStore({ root: ROOT, now, options: { positionBounds: parseBounds('off') } });
  send(open, 1, 48.8566, 2.3522);
  send(open, 2, 120, 2.35);
  assert.deepEqual(pos(open, 1), { lat: 48.86, lon: 2.35 });
  assert.equal(pos(open, 2), null);

  assert.deepEqual(parseBounds(' 30.5, -83.5, 35.5, -77.5 '), { south: 30.5, west: -83.5, north: 35.5, east: -77.5 });
  assert.deepEqual(parseBounds('30.5,-83.5,35.5,-77.5'), { ...DEFAULTS.positionBounds });
  assert.equal(parseBounds('OFF'), null);
  for (const bad of ['', '1,2,3', '35,-83,30,-77', '30,-77,35,-83', '30,-83,95,-77', 'a,b,c,d', '30,,35,-77', '30,-83,35,-77,1']) {
    assert.equal(parseBounds(bad), undefined, bad);
  }
});
