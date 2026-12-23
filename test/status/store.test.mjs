import test from 'node:test';
import assert from 'node:assert/strict';
import { PORTNUM } from '../../services/status/mesh.mjs';
import { createStore, resolveOptions, DEFAULTS, uploaderOf, publicData, restoreTimes } from '../../services/status/store.mjs';
import { parseTopic } from '../../services/status/sanitize.mjs';
import { ROOT, clockAt, env, topic } from './helpers.mjs';

const INFRA = [
  { id: '!e20c4c89', name: 'LoCoMT-DT1', area: 'Downtown' },
  { id: '!fb5105a5', name: 'LoCoMT-MtP1', area: 'Mount Pleasant' },
];


test('topics outside the LoCo root or not packet uploads are ignored', () => {
  assert.deepEqual(parseTopic(`${ROOT}/2/e/LongFast/!abcd1234`, ROOT), { kind: 'packet', channel: 'LongFast', gateway: '!abcd1234' });
  assert.deepEqual(parseTopic(`${ROOT}/2/map/`, ROOT), { kind: 'map' });
  assert.equal(parseTopic(`${ROOT}/2/json/LongFast/!abcd1234`, ROOT), null);
  assert.equal(parseTopic('msh/US/2/e/LongFast/!abcd1234', ROOT), null);
  assert.equal(parseTopic('locomesh/feed/TailsWCU/stats', ROOT), null);
});

test('store builds node, gateway and infrastructure state without keeping message text', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const store = createStore({ infrastructure: INFRA, root: ROOT, now });
  store.ingest(topic('LongFast'), env('nodeinfo'));
  store.ingest(topic('LongFast'), env('position'));
  store.ingest(topic('LongFast'), env('telemetry'));
  store.ingest(topic('LongFast'), env('text'));
  // The same packet uploaded by a second gateway counts once.
  store.ingest(topic('LongFast', '!7b91d1d4'), env('text'));
  store.ingest(topic('LoCo-Chat'), env('locoChat'));
  store.ingest(`${ROOT}/2/map/`, env('mapReport'));

  const s = store.snapshot();
  const dt1 = s.nodes.find((n) => n.id === '!e20c4c89');
  assert.equal(dt1.name, 'LoCoMT-DT1');
  assert.equal(dt1.role, 'ROUTER');
  assert.equal(dt1.hw, 'RAK4631');
  assert.deepEqual(dt1.pos, { lat: 32.78, lon: -79.93 }, 'positions are rounded to about 1 km');
  assert.equal(dt1.infrastructure, true);

  const wa1 = s.nodes.find((n) => n.id === '!3d506c26');
  assert.equal(wa1.name, 'LoWattMT-WA1', 'map reports name nodes');
  assert.equal(wa1.role, 'CLIENT_BASE');
  assert.deepEqual(wa1.pos, { lat: 32.79, lon: -80.02 });

  const pocket = s.nodes.find((n) => n.id === '!af3709d2');
  assert.equal(pocket.hops, 1, 'fewest hops seen: 2 on LongFast, 1 on LoCo-Chat');
  assert.equal(pocket.gateways, 2);

  assert.equal(s.totals.packets24h, 5, 'nodeinfo, position, telemetry, one text, one LoCo-Chat');
  assert.equal(s.totals.textMessages24h, 1, 'LongFast text counted once; LoCo-Chat is not readable');
  assert.equal(s.channels, undefined, 'per-channel counts are not published');
  assert.equal(s.totals.channelUtilizationMedian, 4.3);
  assert.equal(s.totals.gatewaysOnline, 2);

  const json = JSON.stringify(s);
  // 'LoCo-Chat' stands for any private channel name: counted, never published.
  for (const secret of ['secret hello', 'private chat', '32.7765432', '-79.9312345', 'LoCo-Chat']) {
    assert.equal(json.includes(secret), false, `snapshot must not contain ${secret}`);
  }

  const infra = Object.fromEntries(s.infrastructure.map((r) => [r.id, r]));
  assert.equal(infra['!e20c4c89'].status, 'up');
  assert.equal(infra['!e20c4c89'].channelUtilization, 4.3);
  assert.equal(infra['!fb5105a5'].status, 'unseen', 'never heard is not down');
  assert.equal(infra['!fb5105a5'].lastHeard, null);
  assert.equal(infra['!e20c4c89'].activity.length, 56, '7 days of 3-hour blocks');
  assert.equal(infra['!e20c4c89'].activity.at(-1), 1);
});

