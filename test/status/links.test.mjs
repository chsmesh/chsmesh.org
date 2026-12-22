import test from 'node:test';
import assert from 'node:assert/strict';
import { savedLink, trimLinks, nextLink, oneHopEvidence, pickRelay, fewestHops, gatewayCountSince } from '../../services/status/links.mjs';

const HOUR = 3600_000;
const T = Date.parse('2026-11-28T12:00:00Z');

test('a saved link is brought to the current shape once, or dropped', () => {
  assert.deepEqual(savedLink({ at: 5, hops: 0, hopsAt: 4 }), { at: 5, hops: 0, hopsAt: 4 });
  assert.deepEqual(savedLink({ at: 5, hops: 'x', hopsAt: 4 }), { at: 5, hops: null, hopsAt: 4 });
  assert.deepEqual(savedLink({ at: 5, hops: 8, hopsAt: 4 }), { at: 5, hops: null, hopsAt: 4 }, 'more hops than a packet can travel');
  assert.deepEqual(savedLink({ at: 5, hops: 1.5, hopsAt: 4 }), { at: 5, hops: null, hopsAt: 4 });
  for (const bad of [undefined, null, {}, { at: 'yesterday', hopsAt: 4 }, { at: 5, hops: 2 }, { at: 5, hopsAt: null }, 7, NaN, 'x']) assert.equal(savedLink(bad), null, JSON.stringify(bad));
});

test('trimming keeps the most recently used links', () => {
  const link = (at) => ({ at, hops: null, hopsAt: at });
  const heardBy = { a: link(3), b: link(1), c: link(2), d: link(4) };
  trimLinks(heardBy, 2);
  assert.deepEqual(Object.keys(heardBy).sort(), ['a', 'd']);
  const small = { a: link(1) };
  trimLinks(small, 2);
  assert.deepEqual(small, { a: link(1) });
});

test('the fewest hops are kept while that observation is inside the window', () => {
  const day = 24 * HOUR;
  assert.deepEqual(nextLink(undefined, 2, T, day), { at: T, hops: 2, hopsAt: T });
  const best = { at: T - HOUR, hops: 0, hopsAt: T - HOUR };
  assert.deepEqual(nextLink(best, 2, T, day), { at: T, hops: 0, hopsAt: T - HOUR }, 'fewer hops earlier still count');
  assert.deepEqual(nextLink(best, null, T, day), { at: T, hops: 0, hopsAt: T - HOUR }, 'an unknown count does not replace a known one');
  assert.deepEqual(nextLink(best, 0, T, day), { at: T, hops: 0, hopsAt: T }, 'the same count refreshes hopsAt');
  const old = { at: T - HOUR, hops: 0, hopsAt: T - day };
  assert.deepEqual(nextLink(old, 3, T, day), { at: T, hops: 3, hopsAt: T }, 'an aged-out best is replaced');
  assert.deepEqual(nextLink({ at: T - HOUR, hops: null, hopsAt: T - HOUR }, 4, T, day), { at: T, hops: 4, hopsAt: T });
});

test('one-hop evidence: fresh direct reception is yes, older or unknown is maybe', () => {
  const w = { upMs: 6 * HOUR, activeMs: 24 * HOUR };
  assert.equal(oneHopEvidence({ at: T, hops: 0, hopsAt: T - HOUR }, T, w), 'yes');
  assert.equal(oneHopEvidence({ at: T - HOUR, hops: 0, hopsAt: T - HOUR }, T, w), 'yes');
  assert.equal(oneHopEvidence({ at: T, hops: 0, hopsAt: T - 7 * HOUR }, T, w), 'maybe');
  assert.equal(oneHopEvidence({ at: T, hops: null, hopsAt: T }, T, w), 'maybe');
  assert.equal(oneHopEvidence({ at: T - 25 * HOUR, hops: null, hopsAt: T - 25 * HOUR }, T, w), 'no');
  assert.equal(oneHopEvidence({ at: T, hops: 2, hopsAt: T }, T, w), 'no');
  assert.equal(oneHopEvidence(undefined, T, w), 'no');
});

test('a relay is credited only to a clear winner', () => {
  const ev = (map) => (id) => map[id];
  assert.equal(pickRelay([]), null);
  assert.equal(pickRelay(['a']), 'a');
  assert.equal(pickRelay(['a', 'b']), null, 'several, and no gateway to judge by');
  assert.equal(pickRelay(['a', 'b'], ev({ a: 'yes', b: 'no' })), 'a');
  assert.equal(pickRelay(['a', 'b'], ev({ a: 'yes', b: 'maybe' })), null);
  assert.equal(pickRelay(['a', 'b'], ev({ a: 'yes', b: 'yes' })), null);
  assert.equal(pickRelay(['a', 'b'], ev({ a: 'maybe', b: 'no' })), null);
});

test('fewest hops and gateway counts look only at links used since the cut-off', () => {
  const link = (at, hops) => ({ at, hops, hopsAt: at });
  const heardBy = { g1: link(T, 2), g2: link(T - 2 * HOUR, 0), g3: link(T, null), g4: link(T - 4 * HOUR, 1) };
  assert.equal(fewestHops(heardBy, T - 3 * HOUR), 0);
  assert.equal(fewestHops(heardBy, T - HOUR), 2);
  assert.equal(fewestHops({ g3: link(T, null) }, 0), null);
  assert.equal(gatewayCountSince(heardBy, T - HOUR), 2);
  assert.equal(gatewayCountSince(heardBy, T - 5 * HOUR), 4);
});
