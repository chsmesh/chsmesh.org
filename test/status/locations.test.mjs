// Owner-opted-in approximate locations for routers and MQTT gateways
// (services/status/locations.mjs, site-locations.json) and how the snapshot
// places them on the /status map.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { cleanLocations, siteIcon, precisionOf, areaRadiusM, MAX_PRECISION } from '../../services/status/locations.mjs';
import { decodeServiceEnvelope } from '../../services/status/mesh.mjs';
import { createStore, DEFAULTS } from '../../services/status/store.mjs';
import { loadLocations } from '../../services/status/server.mjs';

const fixtures = JSON.parse(fs.readFileSync(new URL('./fixtures.json', import.meta.url), 'utf8'));
const env = (name) => decodeServiceEnvelope(Buffer.from(fixtures[name], 'hex'));
const ROOT = 'msh/US/SC/LoCo';
const topic = (channel, gw) => `${ROOT}/2/e/${channel}/${gw}`;
const BOUNDS = DEFAULTS.positionBounds;

function clockAt(iso) {
  let t = Date.parse(iso);
  const now = () => t;
  now.advance = (ms) => (t += ms);
  return now;
}

test('coordinates are always rounded, never finer than about 1 km', () => {
  const [a, b, c] = cleanLocations(
    [
      { id: '!E20C4C89', kind: 'router', lat: 32.784567, lon: -79.931234 },
      { id: '!fb5105a5', kind: 'router', lat: 32.834567, lon: -79.861234, precision: 1 },
      { id: '!a0021c09', kind: 'gateway', lat: 32.811111, lon: -80.055555, precision: 6 },
    ],
    { bounds: BOUNDS }
  );
  assert.deepEqual(a, { id: '!e20c4c89', kind: 'router', precision: 2, pos: { lat: 32.78, lon: -79.93 } });
  assert.deepEqual(b.pos, { lat: 32.8, lon: -79.9 });
  assert.equal(b.precision, 1);
  assert.equal(c.precision, MAX_PRECISION, 'a finer precision is clamped to 2 places');
  assert.deepEqual(c.pos, { lat: 32.81, lon: -80.06 });
  assert.equal(precisionOf(-1), 0);
  assert.equal(precisionOf('2'), MAX_PRECISION);
  assert.equal(areaRadiusM(2), 557);
  assert.equal(areaRadiusM(1), 5566);
});

test('bad entries, extra fields and places outside the region are dropped', () => {
  const warnings = [];
  const list = cleanLocations(
    [
      { id: 'e20c4c89', kind: 'router', lat: 32.78, lon: -79.93 },
      { id: '!e20c4c89', kind: 'repeater', lat: 32.78, lon: -79.93 },
      { id: '!e20c4c89', kind: 'router', lat: '32.78', lon: -79.93 },
      { id: '!d268ab09', kind: 'router', lat: 40.71, lon: -74.0 },
      { id: '!e87a08a7', kind: 'both', lat: 32.88, lon: -80.01, address: '1 Main St', owner: 'someone' },
      { id: '!E87A08A7', kind: 'gateway', lat: 32.5, lon: -80.5 },
      null,
    ],
    { bounds: BOUNDS, warn: (m) => warnings.push(m) }
  );
  assert.deepEqual(list, [{ id: '!e87a08a7', kind: 'both', precision: 2, pos: { lat: 32.88, lon: -80.01 } }]);
  assert.equal(warnings.length, 6);
  assert.deepEqual(cleanLocations(undefined), []);
  assert.equal(cleanLocations([{ id: '!d268ab09', kind: 'router', lat: 40.71, lon: -74.0 }], { bounds: null }).length, 1);
});

test('icon: router, smaller gateway, and a router that is also a gateway gets a badge', () => {
  assert.deepEqual(siteIcon('router'), { icon: 'router', badge: false });
  assert.deepEqual(siteIcon('router', true), { icon: 'router', badge: true }, 'a listed router seen uploading to MQTT');
  assert.deepEqual(siteIcon('both'), { icon: 'router', badge: true });
  assert.deepEqual(siteIcon('gateway', true), { icon: 'gateway', badge: false });
});

test('the shipped list is opt-in: every entry is already in its shown form', () => {
  const raw = loadLocations({ warn: (m) => assert.fail(m) });
  assert.ok(Array.isArray(raw));
  const clean = cleanLocations(raw, { bounds: BOUNDS, warn: (m) => assert.fail(m) });
  assert.equal(clean.length, raw.length, 'no entry is dropped');
  for (const [i, e] of raw.entries()) {
    assert.deepEqual({ lat: e.lat, lon: e.lon }, clean[i].pos, `${e.id} lists coordinates finer than its precision`);
    for (const key of Object.keys(e)) assert.ok(['id', 'kind', 'lat', 'lon', 'precision'].includes(key), `${e.id} lists ${key}`);
  }
});

test('snapshot draws only listed sites, quiet ones too, at the rounded spot', () => {
  const now = clockAt('2026-11-14T15:00:00Z');
  const store = createStore({
    infrastructure: [{ id: '!e20c4c89', name: 'LoCoMT-DT1', area: 'Downtown' }],
    locations: [
      { id: '!fb5105a5', kind: 'router', lat: 32.834567, lon: -79.861234, precision: 1 },
      { id: '!3d506c26', kind: 'router', lat: 32.811, lon: -80.044 },
      { id: '!7b91d1d4', kind: 'gateway', lat: 32.9, lon: -80.1 },
    ],
    root: ROOT,
    now,
  });
  // DT1 (listed in infrastructure, not in site-locations) broadcasts its own
  // position; !3d506c26 uploads as a gateway.
  store.ingest(topic('LongFast', '!3d506c26'), env('nodeinfo'));
  store.ingest(topic('LongFast', '!3d506c26'), env('position'));
  const s = store.snapshot();

  assert.deepEqual(s.sites.map((x) => x.id), ['!fb5105a5', '!3d506c26', '!7b91d1d4']);
  assert.ok(!s.sites.some((x) => x.id === '!e20c4c89'), 'a node not on the opt-in list is never placed from it');

  const mtp = s.sites[0];
  assert.deepEqual(mtp.pos, { lat: 32.8, lon: -79.9 });
  assert.equal(mtp.status, 'unseen', 'a quiet listed site is still drawn');
  assert.equal(mtp.approximate, true);
  assert.equal(mtp.radiusM, 5566);
  assert.deepEqual([mtp.icon, mtp.badge], ['router', false]);

  const wa1 = s.sites[1];
  assert.deepEqual(wa1.pos, { lat: 32.81, lon: -80.04 });
  assert.deepEqual([wa1.icon, wa1.badge], ['router', true], 'uploading to MQTT earns the gateway badge');
  assert.equal(wa1.status, 'up');

  assert.deepEqual([s.sites[2].icon, s.sites[2].badge], ['gateway', false]);
  assert.equal(s.sites[2].status, 'unseen');

  now.advance(2 * 24 * 3600_000);
  assert.equal(store.snapshot().sites[1].status, 'down');
});
