// The collector's HTTP side, state file and shutdown, run in this process on
// a port the system picks, with a fake MQTT client in place of the broker
// connection. server.test.mjs starts the real process as well.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createService, readConfig, loadInfrastructure, loadLocations, mqttState, createPersistence, createMessageHandler, createStoreErrorLogger, createRequestErrorLogger, createOversizeLogger, createThrottledLogger, createRequestHandler } from '../../services/status/server.mjs';
import { cleanInfrastructure } from '../../services/status/locations.mjs';
import { createStore } from '../../services/status/store.mjs';
import { DEFAULTS } from '../../services/status/store.mjs';
import { DEFAULT_MAX_PACKET_BYTES, MqttSubscriber } from '../../services/status/mqtt.mjs';

const fixtures = JSON.parse(fs.readFileSync(new URL('./fixtures.json', import.meta.url), 'utf8'));
const ROOT = 'msh/US/SC/LoCo';
const INFRA = [
  { id: '!e20c4c89', name: 'LoCoMT-DT1', area: 'Downtown' },
  { id: '!f196051c', name: 'LoWatt 5900', area: 'West Ashley' },
];
const START = Date.parse('2026-11-28T12:00:00Z');

/** Stands in for MqttSubscriber: records how it was built, never connects. */
class FakeSubscriber extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    this.topics = options.topics;
    this.endpoint = { host: 'broker.test', port: 8883, secure: !options.url.startsWith('mqtt://') };
    this.connected = false;
    this.messages = 0;
    this.oversized = 0;
    this.started = 0;
    this.stopped = 0;
  }
  start() {
    this.started++;
  }
  stop() {
    this.stopped++;
  }
  deliver(topic, payload) {
    this.messages++;
    this.emit('message', topic, Buffer.isBuffer(payload) ? payload : Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload)));
  }
}

function recorder() {
  const lines = [];
  const log = Object.fromEntries(['log', 'warn', 'error'].map((level) => [level, (line) => lines.push(`${level}: ${line}`)]));
  return { lines, log };
}

/** A service that is built but not started. Its data directory is removed when the test ends. */
function build(t, { env = {}, dir, ...deps } = {}) {
  const dataDir = dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'chsmesh-status-http-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const { lines, log } = recorder();
  let clock = START;
  const now = () => clock;
  const exits = [];
  let subscriber = null;
  const service = createService(readConfig({ STATUS_DATA_DIR: dataDir, ...env }, log), {
    log,
    now,
    infrastructure: INFRA,
    exit: (code) => exits.push(code),
    createSubscriber: (options) => (subscriber = new FakeSubscriber(options)),
    ...deps,
  });
  t.after(() => new Promise((resolve) => (service.server.listening ? service.server.close(resolve) : resolve())));
  const get = async (target, init) => {
    const res = await fetch(`http://127.0.0.1:${service.server.address().port}${target}`, init);
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, json: text ? JSON.parse(text) : undefined };
  };
  return { service, dataDir, stateFile: path.join(dataDir, 'status-state.json'), lines, exits, get, now, advance: (ms) => (clock += ms), subscriber: () => subscriber };
}

async function started(t, options) {
  const built = build(t, options);
  await built.service.start(0, '127.0.0.1');
  return built;
}

test('settings come from the environment with the documented defaults', () => {
  const { lines, log } = recorder();
  assert.deepEqual(readConfig({}, log), {
    port: 3001,
    mqttUrl: 'mqtts://mqtt.locomesh.cc:8883',
    mqttAllowPlaintext: false,
    mqttMaxPacketBytes: DEFAULT_MAX_PACKET_BYTES,
    mqttUsername: 'chsmesh-status',
    mqttPassword: '',
    mqttRoot: ROOT,
    feedTopics: [],
    dataDir: '/data',
    storeOptions: { maxNodes: DEFAULTS.maxNodes, maxGateways: DEFAULTS.maxGateways, maxSnapshotNodes: DEFAULTS.maxSnapshotNodes, positionBounds: undefined },
  });
  assert.deepEqual(lines, []);
});

test('settings: trailing slashes, feed topics and limits are tidied, with a warning for what is dropped', () => {
  const { lines, log } = recorder();
  const config = readConfig(
    {
      PORT: '8123',
      STATUS_MQTT_ROOT: 'msh/US/SC/LoCo//',
      STATUS_MQTT_ALLOW_PLAINTEXT: '1',
      STATUS_FEED_TOPICS: ' locomesh/feed/+/rx , msh/US/SC/LoCo/2/e/x, #, bad+filter/#, locomesh/feed/+/nodedb,',
      STATUS_MAX_NODES: '250',
      STATUS_MAX_GATEWAYS: '1.5',
      STATUS_MAX_SNAPSHOT_NODES: '0',
      STATUS_MQTT_MAX_PACKET_BYTES: '-1',
      STATUS_POSITION_BOUNDS: '1,2,3',
    },
    log
  );
  assert.equal(config.port, 8123);
  assert.equal(config.mqttRoot, ROOT);
  assert.equal(config.mqttAllowPlaintext, true);
  // Topics under the root are already subscribed, and "#" would be everything.
  assert.deepEqual(config.feedTopics, ['locomesh/feed/+/rx', 'locomesh/feed/+/nodedb']);
  assert.equal(config.storeOptions.maxNodes, 250);
  assert.equal(config.storeOptions.maxGateways, DEFAULTS.maxGateways);
  assert.equal(config.storeOptions.maxSnapshotNodes, DEFAULTS.maxSnapshotNodes);
  assert.equal(config.mqttMaxPacketBytes, DEFAULT_MAX_PACKET_BYTES);
  assert.equal(config.storeOptions.positionBounds, undefined);
  for (const name of ['STATUS_FEED_TOPICS', 'STATUS_MAX_GATEWAYS', 'STATUS_MAX_SNAPSHOT_NODES', 'STATUS_MQTT_MAX_PACKET_BYTES', 'STATUS_POSITION_BOUNDS']) {
    assert.ok(lines.some((line) => line.startsWith(`warn: ${name}: ignoring`)), name);
  }
  assert.equal(lines.length, 5);
  assert.equal(readConfig({ STATUS_POSITION_BOUNDS: 'off' }, log).storeOptions.positionBounds, null);
});

