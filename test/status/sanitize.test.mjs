import test from 'node:test';
import assert from 'node:assert/strict';
import {
  POSITION_DECIMALS, FEED_SKEW_MS, cleanNodeId, isFiniteNumber, isCount, roundPosition, isCoordinate, inBounds, inRegion, validBounds, hopCount, senderId, feedNodeId, feedTime, hasSignal,
} from '../../services/status/sanitize.mjs';
import { MAX_HOPS } from '../../services/status/mesh.mjs';

const BOX = { south: 30.5, west: -83.5, north: 35.5, east: -77.5 };

test('gateway ids are lower-cased node ids; anything else is empty', () => {
  assert.equal(cleanNodeId('!ABCD1234'), '!abcd1234');
  assert.equal(cleanNodeId('Ops'), null);
  assert.equal(cleanNodeId('!abcd12345'), null);
  assert.equal(cleanNodeId(null), null);
});

test('positions are rounded to POSITION_DECIMALS, about 1 km', () => {
  assert.equal(POSITION_DECIMALS, 2);
  assert.equal(roundPosition(32.78456), 32.78);
  assert.equal(roundPosition(-79.93611), -79.94);
  assert.equal(roundPosition(32.78456, 1), 32.8);
});

test('coordinates must be finite and on the globe; the region check is optional', () => {
  assert.equal(isCoordinate(32.7, -79.9), true);
  assert.equal(isCoordinate(90, 180), true);
  assert.equal(isCoordinate(90.01, 0), false);
  assert.equal(isCoordinate(0, -180.5), false);
  assert.equal(isCoordinate(NaN, 0), false);
  assert.equal(inBounds(30.5, -77.5, BOX), true, 'edges are inside');
  assert.equal(inBounds(35.51, -80, BOX), false);
  assert.equal(inRegion(32.7, -79.9, BOX), true);
  assert.equal(inRegion(45, -79, BOX), false);
  assert.equal(inRegion(45, -79, null), true);
  assert.equal(inRegion(Infinity, -79, null), false);
});

test('saved times must be finite numbers and saved counts whole numbers of at least 0', () => {
  assert.equal(isFiniteNumber(0), true);
  assert.equal(isFiniteNumber(-1.5), true);
  for (const bad of [NaN, Infinity, '1', null, undefined]) assert.equal(isFiniteNumber(bad), false);
  assert.equal(isCount(0), true);
  assert.equal(isCount(3), true);
  for (const bad of [-1, 1.5, NaN, '2', null]) assert.equal(isCount(bad), false);
});

test('region boxes must be ordered and on the globe', () => {
  assert.equal(validBounds(BOX), true);
  assert.equal(validBounds(null), false);
  assert.equal(validBounds({ ...BOX, south: 36 }), false);
  assert.equal(validBounds({ ...BOX, east: 181 }), false);
  assert.equal(validBounds({ ...BOX, west: NaN }), false);
});

test('hop count comes from hop_start and hop_limit, null when unknown', () => {
  assert.equal(hopCount(3, 3), 0);
  assert.equal(hopCount(7, 5), 2);
  assert.equal(hopCount(0, 0), null, 'hop_start 0: firmware too old to say');
  assert.equal(hopCount(3, 5), null, 'limit above start: nonsense');
  assert.equal(MAX_HOPS, 7);
  assert.equal(hopCount(200, 0), MAX_HOPS);
});

test('a packet sender is a single node: not 0 (no from) and not broadcast', () => {
  assert.equal(senderId(0xf196051c), '!f196051c');
  assert.equal(senderId(1), '!00000001');
  assert.equal(senderId(0), null, 'a packet decoded with no from');
  assert.equal(senderId(0xffffffff), null, 'broadcast');
  assert.equal(senderId(-1), null);
  assert.equal(senderId(1.5), null);
  assert.equal(senderId(undefined), null);
});

test('feeder node ids may be numbers or !ids', () => {
  assert.equal(feedNodeId(0xf196051c), '!f196051c');
  assert.equal(feedNodeId('!F196051C'), '!f196051c');
  assert.equal(feedNodeId(0), null);
  assert.equal(feedNodeId(0xffffffff), null, 'broadcast');
  assert.equal(feedNodeId(1.5), null);
  assert.equal(feedNodeId('f196051c'), null);
  assert.equal(feedNodeId(undefined), null);
});

test('feeder timestamps are believed only inside the skew and the retention window', () => {
  const t = Date.parse('2026-11-28T12:00:00Z');
  const day = 24 * 3600_000;
  assert.equal(feedTime(t / 1000 - 60, t, day), t - 60_000);
  assert.equal(feedTime((t + FEED_SKEW_MS) / 1000, t, day), t, 'slightly ahead is clamped to now');
  assert.equal(feedTime((t + FEED_SKEW_MS + 1000) / 1000, t, day), null);
  assert.equal(feedTime((t - day - 1000) / 1000, t, day), null);
  assert.equal(feedTime(undefined, t, day), null);
  assert.equal(feedTime(0, t, day), null);
  assert.equal(feedTime('soon', t, day), null);
});

test('a signal reading of 0 or a non-number means no reading', () => {
  assert.equal(hasSignal(-6.5), true);
  assert.equal(hasSignal(0), false);
  assert.equal(hasSignal('-100'), false);
  assert.equal(hasSignal(NaN), false);
  assert.equal(hasSignal(undefined), false);
});