test('a packet with no sender, or a broadcast sender, is ignored outright', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const store = createStore({ infrastructure: INFRA, root: ROOT, now });
  for (const from of [0, 0xffffffff]) {
    const envelope = env('text');
    envelope.packet.from = from;
    assert.deepEqual(store.ingest(topic('LongFast'), envelope), { ignored: true });
  }
  const s = store.snapshot();
  assert.equal(s.totals.activeNodes, 0, 'no !00000000 or !ffffffff node');
  assert.equal(s.nodes.length, 0);
  assert.equal(s.totals.packets24h, 0);
  assert.equal(s.totals.gatewaysOnline, 0, 'a malformed upload does not count for its gateway');
  assert.equal(s.lastMessageAt, null, 'nor as the last usable upload');
  assert.equal(s.infrastructure.find((r) => r.id === '!e20c4c89').status, 'unseen', 'and credits no relay');
});

test('relay bytes credit infrastructure only when unambiguous', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const store = createStore({ infrastructure: INFRA, root: ROOT, now });
  // The text fixture was relayed by byte 0x89, which only !e20c4c89 ends in.
  store.ingest(topic('LongFast'), env('text'));
  const s = store.snapshot();
  assert.equal(s.infrastructure.find((r) => r.id === '!e20c4c89').status, 'up');

  // Once another known node ends in 0x89 the byte is ambiguous and credits nobody.
  const now2 = clockAt('2026-11-14T15:00:00Z');
  const store2 = createStore({ infrastructure: [...INFRA, { id: '!00000089', name: 'Other' }], root: ROOT, now: now2 });
  store2.ingest(topic('LongFast'), env('text'));
  assert.equal(store2.snapshot().infrastructure.find((r) => r.id === '!e20c4c89').status, 'unseen');
});

test('a node heard once blocks a relay byte only while it is active', () => {
  // 2026-11-27: !acaac41c sent two packets once and shared LoWatt 5900's last
  // byte, which hid every relay by 5900 for the full 7-day retention.
  const now = clockAt('2026-11-14T15:00:00Z');
  const store = createStore({ infrastructure: INFRA, root: ROOT, now });
  const dt1 = () => store.snapshot().infrastructure.find((r) => r.id === '!e20c4c89');
  // Another node ending in 0x89 is heard once, directly.
  store.ingest(topic('LongFast'), { gatewayId: '', packet: { from: 0x00000089, id: 1, hopStart: 3, hopLimit: 3, decoded: null, encrypted: null } });
  now.advance(2 * 3600_000);
  // The text fixture was relayed by byte 0x89: ambiguous while the other node is active.
  store.ingest(topic('LongFast'), env('text'));
  assert.equal(dt1().status, 'unseen');
  now.advance(23 * 3600_000);
  store.ingest(topic('LongFast'), env('text'));
  assert.equal(dt1().status, 'up', 'the other node went quiet 25 h ago, so 0x89 credits !e20c4c89 again');
  // An infrastructure site sharing the byte stays ambiguous however quiet it is.
  const store2 = createStore({ infrastructure: [...INFRA, { id: '!00000089', name: 'Other' }], root: ROOT, now });
  store2.ingest(topic('LongFast'), env('text'));
  assert.equal(store2.snapshot().infrastructure.find((r) => r.id === '!e20c4c89').status, 'unseen');
});