test('the infrastructure list is read from the service folder and holds only node ids', () => {
  const { lines, log } = recorder();
  const raw = loadInfrastructure(log);
  const sites = cleanInfrastructure(raw, { warn: (m) => log.warn(m) });
  assert.ok(sites.length > 0);
  assert.equal(sites.length, raw.length, 'every entry is usable');
  for (const site of sites) assert.match(site.id, /^![0-9a-f]{8}$/);
  assert.deepEqual(lines, []);
});

test('settings: an unusable PORT falls back to the default with a warning, like the other numbers', () => {
  for (const raw of ['abc', '0', '-1', '30.5', '80 80', '65536', '70000']) {
    const { lines, log } = recorder();
    assert.equal(readConfig({ PORT: raw }, log).port, 3001, raw);
    assert.ok(lines.some((line) => line.startsWith('warn: PORT: ignoring')), raw);
  }
});

test('one bad infrastructure entry is skipped, not the whole list', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chsmesh-status-infra-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'infrastructure.json');
  fs.writeFileSync(file, JSON.stringify({ sites: [{ id: '!0000000a', name: 'A' }, null, 'x', { id: 7 }, { id: 'nope' }, { id: '!0000000B', name: 'B' }] }));
  const { lines, log } = recorder();
  assert.deepEqual(
    cleanInfrastructure(loadInfrastructure(log, file), { warn: (m) => log.warn(m) }).map((site) => site.id),
    ['!0000000a', '!0000000b'],
    'ids are lower-cased once, here'
  );
  assert.equal(lines.filter((line) => line.startsWith('warn: infrastructure.json: ignoring')).length, 4);
  assert.deepEqual(cleanInfrastructure([{ id: ['!0000000c'] }]), [], 'an id that is not a string is not one');

  // A repeated id keeps the first entry, with a warning, as site-locations.json does.
  const repeats = [];
  assert.deepEqual(cleanInfrastructure([{ id: '!0000000a', name: 'First' }, { id: '!0000000A', name: 'Second' }], { warn: (m) => repeats.push(m) }), [{ id: '!0000000a', name: 'First' }]);
  assert.deepEqual(repeats, ['infrastructure.json: !0000000a is listed twice; the first entry is used.']);

  for (const [content, why] of [
    [{ sites: { id: '!0000000a' } }, 'a sites value that is not a list'],
    [{ site: [{ id: '!0000000a' }] }, 'a misspelt key'],
    [[{ id: '!0000000a' }], 'a bare list'],
    [null, 'null'],
  ]) {
    fs.writeFileSync(file, JSON.stringify(content));
    const noList = recorder();
    assert.deepEqual(loadInfrastructure(noList.log, file), [], `${why} lists nothing`);
    assert.deepEqual(noList.lines, ['warn: infrastructure.json has no "sites" list; no infrastructure will be listed.'], why);
  }

  const missing = recorder();
  assert.deepEqual(loadInfrastructure(missing.log, path.join(dir, 'gone.json')), []);
  assert.match(missing.lines.join('\n'), /^warn: gone\.json could not be read \(.*\); no infrastructure will be listed\.$/);
});

test('the site-locations list can be read from another file; missing, malformed or without the list is none, with a warning', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chsmesh-status-locations-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'site-locations.json');
  const entry = { id: '!0000000a', kind: 'router', lat: 32.8, lon: -79.9 };
  fs.writeFileSync(file, JSON.stringify({ locations: [entry] }));
  const ok = recorder();
  assert.deepEqual(loadLocations(ok.log, file), [entry]);
  assert.deepEqual(ok.lines, []);

  fs.writeFileSync(file, '{ not json');
  const malformed = recorder();
  assert.deepEqual(loadLocations(malformed.log, file), []);
  assert.match(malformed.lines.join('\n'), /^warn: site-locations\.json could not be read \(.*\); no approximate site locations will be shown\.$/);

  fs.writeFileSync(file, JSON.stringify({ sites: [entry] }));
  const noList = recorder();
  assert.deepEqual(loadLocations(noList.log, file), []);
  assert.deepEqual(noList.lines, ['warn: site-locations.json has no "locations" list; no approximate site locations will be shown.']);

  const missing = recorder();
  assert.deepEqual(loadLocations(missing.log, path.join(dir, 'gone.json')), []);
  assert.match(missing.lines.join('\n'), /^warn: gone\.json could not be read/);
});

