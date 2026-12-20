// chsmesh.org network status service.
//
// Subscribes read-only to the LoCoMesh MQTT server, keeps a rolling 7-day
// picture of the mesh (who is heard, infrastructure activity, gateway
// uploads, channel load) and serves it to the /status page:
//
//   GET /api/status/summary   public JSON snapshot (see store.mjs snapshot())
//   GET /healthz              liveness and MQTT connection state
//
// nginx proxies `location ^~ /api/status/` here. Runtime: Node 22+, no
// dependencies. See docs/status.md.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MqttSubscriber, topicMatches, isValidTopicFilter, DEFAULT_MAX_PACKET_BYTES } from './mqtt.mjs';
import { decodeServiceEnvelope } from './mesh.mjs';
import { createStore, parseBounds, DEFAULTS } from './store.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SAVE_EVERY_MS = 5 * 60_000;
const SNAPSHOT_TTL_MS = 15_000;

/**
 * The service's settings, read from the environment (or any object like it).
 * Anything unusable is ignored with a warning through `log`.
 */
export function readConfig(source = process.env, log = console) {
  const console = log;
  const env = (name, fallback = '') => (source[name] ?? fallback).trim();

  // A positive whole number from the environment, or the default (with a
  // warning when something unusable was set).
  function envInt(name, fallback) {
    const raw = env(name);
    if (!raw) return fallback;
    if (/^\d+$/.test(raw) && Number(raw) >= 1 && Number.isSafeInteger(Number(raw))) return Number(raw);
    console.warn(`${name}: ignoring "${raw}", not a positive whole number; using ${fallback}.`);
    return fallback;
  }

  const PORT = Number(env('PORT', '3001'));
  const MQTT_URL = env('STATUS_MQTT_URL', 'mqtts://mqtt.locomesh.cc:8883');
  // mqtt:// sends the password unencrypted, so it needs this explicit opt-in.
  const MQTT_ALLOW_PLAINTEXT = env('STATUS_MQTT_ALLOW_PLAINTEXT') === '1';
  const MQTT_MAX_PACKET_BYTES = envInt('STATUS_MQTT_MAX_PACKET_BYTES', DEFAULT_MAX_PACKET_BYTES);
  const MQTT_USERNAME = env('STATUS_MQTT_USERNAME', 'chsmesh-status');
  const MQTT_PASSWORD = env('STATUS_MQTT_PASSWORD');
  const MQTT_ROOT = env('STATUS_MQTT_ROOT', 'msh/US/SC/LoCo').replace(/\/+$/, '');
  // Optional LoCoMesh feeder reports (JSON), e.g.
  // `locomesh/feed/+/rx,locomesh/feed/+/nodedb`. Off unless set; the broker login
  // needs read access to these topics too. A malformed filter is dropped with a
  // warning: sent to the broker it would close the connection, and with it the
  // root subscription.
  const FEED_TOPICS = env('STATUS_FEED_TOPICS')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith(`${MQTT_ROOT}/`) && s !== '#')
    .filter((s) => {
      if (isValidTopicFilter(s)) return true;
      console.warn(`STATUS_FEED_TOPICS: ignoring "${s}", not a valid MQTT topic filter ('+' and '#' must be whole levels, '#' only last).`);
      return false;
    });
  const DATA_DIR = env('STATUS_DATA_DIR', '/data');

  // Hard caps on what unauthenticated mesh traffic can make the collector keep
  // and publish (see store.mjs DEFAULTS), and the region positions must be in.
  function positionBounds() {
    const raw = env('STATUS_POSITION_BOUNDS');
    if (!raw) return undefined;
    const bounds = parseBounds(raw);
    if (bounds === undefined) console.warn(`STATUS_POSITION_BOUNDS: ignoring "${raw}", expected "south,west,north,east" in degrees or "off"; using the default region.`);
    return bounds;
  }
  const STORE_OPTIONS = {
    maxNodes: envInt('STATUS_MAX_NODES', DEFAULTS.maxNodes),
    maxGateways: envInt('STATUS_MAX_GATEWAYS', DEFAULTS.maxGateways),
    maxSnapshotNodes: envInt('STATUS_MAX_SNAPSHOT_NODES', DEFAULTS.maxSnapshotNodes),
    positionBounds: positionBounds(),
  };

  return {
    port: PORT,
    mqttUrl: MQTT_URL,
    mqttAllowPlaintext: MQTT_ALLOW_PLAINTEXT,
    mqttMaxPacketBytes: MQTT_MAX_PACKET_BYTES,
    mqttUsername: MQTT_USERNAME,
    mqttPassword: MQTT_PASSWORD,
    mqttRoot: MQTT_ROOT,
    feedTopics: FEED_TOPICS,
    dataDir: DATA_DIR,
    storeOptions: STORE_OPTIONS,
  };
}