test('the sender and the hearing gateway never block a relay byte, an uploading gateway does', () => {
  const relayed = (from, id) => ({ gatewayId: '', packet: { from, id, hopStart: 3, hopLimit: 2, relayNode: 0x89, decoded: null, encrypted: null } });
  const dt1 = (store) => store.snapshot().infrastructure.find((r) => r.id === '!e20c4c89');

  // The sender shares the byte, but with hops > 0 it did not transmit this copy.
  let now = clockAt('2026-11-14T15:00:00Z');
  let store = createStore({ infrastructure: INFRA, root: ROOT, now });
  store.ingest(topic('LongFast'), relayed(0x00000089, 1));
  assert.equal(dt1(store).status, 'up');

  // Nor did the gateway that heard it.
  store = createStore({ infrastructure: INFRA, root: ROOT, now });
  store.ingest(topic('LongFast', '!11111189'), relayed(0x12345678, 1));
  assert.equal(dt1(store).status, 'up');

  // A same-byte gateway that is still uploading blocks the credit, even
  // though its own packets were last heard more than 24 h ago.
  now = clockAt('2026-11-14T15:00:00Z');
  store = createStore({ infrastructure: INFRA, root: ROOT, now });
  store.ingest(topic('LongFast'), { gatewayId: '', packet: { from: 0x11111189, id: 1, hopStart: 3, hopLimit: 3, decoded: null, encrypted: null } });
  now.advance(30 * 3600_000);
  store.ingest(topic('LongFast', '!11111189'), { gatewayId: '', packet: { from: 0x12345678, id: 2, hopStart: 3, hopLimit: 3, decoded: null, encrypted: null } });
  store.ingest(topic('LongFast'), relayed(0x12345678, 3));
  assert.equal(dt1(store).status, 'unseen');
});

test('a never-heard site is unseen for the grace period, then down, and stays out of the headline count', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const store = createStore({ infrastructure: INFRA, root: ROOT, now });
  store.ingest(topic('LongFast'), env('nodeinfo'));
  const mtp = (s) => s.infrastructure.find((r) => r.id === '!fb5105a5');
  let s = store.snapshot();
  assert.equal(mtp(s).status, 'unseen');
  assert.deepEqual([s.totals.infrastructureUp, s.totals.infrastructureTotal, s.totals.infrastructureUnseen], [1, 2, 1]);

  now.advance(6 * 86400_000);
  assert.equal(mtp(store.snapshot()).status, 'unseen');
  // The grace period is per site and survives a restart.
  const restarted = createStore({ infrastructure: [...INFRA, { id: '!0000aaaa', name: 'New site' }], root: ROOT, now });
  assert.equal(restarted.load(JSON.parse(JSON.stringify(store.serialize()))), true);
  now.advance(2 * 86400_000);
  s = restarted.snapshot();
  assert.equal(mtp(s).status, 'down');
  assert.equal(mtp(s).lastHeard, null);
  assert.equal(s.infrastructure.find((r) => r.id === '!0000aaaa').status, 'unseen', 'a site added later gets its own grace period');
  assert.equal(s.totals.infrastructureUnseen, 1);
});

test('a node heard before it was listed as infrastructure keeps that evidence', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const before = createStore({ infrastructure: [], root: ROOT, now });
  before.ingest(topic('LongFast'), env('nodeinfo'));
  const heardAt = new Date(now()).toISOString();
  now.advance(2 * 3600_000);
  const after = createStore({ infrastructure: INFRA, root: ROOT, now });
  after.load(JSON.parse(JSON.stringify(before.serialize())));
  const dt = () => after.snapshot().infrastructure.find((r) => r.id === '!e20c4c89');
  assert.equal(dt().status, 'up');
  assert.equal(dt().lastHeard, heardAt);
  now.advance(30 * 3600_000);
  assert.equal(dt().status, 'down', 'and it ages like any other site');

  // The same holds for a site first seen only as an uploading gateway.
  const gwOnly = createStore({ infrastructure: [], root: ROOT, now });
  gwOnly.ingest(topic('LongFast', '!fb5105a5'), env('text'));
  const listed = createStore({ infrastructure: INFRA, root: ROOT, now });
  listed.load(JSON.parse(JSON.stringify(gwOnly.serialize())));
  assert.equal(listed.snapshot().infrastructure.find((r) => r.id === '!fb5105a5').status, 'up');
  // The evidence is carried into the site's own last-heard time, and saved with it.
  assert.deepEqual(new Map(after.serialize().infraLast).get('!e20c4c89'), Date.parse(heardAt));
});