test('infrastructure names, areas and roles are cleaned; a bad one is left out and the site kept', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chsmesh-status-infra-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'infrastructure.json');
  const long = 'N'.repeat(60);
  fs.writeFileSync(
    file,
    JSON.stringify({
      sites: [
        { id: '!0000000a', name: '  Tower\u0007 A\u202e ', area: '\u0000Downtown\n', role: 'ROUTER', secret: 'not published' },
        { id: '!0000000b', name: 42, area: { x: 1 }, role: ['ROUTER'] },
        { id: '!0000000c', name: '\u200e\u200f  ', area: null, role: '' },
        { id: '!0000000d', name: long },
      ],
    }),
  );
  const { lines, log } = recorder();
  assert.deepEqual(cleanInfrastructure(loadInfrastructure(log, file), { warn: (m) => log.warn(m) }), [
    { id: '!0000000a', name: 'Tower A', area: 'Downtown', role: 'ROUTER' },
    { id: '!0000000b' },
    { id: '!0000000c' },
    { id: '!0000000d', name: 'N'.repeat(40) },
  ]);
  assert.deepEqual(lines, [
    'warn: infrastructure.json: !0000000b has an unusable name; it is left out.',
    'warn: infrastructure.json: !0000000b has an unusable area; it is left out.',
    'warn: infrastructure.json: !0000000b has an unusable role; it is left out.',
    'warn: infrastructure.json: !0000000c has an unusable name; it is left out.',
    'warn: infrastructure.json: !0000000c has an unusable role; it is left out.',
  ]);
});

test('routes: health, summary, 404, 405 and HEAD', async (t) => {
  const svc = await started(t);
  const health = await svc.get('/healthz');
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('cache-control'), 'no-store');
  assert.deepEqual(health.json, { ok: true, mqtt: 'disabled', messages: 0, decodeErrors: 0, oversized: 0, feeds: { enabled: false, topics: [], messages: 0, errors: 0 } });

  const summary = await svc.get('/api/status/summary');
  assert.equal(summary.status, 200);
  assert.equal(summary.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(summary.headers.get('cache-control'), 'public, max-age=30');
  assert.equal(Number(summary.headers.get('content-length')), Buffer.byteLength(summary.text));
  assert.deepEqual(summary.json.collector, { mqtt: 'disabled', feeders: false });
  assert.deepEqual(summary.json.infrastructure.map((site) => site.id), INFRA.map((site) => site.id));
  assert.equal(summary.json.generatedAt, '2026-11-28T12:00:00.000Z');
  // A query string does not change the route; a trailing slash does.
  assert.equal((await svc.get('/api/status/summary?x=1')).status, 200);
  assert.equal((await svc.get('/api/status/summary/')).status, 404);

  const head = await svc.get('/api/status/summary', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.text, '');
  assert.equal(head.headers.get('content-length'), summary.headers.get('content-length'));

  for (const target of ['/', '/api/status', '/api/status/nodes', '/healthz/x']) {
    const res = await svc.get(target);
    assert.equal(res.status, 404, target);
    assert.deepEqual(res.json, { error: 'not found' });
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    for (const target of ['/api/status/summary', '/healthz', '/nope']) {
      const res = await svc.get(target, { method });
      assert.equal(res.status, 405, `${method} ${target}`);
      assert.equal(res.headers.get('allow'), 'GET, HEAD');
    }
  }
  assert.ok(svc.lines.some((line) => /log: chsmesh status service listening on :\d+/.test(line)));
});

test('a request target that does not parse gets 400 and the server keeps answering', async (t) => {
  const svc = await started(t);
  const { port } = svc.service.server.address();
  const status = await new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let text = '';
    socket.on('error', reject);
    socket.on('data', (chunk) => (text += chunk));
    socket.on('end', () => resolve(Number(text.split(' ')[1])));
    socket.write('GET //[ HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\r\n');
  });
  assert.equal(status, 400);
  assert.equal((await svc.get('/healthz')).status, 200);
});

test('the summary is built once per 15 seconds and the bytes reused', async (t) => {
  const svc = await started(t);
  const first = await svc.get('/api/status/summary');
  svc.advance(15_000);
  assert.equal((await svc.get('/api/status/summary')).text, first.text, 'still inside the window');
  svc.advance(1);
  const next = await svc.get('/api/status/summary');
  assert.notEqual(next.text, first.text);
  assert.equal(next.json.generatedAt, '2026-11-28T12:00:15.001Z');
});

test('without a broker password the collector never builds an MQTT client', async (t) => {
  const svc = await started(t, { env: { STATUS_FEED_TOPICS: 'locomesh/feed/+/rx' } });
  assert.equal(svc.subscriber(), null);
  assert.equal(svc.service.mqtt, null);
  assert.ok(svc.lines.some((line) => line.startsWith('warn: STATUS_MQTT_PASSWORD is unset')));
  assert.equal((await svc.get('/healthz')).json.mqtt, 'disabled');
});