export function loadInfrastructure(console = globalThis.console) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(here, 'infrastructure.json'), 'utf8'));
    return (raw.sites ?? []).filter((s) => /^![0-9a-f]{8}$/i.test(s.id ?? ''));
  } catch (err) {
    console.warn(`infrastructure.json could not be read (${err.message}); no infrastructure will be listed.`);
    return [];
  }
}

/**
 * Owner-opted-in approximate locations from site-locations.json (raw; the
 * store validates and rounds them). Missing or unreadable means none.
 */
export function loadLocations(console = globalThis.console) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(here, 'site-locations.json'), 'utf8'));
    return Array.isArray(raw.locations) ? raw.locations : [];
  } catch (err) {
    console.warn(`site-locations.json could not be read (${err.message}); no approximate site locations will be shown.`);
    return [];
  }
}

/**
 * Build the collector and its HTTP server without starting either: nothing
 * is read from the data directory, no connection is opened and no port is
 * bound until start() is called. `config` is what readConfig() returns.
 *
 * `deps` is for the tests: `log` in place of the console, `now` as the clock,
 * `infrastructure` in place of infrastructure.json, `locations` in place of
 * site-locations.json, `createSubscriber` in
 * place of the MQTT client, and `exit` in place of process.exit.
 */
export function createService(config = readConfig(), deps = {}) {
  const console = deps.log ?? globalThis.console;
  const now = deps.now ?? Date.now;
  const exit = deps.exit ?? ((code) => process.exit(code));
  const createSubscriber = deps.createSubscriber ?? ((options) => new MqttSubscriber(options));

  const PORT = config.port;
  const MQTT_URL = config.mqttUrl;
  const MQTT_ALLOW_PLAINTEXT = config.mqttAllowPlaintext;
  const MQTT_MAX_PACKET_BYTES = config.mqttMaxPacketBytes;
  const MQTT_USERNAME = config.mqttUsername;
  const MQTT_PASSWORD = config.mqttPassword;
  const MQTT_ROOT = config.mqttRoot;
  const FEED_TOPICS = config.feedTopics;
  const STATE_FILE = path.join(config.dataDir, 'status-state.json');

  const store = createStore({ infrastructure: deps.infrastructure ?? loadInfrastructure(console), locations: deps.locations ?? loadLocations(console), root: MQTT_ROOT, now, options: config.storeOptions, warn: (msg) => console.warn(msg) });

  // ---------------------------------------------------------------------------
  // Persistence: a single JSON file, written atomically. A missing or
  // unwritable data directory only costs history across restarts. The periodic
  // save writes without blocking the event loop; only the save on shutdown is
  // synchronous.

  function loadState() {
    try {
      if (store.load(JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')))) console.log(`Loaded state from ${STATE_FILE}.`);
    } catch (err) {
      if (err.code !== 'ENOENT') console.warn(`Could not load ${STATE_FILE}: ${err.message}`);
    }
  }

  let saveWarned = false;
  let saving = false;
  function saveFailed(err) {
    if (!saveWarned) console.warn(`Could not save state to ${STATE_FILE}: ${err.message} (history will not survive a restart)`);
    saveWarned = true;
  }
  async function saveState() {
    if (saving) return; // the previous write is still running; the next round saves again
    saving = true;
    try {
      const tmp = `${STATE_FILE}.tmp`;
      await fs.promises.writeFile(tmp, JSON.stringify(store.serialize()));
      await fs.promises.rename(tmp, STATE_FILE);
      saveWarned = false;
    } catch (err) {
      saveFailed(err);
    } finally {
      saving = false;
    }
  }
  // On shutdown. Its own temporary file, so it cannot collide with a periodic
  // save that is still being written.
  function saveStateSync() {
    try {
      const tmp = `${STATE_FILE}.exit.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(store.serialize()));
      fs.renameSync(tmp, STATE_FILE);
    } catch (err) {
      saveFailed(err);
    }
  }

  // ---------------------------------------------------------------------------
  // MQTT

  let decodeErrors = 0;
  let feedMessages = 0;
  let feedErrors = 0;
  let mqtt = null;
  const isFeed = (topic) => FEED_TOPICS.some((f) => topicMatches(f, topic)) && !topic.startsWith(`${MQTT_ROOT}/`);
  if (!MQTT_PASSWORD) {
    console.warn('STATUS_MQTT_PASSWORD is unset; the collector will not connect and /status will show no data.');
  } else {
    const topics = [`${MQTT_ROOT}/#`, ...FEED_TOPICS];
    try {
      mqtt = createSubscriber({ url: MQTT_URL, username: MQTT_USERNAME, password: MQTT_PASSWORD, topics, allowPlaintext: MQTT_ALLOW_PLAINTEXT, maxPacketBytes: MQTT_MAX_PACKET_BYTES });
    } catch (err) {
      // A URL that is not mqtts:// (or mqtt:// with the opt-in), or not a URL at
      // all: never connect, and so never send the password, rather than guess.
      console.error(`STATUS_MQTT_URL: ${err.message}. The collector will not connect and /status will show no new data.`);
    }
  }
  if (mqtt) {
    if (MQTT_ALLOW_PLAINTEXT && mqtt.endpoint.secure === false) console.warn('STATUS_MQTT_ALLOW_PLAINTEXT=1: connecting without TLS; the broker password is sent unencrypted.');
    const topics = mqtt.topics;
    mqtt.on('connect', () => console.log(`Connected to ${mqtt.endpoint.host}:${mqtt.endpoint.port} as ${MQTT_USERNAME}; subscribed to ${topics.join(', ')}.`));
    mqtt.on('close', (reason) => console.warn(`MQTT connection closed (${reason}); reconnecting.`));
    mqtt.on('error', (err) => console.warn(`MQTT: ${err.message}`));
    // Oversized packets are dropped unread. Logged at most once a minute, with
    // the declared size only; /healthz carries the running count.
    let oversizeLoggedAt = 0;
    let oversizeUnlogged = 0;
    mqtt.on('oversize', (bytes) => {
      oversizeUnlogged++;
      if (now() - oversizeLoggedAt < 60_000) return;
      console.warn(`MQTT: skipped ${oversizeUnlogged} packet(s) over STATUS_MQTT_MAX_PACKET_BYTES (${MQTT_MAX_PACKET_BYTES}); the latest declared ${bytes} bytes.`);
      oversizeLoggedAt = now();
      oversizeUnlogged = 0;
    });
    mqtt.on('message', (topic, payload) => {
      if (isFeed(topic)) {
        feedMessages++;
        try {
          store.ingestFeed(topic, JSON.parse(payload.toString('utf8')));
        } catch {
          feedErrors++;
        }
        return;
      }
      try {
        store.ingest(topic, decodeServiceEnvelope(payload));
      } catch {
        // JSON uploads, feeder reports and corrupt envelopes are skipped.
        decodeErrors++;
      }
    });
  }

  // ---------------------------------------------------------------------------
  // HTTP

  // The summary is serialised once per SNAPSHOT_TTL_MS and the bytes reused, so
  // a burst of requests costs neither a snapshot nor a JSON.stringify each.
  let cached = null;
  let cachedAt = 0;

  function summaryBytes() {
    if (!cached || now() - cachedAt > SNAPSHOT_TTL_MS) {
      const summary = { ...store.snapshot(), collector: { mqtt: mqtt ? (mqtt.connected ? 'connected' : 'connecting') : 'disabled', feeders: FEED_TOPICS.length > 0 } };
      cached = Buffer.from(JSON.stringify(summary));
      cachedAt = now();
    }
    return cached;
  }

  /** `body` is sent as JSON; a Buffer is taken to be JSON already serialised. */
  function send(res, status, body, headers = {}) {
    const payload = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': payload.length,
      ...headers,
    });
    res.end(payload);
  }

  const server = http.createServer((req, res) => {
    // A request target such as `//[` is not a parseable URL; answer 400 rather
    // than letting the throw take the process down.
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      return send(res, 400, { error: 'bad request' }, { 'cache-control': 'no-store' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method not allowed' }, { allow: 'GET, HEAD' });

    if (url.pathname === '/healthz') {
      return send(res, 200, { ok: true, mqtt: mqtt ? (mqtt.connected ? 'connected' : 'connecting') : 'disabled', messages: mqtt?.messages ?? 0, decodeErrors, oversized: mqtt?.oversized ?? 0, feeds: FEED_TOPICS.length ? { topics: FEED_TOPICS, messages: feedMessages, errors: feedErrors } : 'off' }, { 'cache-control': 'no-store' });
    }

    if (url.pathname === '/api/status/summary') {
      return send(res, 200, summaryBytes(), { 'cache-control': 'public, max-age=30' });
    }

    send(res, 404, { error: 'not found' }, { 'cache-control': 'no-store' });
  });

  let housekeeping = null;

  /** Load saved state, connect to the broker and listen on `port`. */
  function start(port = PORT, host) {
    loadState();
    mqtt?.start();
    housekeeping = setInterval(() => {
      store.prune();
      saveState();
    }, SAVE_EVERY_MS);
    housekeeping.unref();
    return new Promise((resolve) => {
      server.listen(port, host, () => {
        console.log(`chsmesh status service listening on :${server.address().port}`);
        resolve(server);
      });
    });
  }

  function shutdown() {
    saveStateSync();
    mqtt?.stop();
    clearInterval(housekeeping);
    const deadline = setTimeout(() => exit(0), 3000);
    deadline.unref();
    server.close(() => {
      clearTimeout(deadline);
      exit(0);
    });
  }

  return { server, store, mqtt, start, shutdown, loadState, saveState, saveStateSync };
}

// Only when run as `node server.mjs`, not when a test imports this file.
function isMain() {
  try {
    return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}
if (isMain()) {
  const service = createService();
  service.start();
  process.on('SIGTERM', service.shutdown);
  process.on('SIGINT', service.shutdown);
}