test('saved site times and activity for a site no longer listed are dropped on load', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const a = createStore({ infrastructure: INFRA, root: ROOT, now });
  a.ingest(topic('LongFast'), env('nodeinfo'));
  a.ingestFeed('locomesh/feed/m/rx', { ts: now() / 1000, from: 0xfb5105a5, rssi: -100 });
  const state = JSON.parse(JSON.stringify(a.serialize()));
  const ids = (key) => state[key].map(([id]) => id).sort();
  assert.deepEqual(ids('infraLast'), ['!e20c4c89']);
  assert.deepEqual(ids('infraFeed'), ['!fb5105a5']);
  assert.deepEqual(ids('infraBlocks'), ['!e20c4c89', '!fb5105a5']);
  // A hand-edited file may also name ids that were never listed.
  state.infraLast.push(['!0000beef', now()]);
  state.infraBlocks.push(['!0000beef', [now()]]);

  const b = createStore({ infrastructure: INFRA.slice(1), root: ROOT, now });
  assert.equal(b.load(state), true);
  const saved = b.serialize();
  for (const key of ['infraLast', 'infraFeed', 'infraBlocks', 'infraSince']) {
    assert.deepEqual(saved[key].map(([id]) => id), key === 'infraLast' ? [] : ['!fb5105a5'], key);
  }
});

test('status ages from up to stale to down and old data is pruned', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const store = createStore({ infrastructure: INFRA, root: ROOT, now });
  store.ingest(topic('LongFast'), env('nodeinfo'));
  now.advance(7 * 3600_000);
  assert.equal(store.snapshot().infrastructure[0].status, 'stale');
  now.advance(20 * 3600_000);
  const s = store.snapshot();
  assert.equal(s.infrastructure[0].status, 'down');
  assert.equal(s.totals.activeNodes, 0);
  assert.equal(s.gateways.length, 0, 'gateways silent for a day are not listed');

  now.advance(8 * 86400_000);
  store.prune();
  assert.equal(store.size.hours, 0);
  assert.equal(store.size.gateways, 0);
});

test('fewest hops is forgotten once that observation leaves the active window', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const store = createStore({ infrastructure: INFRA, root: ROOT, now });
  let id = 1;
  const heard = (hopLimit) =>
    store.ingest(topic('LongFast'), { gatewayId: '', packet: { from: 0x0a0b0c0d, id: id++, hopStart: 3, hopLimit, decoded: null, encrypted: null } });
  const hops = () => store.snapshot().nodes.find((n) => n.id === '!0a0b0c0d').hops;

  heard(3); // direct, once
  now.advance(12 * 3600_000);
  heard(0); // three relays from here on
  assert.equal(hops(), 0, 'the direct path is still inside the 24 h window');
  now.advance(13 * 3600_000);
  heard(0);
  assert.equal(hops(), 3, 'the direct path was last seen 25 h ago');
  now.advance(3600_000);
  heard(2); // one relay
  assert.equal(hops(), 1, 'a better count replaces the current one straight away');
});

test('state survives a serialize/load round trip', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const a = createStore({ infrastructure: INFRA, root: ROOT, now });
  a.ingest(topic('LongFast'), env('nodeinfo'));
  a.ingest(topic('LongFast'), env('text'));
  const b = createStore({ infrastructure: INFRA, root: ROOT, now });
  assert.equal(b.load(JSON.parse(JSON.stringify(a.serialize()))), true);
  const sa = a.snapshot();
  const sb = b.snapshot();
  assert.deepEqual(sb.totals, sa.totals);
  assert.deepEqual(sb.infrastructure, sa.infrastructure);
  assert.equal(b.load({ version: 99 }), false);
});