test('a broker URL the client refuses leaves the collector off, with the password out of the log', async (t) => {
  const svc = await started(t, {
    env: { STATUS_MQTT_PASSWORD: 'hunter2-secret', STATUS_MQTT_URL: 'mqtt://broker.test' },
    createSubscriber: () => {
      throw new Error('only mqtts:// is allowed');
    },
  });
  assert.equal(svc.service.mqtt, null);
  assert.ok(svc.lines.some((line) => /^error: STATUS_MQTT_URL: only mqtts:\/\/ is allowed\. The collector will not connect/.test(line)));
  assert.ok(!svc.lines.join('\n').includes('hunter2-secret'));
  assert.equal((await svc.get('/healthz')).json.mqtt, 'disabled');
});

test('the MQTT client subscribes to the root and the feed topics, and its state shows in both routes', async (t) => {
  const svc = await started(t, { env: { STATUS_MQTT_PASSWORD: 'pw', STATUS_MQTT_USERNAME: 'reader', STATUS_FEED_TOPICS: 'locomesh/feed/+/rx,locomesh/feed/+/nodedb' } });
  const mqtt = svc.subscriber();
  assert.equal(mqtt.started, 1, 'start() connects');
  assert.deepEqual(mqtt.options, {
    url: 'mqtts://mqtt.locomesh.cc:8883',
    username: 'reader',
    password: 'pw',
    topics: [`${ROOT}/#`, 'locomesh/feed/+/rx', 'locomesh/feed/+/nodedb'],
    allowPlaintext: false,
    maxPacketBytes: DEFAULT_MAX_PACKET_BYTES,
    now: svc.now,
  });

  assert.equal((await svc.get('/healthz')).json.mqtt, 'connecting');
  assert.deepEqual((await svc.get('/api/status/summary')).json.collector, { mqtt: 'connecting', feeders: true });

  mqtt.connected = true;
  mqtt.emit('connect');
  assert.equal((await svc.get('/healthz')).json.mqtt, 'connected');
  assert.ok(svc.lines.some((line) => line === `log: Connected to broker.test:8883 as reader; subscribed to ${ROOT}/#, locomesh/feed/+/rx, locomesh/feed/+/nodedb.`));

  mqtt.emit('close', 'socket closed');
  mqtt.emit('error', new Error('not authorized'));
  assert.ok(svc.lines.includes('warn: MQTT connection closed (socket closed); reconnecting.'));
  assert.ok(svc.lines.includes('warn: MQTT: not authorized'));
  assert.ok(!svc.lines.join('\n').includes('pw;'), 'the password is never logged');
});

test('plaintext MQTT is warned about when it was asked for', (t) => {
  const svc = build(t, { env: { STATUS_MQTT_PASSWORD: 'pw', STATUS_MQTT_URL: 'mqtt://broker.test:1883', STATUS_MQTT_ALLOW_PLAINTEXT: '1' } });
  assert.equal(svc.subscriber().options.allowPlaintext, true);
  assert.ok(svc.lines.some((line) => line.startsWith('warn: STATUS_MQTT_ALLOW_PLAINTEXT=1: connecting without TLS')));
});

test('mesh packets reach the store, and what cannot be decoded is counted, not thrown', async (t) => {
  const svc = await started(t, { env: { STATUS_MQTT_PASSWORD: 'pw' } });
  const mqtt = svc.subscriber();
  mqtt.deliver(`${ROOT}/2/e/LongFast/!3d506c26`, Buffer.from(fixtures.nodeinfo, 'hex'));
  mqtt.deliver(`${ROOT}/2/json/LongFast/!3d506c26`, '{"type":"text"}');
  mqtt.deliver(`${ROOT}/2/e/LongFast/!3d506c26`, Buffer.from([0xff, 0xff, 0xff]));
  // No feed topics are configured, so this is not treated as a feeder report.
  mqtt.deliver('locomesh/feed/starleaf/rx', '{"from":1}');

  const health = (await svc.get('/healthz')).json;
  assert.equal(health.messages, 4);
  assert.ok(health.decodeErrors >= 2, 'the JSON upload and the corrupt envelope');
  assert.equal(health.feeds.enabled, false);

  const summary = (await svc.get('/api/status/summary')).json;
  assert.equal(summary.totals.activeNodes, 1);
  assert.equal(summary.gateways.length, 1);
  assert.equal(summary.infrastructure.find((site) => site.id === '!e20c4c89').status, 'up');
});

test('feeder reports are parsed as JSON on their own topics only', async (t) => {
  const svc = await started(t, { env: { STATUS_MQTT_PASSWORD: 'pw', STATUS_FEED_TOPICS: 'locomesh/feed/+/rx' } });
  const mqtt = svc.subscriber();
  const ts = START / 1000;
  mqtt.deliver('locomesh/feed/starleaf/rx', { ts, from: 0xf196051c, rssi: -112, snr: -6.5, via_mqtt: false });
  mqtt.deliver('locomesh/feed/starleaf/rx', 'not json');
  mqtt.deliver('locomesh/feed/starleaf/stats', '{}'); // not a feed topic: tried as a mesh packet

  const health = (await svc.get('/healthz')).json;
  assert.deepEqual(health.feeds, { enabled: true, topics: ['locomesh/feed/+/rx'], messages: 2, errors: 1 });
  assert.equal(health.decodeErrors, 1);

  const site = (await svc.get('/api/status/summary')).json.infrastructure.find((row) => row.id === '!f196051c');
  assert.equal(site.status, 'up');
  assert.equal(site.lastHeardSource, 'feeder');
});

