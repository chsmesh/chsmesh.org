import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../../services/status/store.mjs';

// Relay credit by link evidence: when a relay byte matches several
// candidates, the one whose own packets the uploading gateway heard at 0 hops
// gets the credit; otherwise nobody does.
const ROOT = 'msh/US/SC/LoCo';
const GW = '!3d506c26';
const GW2 = '!aabbcc01';
const A = '!e20c4c89'; // site, last byte 0x89
const B = '!00000089'; // site, same last byte
const INFRA = [
  { id: A, name: 'Site A' },
  { id: B, name: 'Site B' },
];
const HOUR = 3600_000;

function setup() {
  let t = Date.parse('2026-11-28T12:00:00Z');
  const now = () => t;
  const store = createStore({ infrastructure: INFRA, root: ROOT, now });
  let id = 1;
  const up = (from, { gw = GW, hopStart = 3, hopLimit = 3, relayNode } = {}) =>
    store.ingest(`${ROOT}/2/e/LongFast/${gw}`, { gatewayId: '', packet: { from, id: id++, hopStart, hopLimit, relayNode, decoded: null, encrypted: null } });
  // A client 2 hops out whose packet reached GW through a relay ending in 0x89.
  const relayed = (gw = GW) => up(0x0a0b0c0d, { gw, hopStart: 3, hopLimit: 1, relayNode: 0x89 });
  const site = (sid) => store.snapshot().infrastructure.find((r) => r.id === sid);
  const advance = (ms) => (t += ms);
  return { store, up, relayed, site, advance, now };
}

test('only one candidate reaches the gateway in one hop: it gets the relay credit', () => {
  const { up, relayed, site, advance, now } = setup();
  up(0x00000089); // B's own packet, uploaded by GW at 0 hops
  advance(2 * HOUR);
  relayed();
  assert.equal(site(B).lastHeard, new Date(now()).toISOString(), 'B credited for the relay');
  assert.equal(site(A).status, 'unseen', 'A has no evidence of reaching GW');
});

test('neither candidate has one-hop evidence: nobody is credited', () => {
  const { relayed, site } = setup();
  relayed();
  assert.equal(site(A).status, 'unseen');
  assert.equal(site(B).status, 'unseen');
});

test('both candidates reach the gateway in one hop: still ambiguous', () => {
  const { up, relayed, site, advance } = setup();
  up(0xe20c4c89);
  up(0x00000089);
  const before = [site(A).lastHeard, site(B).lastHeard];
  advance(2 * HOUR);
  relayed();
  assert.deepEqual([site(A).lastHeard, site(B).lastHeard], before);
});

test('evidence must be at the uploading gateway and inside the active window', () => {
  const { up, relayed, site, advance } = setup();
  up(0x00000089, { gw: GW2 }); // B heard directly, but by another gateway
  const before = site(B).lastHeard;
  advance(2 * HOUR);
  relayed(GW);
  assert.equal(site(B).lastHeard, before, '0 hops at GW2 says nothing about reaching GW');
  assert.equal(site(A).status, 'unseen');

  const s2 = setup();
  s2.up(0x00000089); // direct at GW ...
  s2.advance(25 * HOUR); // ... but 25 h ago
  const old = s2.site(B).lastHeard;
  s2.relayed();
  assert.equal(s2.site(B).lastHeard, old, 'a direct reception older than activeHours is not evidence');
});

test('a listed site with one-hop evidence beats an active unlisted lookalike (#82)', () => {
  const now = { t: Date.parse('2026-11-28T12:00:00Z') };
  const store = createStore({ infrastructure: [INFRA[0]], root: ROOT, now: () => now.t });
  let id = 1;
  const up = (from, gw, extra = {}) =>
    store.ingest(`${ROOT}/2/e/LongFast/${gw}`, { gatewayId: '', packet: { from, id: id++, hopStart: 3, hopLimit: 3, decoded: null, encrypted: null, ...extra } });
  up(0xe20c4c89, GW); // the site, direct at GW
  up(0x00000089, GW2); // an unlisted node with the same byte, active, never heard by GW
  now.t += 2 * HOUR;
  up(0x0a0b0c0d, GW, { hopLimit: 1, relayNode: 0x89 });
  const a = store.snapshot().infrastructure[0];
  assert.equal(a.lastHeard, new Date(now.t).toISOString(), 'the site is credited for the relay');
});

