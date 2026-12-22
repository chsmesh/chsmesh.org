import test from 'node:test';
import assert from 'node:assert/strict';
import { createTraffic } from '../../services/status/traffic.mjs';
import { hopHistogram } from '../../services/status/summary.mjs';

const HOUR = 3_600_000;
const T0 = Date.parse('2026-05-01T12:00:00Z');

test('each packet is counted once, in its hour, with its hop count', () => {
  const traffic = createTraffic({ maxSeen: 100, dedupeMs: 600_000 });
  assert.equal(traffic.countPacket('!a:1', 2, T0), true);
  assert.equal(traffic.countPacket('!a:1', 2, T0 + 1000), false, 'a second gateway uploading the same packet');
  assert.equal(traffic.countPacket('!a:2', 7, T0 + 2000), true, 'hopCount() caps hop counts at 7');
  assert.equal(traffic.countPacket('!a:3', null, T0 + HOUR), true, 'an unknown hop count still counts the packet');
  traffic.countText(T0 + 3000);
  assert.deepEqual(traffic.serialize(), [
    [T0, { packets: 2, text: 1, hops: [0, 0, 1, 0, 0, 0, 0, 1] }],
    [T0 + HOUR, { packets: 1, text: 0, hops: [0, 0, 0, 0, 0, 0, 0, 0] }],
  ]);
  assert.equal(traffic.hours.get(T0).packets, 2);
  assert.deepEqual(traffic.size, { hours: 2, seen: 3 });
});

test('a full de-duplication list forgets its oldest key', () => {
  const traffic = createTraffic({ maxSeen: 2, dedupeMs: 600_000 });
  traffic.countPacket('k1', 0, T0);
  traffic.countPacket('k2', 0, T0);
  traffic.countPacket('k3', 0, T0);
  assert.equal(traffic.size.seen, 2);
  assert.equal(traffic.countPacket('k1', 0, T0), true, 'k1 was forgotten, so a late copy counts again');
  assert.equal(traffic.countPacket('k3', 0, T0), false);
});

test('prune forgets keys past the de-duplication window and hours before the cutoff', () => {
  const traffic = createTraffic({ maxSeen: 100, dedupeMs: 600_000 });
  traffic.countPacket('old', 0, T0);
  traffic.countPacket('new', 0, T0 + HOUR);
  traffic.prune(T0 + HOUR + 1, T0 + HOUR);
  assert.deepEqual(traffic.size, { hours: 1, seen: 1 });
  assert.deepEqual([...traffic.hours.keys()], [T0 + HOUR]);
  assert.equal(traffic.countPacket('new', 0, T0 + HOUR), false);
  assert.equal(traffic.countPacket('old', 0, T0 + HOUR), true);
});

test('restore rebuilds saved hours from their counts, dropping anything else and damaged entries', () => {
  const traffic = createTraffic({ maxSeen: 100, dedupeMs: 600_000 });
  traffic.restore([
    [String(T0), { packets: 3, text: 1, hops: [3, 0, 0, 0, 0, 0, 0, 0], channels: { LongFast: 3 } }],
    [T0 + HOUR, null],
  ]);
  traffic.restore(undefined);
  traffic.restore(new Map([[T0 + 2 * HOUR, { packets: 1, text: 0, hops: [] }]]));
  assert.deepEqual(traffic.serialize(), [[T0, { packets: 3, text: 1, hops: [3, 0, 0, 0, 0, 0, 0, 0] }]]);
});

test('a restored hour with fewer hop buckets still counts a high-hop packet as a number', () => {
  const traffic = createTraffic({ maxSeen: 100, dedupeMs: 600_000 });
  // Damaged saved state: only two hop buckets.
  traffic.restore([[T0, { packets: 3, text: 0, hops: [1, 2] }]]);
  traffic.countPacket('!a:1', 5, T0 + 1000);
  assert.equal(traffic.hours.get(T0).hops[5], 1, 'not NaN');
  assert.deepEqual(hopHistogram([...traffic.hours.values()]), [1, 2, 0, 0, 0, 1, 0, 0]);
});