test('oversized packets are logged at most once a minute, with the count since the last line', (t) => {
  const svc = build(t, { env: { STATUS_MQTT_PASSWORD: 'pw', STATUS_MQTT_MAX_PACKET_BYTES: '2048' } });
  const mqtt = svc.subscriber();
  const oversize = () => svc.lines.filter((line) => line.includes('over STATUS_MQTT_MAX_PACKET_BYTES'));
  mqtt.emit('oversize', 5000);
  mqtt.emit('oversize', 6000);
  mqtt.emit('oversize', 7000);
  assert.deepEqual(oversize(), ['warn: MQTT: skipped 1 packet(s) over STATUS_MQTT_MAX_PACKET_BYTES (2048); the latest declared 5000 bytes.']);
  svc.advance(60_000);
  mqtt.emit('oversize', 8000);
  assert.equal(oversize().length, 2);
  assert.equal(oversize()[1], 'warn: MQTT: skipped 3 packet(s) over STATUS_MQTT_MAX_PACKET_BYTES (2048); the latest declared 8000 bytes.');
});

test('state is saved atomically and loaded again by the next start', async (t) => {
  const first = await started(t, { env: { STATUS_MQTT_PASSWORD: 'pw' } });
  assert.deepEqual(fs.readdirSync(first.dataDir), [], 'nothing is written before the first save');
  first.subscriber().deliver(`${ROOT}/2/e/LongFast/!3d506c26`, Buffer.from(fixtures.nodeinfo, 'hex'));
  const before = (await first.get('/api/status/summary')).json;
  assert.equal(before.totals.activeNodes, 1);

  await first.service.saveState();
  assert.deepEqual(fs.readdirSync(first.dataDir), ['status-state.json'], 'the temporary file was renamed into place');
  const saved = JSON.parse(fs.readFileSync(first.stateFile, 'utf8'));
  assert.equal(saved.version, 1);
  assert.equal(saved.nodes.length, 1);

  const second = await started(t, { dir: first.dataDir });
  assert.ok(second.lines.includes(`log: Loaded state from ${first.stateFile}.`));
  const after = (await second.get('/api/status/summary')).json;
  assert.equal(after.totals.activeNodes, 1);
  assert.deepEqual(after.nodes, before.nodes);
  assert.equal(after.collectorSince, before.collectorSince);
});

test('a save that overlaps one still running is skipped, and neither leaves a partial file', async (t) => {
  const svc = build(t);
  fs.writeFileSync(svc.stateFile, '{"version":1,"marker":"old"}');
  const both = [svc.service.saveState(), svc.service.saveState()];
  // Until the first write is renamed into place, the old file is intact.
  assert.equal(JSON.parse(fs.readFileSync(svc.stateFile, 'utf8')).marker, 'old');
  await Promise.all(both);
  assert.deepEqual(fs.readdirSync(svc.dataDir), ['status-state.json']);
  assert.equal(JSON.parse(fs.readFileSync(svc.stateFile, 'utf8')).marker, undefined);
});

test('a state file that is missing, damaged or from another version starts the collector empty', async (t) => {
  const missing = await started(t);
  assert.deepEqual(missing.lines.filter((line) => line.includes('state')), [], 'a first start is not a problem to report');

  for (const [content, warns] of [
    ['{"version":1,"nodes":', true],
    ['', true],
    ['{"version":99,"nodes":[{"id":"!00000001","lastHeard":1}]}', false],
    ['null', false],
    ['[]', false],
  ]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chsmesh-status-http-'));
    fs.writeFileSync(path.join(dir, 'status-state.json'), content);
    const svc = await started(t, { dir });
    assert.equal(svc.lines.some((line) => line.startsWith('warn: Could not load')), warns, JSON.stringify(content));
    assert.ok(!svc.lines.some((line) => line.startsWith('log: Loaded state')), JSON.stringify(content));
    const summary = await svc.get('/api/status/summary');
    assert.equal(summary.status, 200);
    assert.equal(summary.json.totals.activeNodes, 0);
  }
});

test('a data directory that cannot be written is warned about once, then again after a save works', async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'chsmesh-status-http-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const dir = path.join(parent, 'not-yet');
  const svc = await started(t, { dir });
  const warnings = () => svc.lines.filter((line) => line.startsWith('warn: Could not save state'));

  await svc.service.saveState();
  await svc.service.saveState();
  svc.service.saveStateSync();
  assert.equal(warnings().length, 1);
  assert.match(warnings()[0], /history will not survive a restart/);
  assert.equal((await svc.get('/api/status/summary')).status, 200, 'the service keeps serving');

  fs.mkdirSync(dir);
  await svc.service.saveState();
  assert.deepEqual(fs.readdirSync(dir), ['status-state.json']);
  fs.rmSync(dir, { recursive: true });
  await svc.service.saveState();
  assert.equal(warnings().length, 2, 'a new failure after a good save is reported again');
});

test('shutdown saves the state, stops MQTT, closes the server and exits 0', async (t) => {
  const svc = await started(t, { env: { STATUS_MQTT_PASSWORD: 'pw' } });
  svc.subscriber().deliver(`${ROOT}/2/e/LongFast/!3d506c26`, Buffer.from(fixtures.nodeinfo, 'hex'));
  const closed = new Promise((resolve) => svc.service.server.once('close', resolve));

  svc.service.shutdown();
  // The save is synchronous: it is on disk before shutdown() returns.
  assert.deepEqual(fs.readdirSync(svc.dataDir), ['status-state.json']);
  assert.equal(JSON.parse(fs.readFileSync(svc.stateFile, 'utf8')).nodes.length, 1);
  assert.equal(svc.subscriber().stopped, 1);

  await closed;
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(svc.exits, [0]);
  assert.equal(svc.service.server.listening, false);
});