test('channel names are never kept in saved state', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const a = createStore({ infrastructure: INFRA, root: ROOT, now });
  a.ingest(topic('LoCo-Chat'), env('locoChat'));
  assert.doesNotMatch(JSON.stringify(a.serialize()), /LoCo-Chat/);
  // A saved hour is rebuilt from its counts alone, so anything else in it is dropped.
  const old = JSON.parse(JSON.stringify(a.serialize()));
  for (const [, h] of old.hours) h.channels = { 'LoCo-Chat': 1 };
  const b = createStore({ infrastructure: INFRA, root: ROOT, now });
  assert.equal(b.load(old), true);
  assert.doesNotMatch(JSON.stringify(b.serialize()), /LoCo-Chat/);
  assert.equal(b.snapshot().totals.packets24h, 1);
});

test('a channel name containing a slash never leaks into the gateway slot', () => {
  assert.deepEqual(parseTopic(`${ROOT}/2/e/Ops/Zzqq/!3d506c26`, ROOT), { kind: 'packet', channel: 'Ops/Zzqq', gateway: '!3d506c26' });
  assert.equal(parseTopic(`${ROOT}/2/e/Ops/Zzqq`, ROOT).gateway, null);

  const now = clockAt('2026-11-14T15:00:00Z');
  const a = createStore({ infrastructure: INFRA, root: ROOT, now });
  a.ingest(`${ROOT}/2/e/Ops/Zzqq/!3d506c26`, env('locoChat'));
  // No gateway segment at all, and an envelope that claims a bogus one.
  a.ingest(`${ROOT}/2/e/Ops/Zzqq`, { ...env('locoChat'), gatewayId: 'Zzqq' });
  assert.doesNotMatch(JSON.stringify(a.serialize()), /zzqq/i);
  assert.equal(a.size.gateways, 1);

  // A saved state file that holds such a fragment (damaged or edited by hand).
  const old = JSON.parse(JSON.stringify(a.serialize()));
  old.nodes[0].heardBy.zzqq = { at: now(), hops: 0, hopsAt: now() };
  old.gateways.push(['!zzqq', { lastUpload: now(), uploads: {} }]);
  const b = createStore({ infrastructure: INFRA, root: ROOT, now });
  assert.equal(b.load(old), true);
  assert.doesNotMatch(JSON.stringify(b.serialize()), /zzqq/i);
});

test('a damaged hour entry does not abort loading the rest of the state', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const a = createStore({ infrastructure: INFRA, root: ROOT, now });
  a.ingest(topic('LongFast'), env('nodeinfo'));
  const state = JSON.parse(JSON.stringify(a.serialize()));
  state.hours.unshift([String(now() - 3_600_000), null]);
  const b = createStore({ infrastructure: INFRA, root: ROOT, now });
  assert.equal(b.load(state), true);
  assert.deepEqual(b.snapshot().totals, a.snapshot().totals);
  assert.deepEqual(b.snapshot().infrastructure, a.snapshot().infrastructure);
});

test('an hour saved without its counts cannot break the snapshot or later counting', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const a = createStore({ infrastructure: INFRA, root: ROOT, now });
  a.ingest(topic('LongFast'), env('nodeinfo'));
  const state = JSON.parse(JSON.stringify(a.serialize()));
  // The current hour with no hops list, and an earlier one with junk counts.
  state.hours = [[state.hours[0][0], { packets: 3 }], [String(now() - 3_600_000), { packets: -1, text: 'x', hops: [1, null] }]];
  const b = createStore({ infrastructure: INFRA, root: ROOT, now });
  assert.equal(b.load(state), true);
  const snap = b.snapshot();
  assert.equal(snap.totals.packets24h, 3);
  assert.deepEqual(snap.hops, [1, 0, 0, 0, 0, 0, 0, 0]);
  b.ingest(topic('LongFast'), env('text'));
  assert.equal(b.snapshot().totals.packets24h, 4);
});

