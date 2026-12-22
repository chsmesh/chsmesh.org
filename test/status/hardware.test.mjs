// The hardware model table the collector uses to name a node's device.

import test from 'node:test';
import assert from 'node:assert/strict';
import { HARDWARE_MODELS, hardwareName } from '../../services/status/hardware.mjs';

test('known model numbers map to their Meshtastic names', () => {
  assert.equal(hardwareName(9), 'RAK4631');
  assert.equal(hardwareName(43), 'HELTEC_V3');
  assert.equal(hardwareName(71), 'TRACKER_T1000_E');
  assert.equal(hardwareName(255), 'PRIVATE_HW');
});

test('a number newer than the table still gets a name, and no number gets none', () => {
  assert.equal(hardwareName(254), 'HW_254');
  assert.equal(hardwareName(9999), 'HW_9999');
  assert.equal(hardwareName(0), null, 'UNSET is no model');
  assert.equal(hardwareName(undefined), null);
  assert.equal(hardwareName(null), null);
});

test('the table is frozen, keyed by the enum number and free of duplicates', () => {
  assert.ok(Object.isFrozen(HARDWARE_MODELS));
  const entries = Object.entries(HARDWARE_MODELS);
  assert.ok(entries.length > 100);
  for (const [number, name] of entries) {
    assert.match(number, /^(0|[1-9]\d*)$/);
    assert.ok(Number(number) <= 255, `${number} does not fit the enum`);
    assert.match(name, /^[A-Z0-9_]+$/, `${number}: ${name}`);
    assert.doesNotMatch(name, /^HW_\d+$/, `${name} would be indistinguishable from an unknown model`);
  }
  assert.equal(new Set(entries.map(([, name]) => name)).size, entries.length);
  // Only PRIVATE_HW sits apart from the rest; a gap elsewhere is a dropped line.
  const numbers = entries.map(([number]) => Number(number)).filter((number) => number !== 255);
  assert.deepEqual(numbers, Array.from({ length: numbers.length }, (_, index) => index));
});