test('a site that went off air stops winning ties once its evidence is older than "up"', () => {
  const { up, relayed, site, advance } = setup();
  up(0xe20c4c89); // A direct at GW, then A dies
  advance(20 * HOUR);
  up(0x00000089, { gw: GW2 }); // B is active elsewhere and is the real relay
  const before = [site(A).lastHeard, site(B).lastHeard];
  relayed();
  assert.deepEqual([site(A).lastHeard, site(B).lastHeard], before, 'a 20 h old direct reception is not evidence');
  assert.equal(site(A).status, 'stale');
});

test('a candidate the gateway heard with an unknown hop count keeps the byte ambiguous', () => {
  const { up, relayed, site, advance } = setup();
  up(0xe20c4c89); // A direct at GW
  up(0x00000089, { hopStart: 0, hopLimit: 0 }); // B at hop limit 0: hops unknown, yet it can only be direct
  const before = [site(A).lastHeard, site(B).lastHeard];
  advance(2 * HOUR);
  relayed();
  assert.deepEqual([site(A).lastHeard, site(B).lastHeard], before, 'B may be one hop from GW too, so nobody is credited');
});

test('a candidate heard directly by the gateway, but too long ago to count, still blocks the tie', () => {
  const { up, relayed, site, advance } = setup();
  up(0x00000089); // B direct at GW
  advance(10 * HOUR);
  up(0xe20c4c89); // A direct at GW, fresh
  const before = [site(A).lastHeard, site(B).lastHeard];
  advance(HOUR);
  relayed();
  assert.deepEqual([site(A).lastHeard, site(B).lastHeard], before);
});

test('a relayed copy (hops > 0) of a candidate is not one-hop evidence', () => {
  const { up, relayed, site, advance } = setup();
  up(0x00000089, { hopStart: 3, hopLimit: 2 }); // B heard by GW through a relay
  const before = site(B).lastHeard;
  advance(2 * HOUR);
  relayed();
  assert.equal(site(B).lastHeard, before);
});

test('the gateway and the sender never compete for the relay byte', () => {
  const now = () => Date.parse('2026-11-28T12:00:00Z');
  const pkt = (from, id) => ({ gatewayId: '', packet: { from, id, hopStart: 3, hopLimit: 1, relayNode: 0x89, decoded: null, encrypted: null } });
  // The uploading gateway ends in 0x89 and has uploaded its own packets, but
  // it cannot be the last relay into itself: A is the only candidate.
  const s1 = createStore({ infrastructure: [INFRA[0]], root: ROOT, now });
  s1.ingest(`${ROOT}/2/e/LongFast/!12345689`, { gatewayId: '', packet: { from: 0x12345689, id: 1, hopStart: 3, hopLimit: 3, decoded: null, encrypted: null } });
  s1.ingest(`${ROOT}/2/e/LongFast/!12345689`, pkt(0x0a0b0c0d, 2));
  assert.equal(s1.snapshot().infrastructure[0].status, 'up', 'gateway excluded, A credited');

  // The sender ends in 0x89 too: it did not relay its own packet.
  const s2 = createStore({ infrastructure: [INFRA[0]], root: ROOT, now });
  s2.ingest(`${ROOT}/2/e/LongFast/${GW}`, pkt(0x0b0c0d89, 3));
  assert.equal(s2.snapshot().infrastructure[0].status, 'up', 'sender excluded, A credited');
});

test('a relay credit never adds a link, so it cannot become evidence later', () => {
  const { store, up, relayed, site, advance, now } = setup();
  up(0x00000089);
  advance(HOUR);
  relayed(); // B credited
  assert.equal(site(B).lastHeard, new Date(now()).toISOString());
  const b = store.serialize().nodes.find((n) => n.id === B);
  assert.deepEqual(Object.keys(b.heardBy), [GW], 'only the real 0-hop upload is a link');
  assert.equal(store.serialize().nodes.find((n) => n.id === A), undefined, 'A got no node entry or link');
});