test('malformed payloads are counted but never throw out of ingest', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const store = createStore({ infrastructure: INFRA, root: ROOT, now });
  const e = env('nodeinfo');
  e.packet.encrypted = Buffer.from('not a real ciphertext');
  assert.doesNotThrow(() => store.ingest(topic('LongFast'), e));
  assert.equal(store.snapshot().totals.packets24h, 1);
  assert.deepEqual(store.ingest('unrelated/topic', e), { ignored: true });
});

test('options override the defaults; unusable caps and bounds fall back to them', () => {
  assert.deepEqual(resolveOptions(), { ...DEFAULTS });
  const opt = resolveOptions({ maxNodes: 10, maxGateways: 0, maxSeen: 2.5, maxHeardBy: undefined, retentionDays: 3, positionBounds: { south: 1, west: 1, north: 0, east: 2 } });
  assert.equal(opt.maxNodes, 10);
  assert.equal(opt.maxGateways, DEFAULTS.maxGateways);
  assert.equal(opt.maxSeen, DEFAULTS.maxSeen);
  assert.equal(opt.maxHeardBy, DEFAULTS.maxHeardBy, 'undefined keeps the default');
  assert.equal(opt.retentionDays, 3);
  assert.equal(opt.positionBounds, DEFAULTS.positionBounds);
  assert.equal(resolveOptions({ positionBounds: null }).positionBounds, null, 'null turns the regional check off');
});

test('the uploader is the gateway the topic names, else the envelope claims, else null', () => {
  const packet = parseTopic(topic('LongFast', '!3d506c26'), ROOT);
  assert.equal(uploaderOf(packet, { gatewayId: '!11111111' }), '!3d506c26');
  const map = parseTopic(`${ROOT}/2/map/`, ROOT);
  assert.equal(uploaderOf(map, { gatewayId: '!11111111' }), '!11111111', 'a map report names no gateway in its topic');
  assert.equal(uploaderOf(map, { gatewayId: 'LongFast' }), null);
  assert.equal(uploaderOf(map, {}), null);
});

test('only LongFast packets are decoded, whether they arrive decoded or encrypted', () => {
  const encrypted = env('text').packet;
  const decoded = env('textDecoded').packet;
  assert.equal(publicData({ channel: 'LongFast' }, encrypted).portnum, PORTNUM.TEXT_MESSAGE_APP);
  assert.equal(publicData({ channel: 'LongFast' }, decoded), decoded.decoded);
  assert.equal(publicData({ channel: 'LoCoChat' }, decoded), null);
  assert.equal(publicData({ channel: 'LongFast' }, env('locoChat').packet), null, 'a packet the default key does not open');
});

test('saved times are restored through the id filter; bad times, bad pairs and a missing list restore nothing', () => {
  const map = new Map([['keep', 1]]);
  restoreTimes(map, [['a', 2], ['b', 'x'], ['c', 3], [7, 4], 'junk', ['e', NaN]], (id) => id !== 'c');
  assert.deepEqual([...map], [['keep', 1], ['a', 2]]);
  restoreTimes(map, undefined);
  restoreTimes(map, new Map([['f', 6]]), () => true);
  restoreTimes(map, [['d', 4]]);
  assert.deepEqual([...map], [['keep', 1], ['a', 2], ['d', 4]]);
});

test('a channel utilisation the node reported as NaN (stored as null) stays out of the median', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const t = now();
  const store = createStore({ root: ROOT, now });
  const node = (id, channelUtilization) => ({ id, longName: null, shortName: null, role: null, hw: null, firstHeard: t, lastHeard: t, pos: null, telemetry: { channelUtilization, airUtilTx: null, at: t }, heardBy: {} });
  assert.equal(store.load({ version: 1, startedAt: t, lastMessageAt: t, nodes: [node('!00000001', 10), node('!00000002', null)], gateways: [] }), true);
  assert.equal(store.snapshot().totals.channelUtilizationMedian, 10);
});