test('shutdown with a real MQTT client connected logs no reconnect', async (t) => {
  // A broker that accepts the login and the subscription.
  const broker = net.createServer((sock) => {
    sock.on('error', () => {});
    sock.on('data', (chunk) => {
      const type = chunk[0] >> 4;
      if (type === 1) sock.write(Buffer.from([0x20, 0x02, 0x00, 0x00]));
      else if (type === 8) sock.write(Buffer.from([0x90, 0x03, chunk[2], chunk[3], 0x00]));
    });
  });
  await new Promise((resolve) => broker.listen(0, '127.0.0.1', resolve));
  t.after(() => broker.close());
  let mqtt = null;
  const svc = await started(t, {
    env: { STATUS_MQTT_PASSWORD: 'pw', STATUS_MQTT_URL: `mqtt://127.0.0.1:${broker.address().port}`, STATUS_MQTT_ALLOW_PLAINTEXT: '1' },
    createSubscriber: (options) => (mqtt = new MqttSubscriber(options)),
  });
  t.after(() => mqtt.stop());
  await new Promise((resolve) => mqtt.once('connect', resolve));
  svc.service.shutdown();
  assert.equal(mqtt.connected, false);
  assert.ok(!svc.lines.some((line) => /reconnecting/.test(line)), svc.lines.join('\n'));
});

test('shutdown exits after three seconds even if the server never finishes closing', async (t) => {
  const svc = await started(t);
  // As when a client holds a connection open: close() never calls back.
  const close = t.mock.method(svc.service.server, 'close', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });

  svc.service.shutdown();
  assert.equal(close.mock.callCount(), 1);
  t.mock.timers.tick(2999);
  assert.deepEqual(svc.exits, []);
  t.mock.timers.tick(1);
  assert.deepEqual(svc.exits, [0]);
  close.mock.restore();
});

test('housekeeping prunes and saves every five minutes, and stops at shutdown', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const svc = await started(t);
  assert.deepEqual(fs.readdirSync(svc.dataDir), []);
  t.mock.timers.tick(5 * 60_000 - 1);
  assert.deepEqual(fs.readdirSync(svc.dataDir).filter((name) => !name.endsWith('.tmp')), []);
  t.mock.timers.tick(1);
  // The periodic save is asynchronous: wait for the file to be renamed into
  // place. By the clock, not by loop turns: the write and rename run on the
  // thread pool, and a busy CI runner can take longer than any number of turns.
  // Only setInterval is mocked, so setTimeout is real here.
  for (let i = 0; i < 1000 && !fs.existsSync(svc.stateFile); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(fs.readdirSync(svc.dataDir), ['status-state.json']);

  svc.service.shutdown();
  fs.rmSync(svc.stateFile);
  t.mock.timers.tick(10 * 60_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(fs.readdirSync(svc.dataDir), [], 'no save after shutdown');
});

test('a site-locations entry outside the configured region is warned about in the log', (t) => {
  const { lines } = build(t, {
    env: { STATUS_POSITION_BOUNDS: '32,-81,33,-79' },
    locations: [{ id: '!fb5105a5', kind: 'router', lat: 34.0, lon: -80.0 }],
  });
  assert.ok(lines.includes('warn: site-locations.json: !fb5105a5 is outside the region; not shown.'), lines.join('\n'));
});

test('the MQTT state reads disabled, connecting or connected', () => {
  assert.equal(mqttState(null), 'disabled');
  assert.equal(mqttState({ connected: false }), 'connecting');
  assert.equal(mqttState({ connected: true }), 'connected');
});

test('the message handler routes feeds and envelopes, counting what it cannot parse', () => {
  const calls = [];
  const store = { ingest: (topic, env) => calls.push(['ingest', topic, env.packet.from]), ingestFeed: (topic, msg) => calls.push(['feed', topic, msg]) };
  const counters = { decodeErrors: 0, feedMessages: 0, feedErrors: 0 };
  const storeErrors = [];
  const handle = createMessageHandler(store, (topic) => topic.startsWith('feed/'), counters, (err, topic) => storeErrors.push([topic, err.message]));
  handle(`${ROOT}/2/e/LongFast/!3d506c26`, Buffer.from(fixtures.text, 'hex'));
  handle('feed/m/rx', Buffer.from('{"from":1}'));
  handle('feed/m/rx', Buffer.from('not json'));
  handle(`${ROOT}/2/json/LongFast/!3d506c26`, Buffer.from('{"json":true}'));
  assert.deepEqual(calls, [['ingest', `${ROOT}/2/e/LongFast/!3d506c26`, 0xaf3709d2], ['feed', 'feed/m/rx', { from: 1 }]]);
  assert.deepEqual(counters, { decodeErrors: 1, feedMessages: 2, feedErrors: 1 });
  assert.deepEqual(storeErrors, []);
});

test('an error from the store is reported as a bug, not counted as bad input', () => {
  const broken = () => {
    throw new Error('store bug');
  };
  const counters = { decodeErrors: 0, feedMessages: 0, feedErrors: 0 };
  const storeErrors = [];
  const handle = createMessageHandler({ ingest: broken, ingestFeed: broken }, (topic) => topic.startsWith('feed/'), counters, (err, topic) => storeErrors.push([topic, err.message]));
  assert.doesNotThrow(() => handle(`${ROOT}/2/e/LongFast/!3d506c26`, Buffer.from(fixtures.text, 'hex')));
  assert.doesNotThrow(() => handle('feed/m/rx', Buffer.from('{"from":1}')));
  assert.deepEqual(counters, { decodeErrors: 0, feedMessages: 1, feedErrors: 0 });
  assert.deepEqual(storeErrors, [[`${ROOT}/2/e/LongFast/!3d506c26`, 'store bug'], ['feed/m/rx', 'store bug']]);
});

test('store errors are logged at most once a minute, with the count since the last', () => {
  let t = START;
  const { lines, log } = recorder();
  const onStoreError = createStoreErrorLogger(() => t, log);
  onStoreError(new Error('first'), 'a');
  onStoreError(new Error('second'), 'b');
  t += 59_999;
  onStoreError(new Error('third'), 'c');
  t += 1;
  onStoreError(new Error('fourth'), 'd');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^error: Could not record 1 message\(s\); the latest, on a: Error: first/);
  assert.match(lines[1], /^error: Could not record 3 message\(s\); the latest, on d: Error: fourth/);
});

