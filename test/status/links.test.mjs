import test from 'node:test';
import assert from 'node:assert/strict';
import { linkAt, trimLinks, nextLink, oneHopEvidence, pickRelay, fewestHops, linksSince } from '../../services/status/links.mjs';

const HOUR = 3600_000;
const T = Date.parse('2026-11-28T12:00:00Z');

test('a link time is read from new and old state alike', () => {
  assert.equal(linkAt({ at: 5, hops: 0 }), 5);
  assert.equal(linkAt(7), 7, 'old state stored the time alone');
  assert.equal(linkAt(undefined), 0);
  assert.equal(linkAt({}), 0);
});

test('trimming keeps the most recently used links', () => {
  const heardBy = { a: { at: 3 }, b: 1, c: { at: 2 }, d: { at: 4 } };
  trimLinks(heardBy, 2);
  assert.deepEqual(Object.keys(heardBy).sort(), ['a', 'd']);
  const small = { a: 1 };
  trimLinks(small, 2);
  assert.deepEqual(small, { a: 1 });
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
  assert.deepEqual(nextLink(T - HOUR, 1, T, day), { at: T, hops: 1, hopsAt: T }, 'old state: the time alone');
  assert.deepEqual(nextLink({ at: T - HOUR, hops: null }, 4, T, day), { at: T, hops: 4, hopsAt: T });
});

test('one-hop evidence: fresh direct reception is yes, older or unknown is maybe', () => {
  const w = { upMs: 6 * HOUR, activeMs: 24 * HOUR };
  assert.equal(oneHopEvidence({ at: T, hops: 0, hopsAt: T - HOUR }, T, w), 'yes');
  assert.equal(oneHopEvidence({ at: T - HOUR, hops: 0 }, T, w), 'yes', 'hopsAt missing: the link time counts');
  assert.equal(oneHopEvidence({ at: T, hops: 0, hopsAt: T - 7 * HOUR }, T, w), 'maybe');
  assert.equal(oneHopEvidence({ at: T, hops: null }, T, w), 'maybe');
  assert.equal(oneHopEvidence({ at: T - 25 * HOUR, hops: null }, T, w), 'no');
  assert.equal(oneHopEvidence({ at: T, hops: 2, hopsAt: T }, T, w), 'no');
  assert.equal(oneHopEvidence(T, T, w), 'no', 'old state carries no hop count');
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
  const heardBy = { g1: { at: T, hops: 2 }, g2: { at: T - 2 * HOUR, hops: 0 }, g3: { at: T, hops: null }, g4: T };
  assert.equal(fewestHops(heardBy, T - 3 * HOUR), 0);
  assert.equal(fewestHops(heardBy, T - HOUR), 2);
  assert.equal(fewestHops({ g3: { at: T, hops: null } }, 0), null);
  assert.equal(linksSince(heardBy, T - HOUR), 3, 'old-state links count by their time');
  assert.equal(linksSince(heardBy, T - 3 * HOUR), 4);
});