test('bad collector and site times in saved state are dropped, and the rest still loads', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const a = createStore({ infrastructure: INFRA, root: ROOT, now });
  a.ingest(topic('LongFast'), env('nodeinfo'));
  const state = JSON.parse(JSON.stringify(a.serialize()));
  Object.assign(state, {
    startedAt: 'yesterday',
    lastMessageAt: { at: 1 },
    lastFeedAt: 'x',
    infraBlocks: [['!e20c4c89', 5], null, ['!fb5105a5', [now(), 'x', null]]],
    infraLast: [['!e20c4c89', 'x'], 'junk', [7, now()]],
    infraSince: { '!e20c4c89': now() },
    siteSince: 7,
    infraFeed: [null, ['!fb5105a5', 'soon'], ['!fb5105a5', now()]],
  });
  state.hours.unshift(null, 'junk');
  now.advance(60_000);
  const b = createStore({ infrastructure: INFRA, root: ROOT, now });
  assert.equal(b.load(state), true);
  const s = b.snapshot();
  assert.equal(s.collectorSince, new Date(now()).toISOString(), 'an unusable start time keeps the new one');
  assert.equal(s.lastMessageAt, null);
  assert.equal(s.totals.activeNodes, a.snapshot().totals.activeNodes, 'the nodes still load');
  const mtp = s.infrastructure.find((r) => r.id === '!fb5105a5');
  assert.equal(mtp.status, 'up', 'the good feeder time still loads');
  for (const row of s.infrastructure) assert.ok(row.lastHeard === null || !Number.isNaN(Date.parse(row.lastHeard)), row.id);
  const saved = b.serialize();
  for (const key of ['infraLast', 'infraSince', 'siteSince', 'infraFeed']) {
    for (const [id, at] of saved[key]) assert.ok(typeof id === 'string' && Number.isFinite(at), `${key} ${id}`);
  }
  for (const [id, blocks] of saved.infraBlocks) assert.ok(blocks.every(Number.isFinite), `infraBlocks ${id}`);
  assert.equal(saved.lastFeedAt, null);
});

test('a saved hours value that is not a list is ignored, and the rest still loads', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const a = createStore({ infrastructure: INFRA, root: ROOT, now });
  a.ingest(topic('LongFast'), env('nodeinfo'));
  for (const hours of [5, {}, 'x']) {
    const state = { ...JSON.parse(JSON.stringify(a.serialize())), hours };
    const b = createStore({ infrastructure: INFRA, root: ROOT, now });
    assert.equal(b.load(state), true, JSON.stringify(hours));
    assert.deepEqual(b.snapshot().infrastructure, a.snapshot().infrastructure, JSON.stringify(hours));
  }
});

test('a listed site with an empty configured name is labelled like everywhere else: node name, else id', () => {
  const store = createStore({ infrastructure: [{ id: '!aabbccdd', name: '' }], now: () => Date.parse('2026-11-28T13:20:00Z') });
  const [row] = store.snapshot().infrastructure;
  assert.equal(row.name, '!aabbccdd');
});