test('request errors are logged at most once a minute, with the count since the last', () => {
  let t = START;
  const { lines, log } = recorder();
  const onRequestError = createRequestErrorLogger(() => t, log);
  onRequestError(new Error('first'), '/a');
  t += 59_999;
  onRequestError(new Error('second'), '/b');
  t += 1;
  onRequestError(new Error('third'), '/c');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^error: Could not answer 1 request\(s\); the latest, for \/a: Error: first/);
  assert.match(lines[1], /^error: Could not answer 2 request\(s\); the latest, for \/c: Error: third/);
});

test('the oversize logger writes at most one line a minute, with the count since the last', () => {
  let t = START;
  const { lines, log } = recorder();
  const onOversize = createOversizeLogger(1024, () => t, log);
  onOversize(5000);
  onOversize(6000);
  t += 59_999;
  onOversize(7000);
  t += 1;
  onOversize(8000);
  assert.deepEqual(lines, [
    'warn: MQTT: skipped 1 packet(s) over STATUS_MQTT_MAX_PACKET_BYTES (1024); the latest declared 5000 bytes.',
    'warn: MQTT: skipped 3 packet(s) over STATUS_MQTT_MAX_PACKET_BYTES (1024); the latest declared 8000 bytes.',
  ]);
});

test('the throttled logger writes the first call at once, then counts repeats until the interval has passed', () => {
  for (const start of [0, 1_000, START]) {
    let t = start;
    const lines = [];
    const onEvent = createThrottledLogger({ log: (line) => lines.push(line), now: () => t, intervalMs: 1_000, format: (count, /** @type {string} */ what) => `${count} x ${what}` });
    onEvent('a');
    onEvent('b');
    t += 999;
    onEvent('c');
    t += 1;
    onEvent('d');
    onEvent('e');
    t += 1_000;
    onEvent('f');
    assert.deepEqual(lines, ['1 x a', '3 x d', '2 x f'], `starting at ${start}`);
  }
});

test('the request handler routes by method and path', () => {
  const handler = createRequestHandler({ health: () => ({ ok: true }), summary: () => Buffer.from('{"s":1}') });
  const call = (method, url) => {
    const out = {};
    handler({ method, url }, { writeHead: (status, headers) => Object.assign(out, { status, headers }), end: (body) => (out.body = body.toString()) });
    return out;
  };
  const summary = call('GET', '/api/status/summary?x=1');
  assert.deepEqual([summary.status, summary.body, summary.headers['cache-control'], summary.headers['content-length']], [200, '{"s":1}', 'public, max-age=30', 7]);
  assert.deepEqual([call('HEAD', '/healthz').status, call('GET', '/healthz').body], [200, '{"ok":true}']);
  assert.equal(call('GET', '/nope').status, 404);
  const post = call('POST', '/healthz');
  assert.deepEqual([post.status, post.headers.allow], [405, 'GET, HEAD']);
  assert.equal(call('GET', '//[').status, 400);
});

test('persistence round-trips the store through one file', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chsmesh-status-persist-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  const { lines, log } = recorder();
  const now = () => START;
  const a = createStore({ infrastructure: INFRA, root: ROOT, now });
  a.ingest(`${ROOT}/2/e/LongFast/!3d506c26`, { gatewayId: '', packet: { from: 0xe20c4c89, id: 1, hopStart: 3, hopLimit: 3 } });
  await createPersistence(a, file, log).saveState();
  const b = createStore({ infrastructure: INFRA, root: ROOT, now });
  createPersistence(b, file, log).loadState();
  assert.deepEqual(b.serialize(), a.serialize());
  assert.deepEqual(lines, [`log: Loaded state from ${file}.`]);
  createPersistence(b, path.join(dir, 'missing.json'), log).loadState();
  assert.equal(lines.length, 1, 'a missing file is not worth a warning');
  fs.writeFileSync(file, JSON.stringify({ version: 99 }));
  createPersistence(b, file, log).loadState();
  assert.match(lines[1], /^warn: .*state\.json is not state this version can read; starting fresh/);
});