test('saved links are checked when state is loaded: unusable ones are dropped, an impossible hop count reads unknown', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const a = createStore({ infrastructure: INFRA, root: ROOT, now });
  a.ingest(`${ROOT}/2/e/LongFast/!3d506c26`, env('nodeinfo'));
  const saved = JSON.parse(JSON.stringify(a.serialize()));
  const t = now();
  // A good link, one with an impossible hop count, and three that are not links: a bare time, one without hopsAt, and a string.
  saved.nodes[0].heardBy = {
    '!3d506c26': { at: t - 1000, hops: 0, hopsAt: t - 1000 },
    '!0000aaaa': { at: t - 2000, hops: 99, hopsAt: t - 2000 },
    '!0000bbbb': t,
    '!0000cccc': { at: t, hops: 1 },
    '!0000dddd': 'yesterday',
  };
  const b = createStore({ infrastructure: INFRA, root: ROOT, now });
  assert.equal(b.load(saved), true);
  assert.deepEqual(b.serialize().nodes[0].heardBy, {
    '!3d506c26': { at: t - 1000, hops: 0, hopsAt: t - 1000 },
    '!0000aaaa': { at: t - 2000, hops: null, hopsAt: t - 2000 },
  });
  assert.equal(b.snapshot().nodes[0].gateways, 2);
});

test('saved nodes and gateways are rebuilt field by field and held to the limits live traffic is', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const t = now();
  const hour = Math.floor(t / 3_600_000) * 3_600_000;
  const store = createStore({ root: ROOT, now });
  const good = {
    id: '!00000001', longName: 'A', shortName: 'a', role: 'ROUTER', hw: 'HELTEC_V3', firstHeard: t - 1000, lastHeard: t,
    pos: { lat: 32.78, lon: -79.93, at: t }, telemetry: { channelUtilization: 12.5, airUtilTx: 1.5, at: t }, heardBy: { '!3d506c26': { at: t, hops: 1, hopsAt: t } },
  };
  const damaged = {
    id: '!00000002', longName: 'B\u202e', shortName: 7, role: '<b>admin</b>', hw: 42, firstHeard: 'x', lastHeard: t,
    pos: { lat: 32.78, lon: -79.93 }, telemetry: { channelUtilization: '50', airUtilTx: null, at: 'now' }, heardBy: {}, secret: 'not kept',
  };
  const uploads = { [hour]: 3, [hour - 3_600_000]: 'x', [hour - 7_200_000]: -1, [hour - 10_800_000]: 1.5, junk: 2 };
  assert.equal(store.load({ version: 1, startedAt: t, lastMessageAt: t, nodes: [good, damaged], gateways: [['!3d506c26', { lastUpload: t, uploads, extra: 1 }]] }), true);
  const saved = store.serialize();
  assert.deepEqual(saved.nodes, [
    good,
    { id: '!00000002', longName: 'B', shortName: null, role: null, hw: null, firstHeard: t, lastHeard: t, pos: null, telemetry: null, heardBy: {} },
  ]);
  assert.deepEqual(saved.gateways, [['!3d506c26', { lastUpload: t, uploads: { [hour]: 3 } }]]);
  const unset = createStore({ root: ROOT, now });
  unset.load({ version: 1, startedAt: t, lastMessageAt: t, nodes: [{ ...good, hw: 'UNSET' }], gateways: [] });
  assert.equal(unset.serialize().nodes[0].hw, null, 'hardware model 0, saved as "UNSET" by earlier versions, reads as not known');
  assert.equal(store.snapshot().gateways[0].uploads24h, 3, 'a count saved as text does not turn the sum into a string');

  // Each check on its own: a usable time, so only the field under test can fail.
  const checked = createStore({ root: ROOT, now });
  const nodes = [
    { ...good, id: '!00000003', telemetry: { channelUtilization: '50', airUtilTx: Infinity, at: t } },
    { ...good, id: '!00000004', pos: { lat: 32.7812, lon: -79.9311, at: t } },
    { ...good, id: '!00000005', pos: { lat: 45, lon: -79.93, at: t } },
  ];
  checked.load({ version: 1, startedAt: t, lastMessageAt: t, nodes, gateways: [] });
  const [badReading, unrounded, outside] = checked.serialize().nodes;
  assert.deepEqual(badReading.telemetry, { channelUtilization: null, airUtilTx: null, at: t }, 'a reading that is not a finite number is not reported');
  assert.deepEqual(unrounded.pos, { lat: 32.78, lon: -79.93, at: t }, 'rounded again');
  assert.equal(outside.pos, null, 'outside the region');
});