test('a periodic save still being written when the shutdown save runs is dropped, not renamed over it', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chsmesh-status-persist-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  let version = 0;
  const store = { serialize: () => ({ version: ++version }), load: () => true };
  const { lines, log } = recorder();
  const persistence = createPersistence(store, file, log);

  const periodic = persistence.saveState(); // takes version 1, then writes it out asynchronously
  assert.equal(persistence.saveState(), periodic, 'a second call while one is writing joins it, and starts no write of its own');
  persistence.saveStateSync(); // version 2, written at once
  await periodic;
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { version: 2 }, 'the shutdown save wins');
  assert.deepEqual(fs.readdirSync(dir), ['state.json'], 'the dropped write leaves no temporary file');
  await persistence.saveState();
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { version: 3 }, 'a save started after it writes as usual');
  assert.deepEqual(lines, []);
});

test('start() rejects when the port cannot be bound, and stops the broker connection again', async (t) => {
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => blocker.close(resolve)));
  const svc = build(t, { env: { STATUS_MQTT_PASSWORD: 'pw' } });
  await assert.rejects(svc.service.start(blocker.address().port, '127.0.0.1'), { code: 'EADDRINUSE' });
  assert.equal(svc.subscriber().started, 1);
  assert.equal(svc.subscriber().stopped, 1);
  assert.equal(svc.service.server.listening, false);
});

test('a second start() returns the first one and does not reload state or connect again', async (t) => {
  const svc = build(t, { env: { STATUS_MQTT_PASSWORD: 'pw' } });
  fs.writeFileSync(svc.stateFile, JSON.stringify(createStore({ infrastructure: INFRA, root: ROOT, now: svc.now }).serialize()));
  const first = svc.service.start(0, '127.0.0.1');
  const second = svc.service.start(0, '127.0.0.1');
  assert.equal(second, first);
  assert.equal(await second, svc.service.server);
  assert.equal(svc.subscriber().started, 1);
  assert.equal(svc.lines.filter((line) => line.startsWith('log: Loaded state')).length, 1);
  assert.equal(svc.lines.filter((line) => line.includes('listening on')).length, 1);
});

test('an error from the store while building the summary is answered 500 and logged, and the server keeps answering', async (t) => {
  const svc = await started(t);
  svc.service.store.snapshot = () => {
    throw new Error('snapshot bug');
  };
  const res = await svc.get('/api/status/summary');
  assert.equal(res.status, 500);
  assert.deepEqual(res.json, { error: 'internal error' });
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.ok(svc.lines.some((line) => line.startsWith('error: Could not answer 1 request(s); the latest, for /api/status/summary: Error: snapshot bug')), svc.lines.join('\n'));
  assert.equal((await svc.get('/healthz')).status, 200);
  assert.equal((await svc.get('/api/status/summary')).status, 500, 'and the next request is answered too');
});

test('a throw from either route is answered 500 by the request handler and passed on', () => {
  const errors = [];
  const handler = createRequestHandler({
    health: () => {
      throw new Error('health bug');
    },
    summary: () => Buffer.from('{}'),
    onError: (err, target) => errors.push(`${target}: ${err.message}`),
  });
  const out = {};
  handler({ method: 'GET', url: '/healthz' }, { writeHead: (status) => (out.status = status), end: (body) => (out.body = body.toString()) });
  assert.deepEqual(out, { status: 500, body: '{"error":"internal error"}' });
  assert.deepEqual(errors, ['/healthz: health bug']);
});

test('an error from prune() in housekeeping is logged as a bug, and the state is still saved', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const svc = await started(t);
  svc.service.store.prune = () => {
    throw new Error('prune bug');
  };
  t.mock.timers.tick(5 * 60_000);
  // Only setInterval is mocked, so setTimeout is real here (see the housekeeping test above).
  for (let i = 0; i < 1000 && !fs.existsSync(svc.stateFile); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(fs.existsSync(svc.stateFile), 'saved');
  assert.ok(svc.lines.some((line) => line.startsWith('error: Could not prune old state: Error: prune bug')), svc.lines.join('\n'));
});

test('an error from the store while saving or loading is logged as a bug, not as a problem with the file', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chsmesh-status-persist-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  const { lines, log } = recorder();
  const broken = {
    serialize() {
      throw new Error('serialize bug');
    },
    load() {
      throw new Error('load bug');
    },
  };
  const persistence = createPersistence(broken, file, log);
  await persistence.saveState();
  persistence.saveStateSync();
  assert.deepEqual(fs.readdirSync(dir), [], 'nothing written');
  fs.writeFileSync(file, JSON.stringify({ version: 1 }));
  persistence.loadState();
  assert.equal(lines.length, 3, lines.join('\n'));
  assert.match(lines[0], /^error: Could not serialise the state; nothing was saved to .*state\.json: Error: serialize bug/);
  assert.match(lines[1], /^error: Could not serialise the state; nothing was saved to .*state\.json: Error: serialize bug/, 'the save on shutdown says the same');
  assert.match(lines[2], /^error: Could not restore the state read from .*state\.json; carrying on with what was restored before this error: Error: load bug/);
});
