// chsmesh.org network status service.
//
// Subscribes read-only to the LoCoMesh MQTT server, keeps a rolling 7-day
// picture of the mesh (who is heard, infrastructure activity, gateway
// uploads, channel load) and serves it to the /status page:
//
//   GET /api/status/summary   public JSON snapshot (see summary.mjs buildSnapshot())
//   GET /healthz              liveness and MQTT connection state
//
// It also owns the service's I/O around the pure store: the settings
// (readConfig), the site lists, the saved-state file (createPersistence:
// atomic writes, restored on start, saved every few minutes and on shutdown),
// MQTT dispatch and HTTP.
//
// nginx proxies `location ^~ /api/status/` here. Runtime: Node 22+, no
// dependencies. See docs/status.md.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MqttSubscriber, topicMatches, isValidTopicFilter, DEFAULT_MAX_PACKET_BYTES } from './mqtt.mjs';
import { decodeServiceEnvelope } from './mesh.mjs';
import { createStore, DEFAULTS } from './store.mjs';
import { parseBounds } from './sanitize.mjs';
import { MINUTE } from './time.mjs';

/** @import { Store } from './store.mjs' */
/** @import { SubscriberOptions } from './mqtt.mjs' */
// Type only: the client's copy of the summary's shape, so a change here that
// the status page would not read is a type error (nothing is loaded at runtime).
/** @import { Summary } from '../../src/client/statusSummary.ts' */

/**
 * Where the service logs. Tests pass a recorder in place of the console.
 * @typedef {Pick<Console, 'log' | 'warn' | 'error'>} Log
 */

/**
 * The service's settings (see readConfig).
 * @typedef {ReturnType<typeof readConfig>} Config
 */

/**
 * Builds the MQTT client; the tests pass a fake.
 * @typedef {(options: SubscriberOptions & { topics: string[] }) => MqttSubscriber} CreateSubscriber
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const SAVE_EVERY_MS = 5 * MINUTE;
const SNAPSHOT_TTL_MS = 15_000;
const LOG_THROTTLE_MS = MINUTE; // a repeated warning or error is logged at most this often
const SHUTDOWN_GRACE_MS = 3000; // exit anyway if open connections keep the server from closing

/** @param {unknown} err */
const errorMessage = (err) => (err instanceof Error ? err.message : String(err));

/**
 * An error with its stack, for the log lines that report a bug.
 * @param {unknown} err
 */
const errorStack = (err) => (err instanceof Error ? err.stack || err.message : String(err));

/**
 * The service's settings, read from the environment (or any object like it).
 * Anything unusable is ignored with a warning through `log`.
 * @param {Record<string, string | undefined>} [source]
 * @param {Pick<Console, 'warn'>} [log]
 */
export function readConfig(source = process.env, log = globalThis.console) {
  /**
   * @param {string} name
   * @param {string} [fallback]
   */
  const env = (name, fallback = '') => (source[name] ?? fallback).trim();

  /**
   * A positive whole number from the environment, at most `max`, or the
   * default (with a warning when something unusable was set).
   * @param {string} name
   * @param {number} fallback
   * @param {number} [max]
   */
  function envInt(name, fallback, max = Number.MAX_SAFE_INTEGER) {
    const raw = env(name);
    if (!raw) return fallback;
    const n = Number(raw);
    if (/^\d+$/.test(raw) && n >= 1 && n <= max) return n;
    log.warn(`${name}: ignoring "${raw}", not a positive whole number${max < Number.MAX_SAFE_INTEGER ? ` up to ${max}` : ''}; using ${fallback}.`);
    return fallback;
  }

  /**
   * The region positions must be in (null: anywhere), or undefined for the default.
   */
  function positionBounds() {
    const raw = env('STATUS_POSITION_BOUNDS');
    if (!raw) return undefined;
    const bounds = parseBounds(raw);
    if (bounds === undefined) log.warn(`STATUS_POSITION_BOUNDS: ignoring "${raw}", expected "south,west,north,east" in degrees or "off"; using the default region.`);
    return bounds;
  }

  /** @param {string} root */
  function feedTopics(root) {
    return env('STATUS_FEED_TOPICS')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith(`${root}/`) && s !== '#')
      .filter((s) => {
        if (isValidTopicFilter(s)) return true;
        log.warn(`STATUS_FEED_TOPICS: ignoring "${s}", not a valid MQTT topic filter ('+' and '#' must be whole levels, '#' only last).`);
        return false;
      });
  }

  const mqttRoot = env('STATUS_MQTT_ROOT', 'msh/US/SC/LoCo').replace(/\/+$/, '');
  return {
    port: envInt('PORT', 3001, 65535),
    mqttUrl: env('STATUS_MQTT_URL', 'mqtts://mqtt.locomesh.cc:8883'),
    // mqtt:// sends the password unencrypted, so it needs this explicit opt-in.
    mqttAllowPlaintext: env('STATUS_MQTT_ALLOW_PLAINTEXT') === '1',
    mqttMaxPacketBytes: envInt('STATUS_MQTT_MAX_PACKET_BYTES', DEFAULT_MAX_PACKET_BYTES),
    mqttUsername: env('STATUS_MQTT_USERNAME', 'chsmesh-status'),
    mqttPassword: env('STATUS_MQTT_PASSWORD'),
    mqttRoot,
    // Optional LoCoMesh feeder reports (JSON), e.g.
    // `locomesh/feed/+/rx,locomesh/feed/+/nodedb`. Off unless set; the broker login
    // needs read access to these topics too. Topics under the root are already
    // subscribed, and '#' would be everything. A malformed filter is dropped with
    // a warning: sent to the broker it would close the connection, and with it
    // the root subscription.
    feedTopics: feedTopics(mqttRoot),
    dataDir: env('STATUS_DATA_DIR', '/data'),
    // Hard caps on what unauthenticated mesh traffic can make the collector keep
    // and publish (see store.mjs DEFAULTS), and the region positions must be in.
    storeOptions: {
      maxNodes: envInt('STATUS_MAX_NODES', DEFAULTS.maxNodes),
      maxGateways: envInt('STATUS_MAX_GATEWAYS', DEFAULTS.maxGateways),
      maxSnapshotNodes: envInt('STATUS_MAX_SNAPSHOT_NODES', DEFAULTS.maxSnapshotNodes),
      positionBounds: positionBounds(),
    },
  };
}

/**
 * The `key` list of a JSON site file. Missing, unreadable or without the list
 * means an empty list, with a warning that says what that leaves out.
 * @param {string} file
 * @param {string} key
 * @param {string} consequence the end of the warning: what that leaves out
 * @param {Pick<Console, 'warn'>} log
 * @returns {unknown[]}
 */
function readSiteList(file, key, consequence, log) {
  /** @type {unknown} */
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    log.warn(`${path.basename(file)} could not be read (${errorMessage(err)}); ${consequence}.`);
    return [];
  }
  const list = raw && typeof raw === 'object' && !Array.isArray(raw) ? /** @type {Record<string, unknown>} */ (raw)[key] : undefined;
  if (Array.isArray(list)) return list;
  log.warn(`${path.basename(file)} has no "${key}" list; ${consequence}.`);
  return [];
}

/**
 * The listed infrastructure sites from infrastructure.json (or `file`), raw:
 * the store checks them (locations.mjs cleanInfrastructure). Missing,
 * unreadable or without a `sites` list means none, with a warning.
 * @param {Pick<Console, 'warn'>} [log]
 * @param {string} [file]
 * @returns {unknown[]}
 */
export function loadInfrastructure(log = globalThis.console, file = path.join(here, 'infrastructure.json')) {
  return readSiteList(file, 'sites', 'no infrastructure will be listed', log);
}

/**
 * Owner-opted-in approximate locations from site-locations.json (or `file`),
 * raw: the store checks and rounds them (locations.mjs cleanLocations).
 * Missing, unreadable or without a `locations` list means none, with a
 * warning.
 * @param {Pick<Console, 'warn'>} [log]
 * @param {string} [file]
 * @returns {unknown[]}
 */
export function loadLocations(log = globalThis.console, file = path.join(here, 'site-locations.json')) {
  return readSiteList(file, 'locations', 'no approximate site locations will be shown', log);
}

/**
 * The collector's MQTT state, as /healthz and the summary report it.
 * @param {{ connected: boolean } | null} mqtt
 */
export const mqttState = (mqtt) => (mqtt ? (mqtt.connected ? 'connected' : 'connecting') : 'disabled');

/**
 * `body` is sent as JSON; a Buffer is taken to be JSON already serialised.
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 * @param {Record<string, string>} [headers]
 */
function send(res, status, body, headers = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': payload.length,
    ...headers,
  });
  res.end(payload);
}

/**
 * Persistence: a single JSON file, written atomically. A missing or
 * unwritable data directory only costs history across restarts. The periodic
 * save (saveState) writes without blocking the event loop, one write at a
 * time: a call while a write is running starts no second one and returns
 * that write's promise. The save on shutdown (saveStateSync) is synchronous,
 * and a periodic save still writing its temporary file when it runs skips
 * its rename, so it does not replace the newer shutdown state with older
 * state. (A rename already handed to the file system by then can still land
 * after it; that window is the rename call itself.) A file that cannot be read or written is a warning about the
 * file; an error from the store while serialising or restoring is a bug, and
 * is logged as an error with its stack.
 * @param {Pick<Store, 'load' | 'serialize'>} store
 * @param {string} stateFile
 * @param {Pick<Console, 'log' | 'warn' | 'error'>} [log]
 */
export function createPersistence(store, stateFile, log = globalThis.console) {
  function loadState() {
    let state;
    try {
      state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    } catch (err) {
      const missing = err instanceof Error && 'code' in err && err.code === 'ENOENT';
      if (!missing) log.warn(`Could not load ${stateFile}: ${errorMessage(err)}`);
      return;
    }
    let loaded;
    try {
      loaded = store.load(state);
    } catch (err) {
      log.error(`Could not restore the state read from ${stateFile}; carrying on with what was restored before this error: ${errorStack(err)}`);
      return;
    }
    if (loaded) log.log(`Loaded state from ${stateFile}.`);
    // The next save overwrites the file, so say that its history is lost.
    else log.warn(`${stateFile} is not state this version can read; starting fresh, and the next save replaces it.`);
  }

  /**
   * The store's state as JSON, or null (with the error logged) when the
   * store cannot produce it.
   * @returns {string | null}
   */
  function stateJson() {
    try {
      return JSON.stringify(store.serialize());
    } catch (err) {
      log.error(`Could not serialise the state; nothing was saved to ${stateFile}: ${errorStack(err)}`);
      return null;
    }
  }

  let saveWarned = false;
  /** @type {Promise<void> | null} the periodic write in flight */
  let pending = null;
  let syncSaves = 0; // saveStateSync() calls so far: a write started before the latest one is stale
  /** @param {unknown} err */
  function saveFailed(err) {
    if (!saveWarned) log.warn(`Could not save state to ${stateFile}: ${errorMessage(err)} (history will not survive a restart)`);
    saveWarned = true;
  }
  async function write() {
    const startedAfter = syncSaves;
    const json = stateJson();
    if (json === null) return;
    const tmp = `${stateFile}.tmp`;
    try {
      await fs.promises.writeFile(tmp, json);
      if (syncSaves !== startedAfter) {
        await fs.promises.rm(tmp, { force: true });
        return;
      }
      await fs.promises.rename(tmp, stateFile);
      saveWarned = false;
    } catch (err) {
      saveFailed(err);
    }
  }
  /** @returns {Promise<void>} */
  function saveState() {
    pending ??= write().finally(() => {
      pending = null;
    });
    return pending;
  }
  // On shutdown. Its own temporary file, so it cannot collide with a periodic
  // save that is still being written, and counted, so that one skips its rename.
  function saveStateSync() {
    syncSaves++;
    const json = stateJson();
    if (json === null) return;
    try {
      const tmp = `${stateFile}.exit.tmp`;
      fs.writeFileSync(tmp, json);
      fs.renameSync(tmp, stateFile);
    } catch (err) {
      saveFailed(err);
    }
  }

  return { loadState, saveState, saveStateSync };
}

/**
 * The MQTT client for `config`, or null when the collector stays off: no
 * password, or a broker URL the client refuses. Either is logged and the
 * service carries on serving what it has.
 * @param {Config} config
 * @param {CreateSubscriber} createSubscriber
 * @param {Log} log
 * @param {() => number} now
 * @returns {MqttSubscriber | null}
 */
function buildSubscriber(config, createSubscriber, log, now) {
  if (!config.mqttPassword) {
    log.warn('STATUS_MQTT_PASSWORD is unset; the collector will not connect and /status will show no data.');
    return null;
  }
  const topics = [`${config.mqttRoot}/#`, ...config.feedTopics];
  try {
    return createSubscriber({ url: config.mqttUrl, username: config.mqttUsername, password: config.mqttPassword, topics, allowPlaintext: config.mqttAllowPlaintext, maxPacketBytes: config.mqttMaxPacketBytes, now });
  } catch (err) {
    // A URL that is not mqtts:// (or mqtt:// with the opt-in), or not a URL at
    // all: never connect, and so never send the password, rather than guess.
    // Logged, not thrown: the HTTP side still serves saved state and /healthz.
    log.error(`STATUS_MQTT_URL: ${errorMessage(err)}. The collector will not connect and /status will show no new data.`);
    return null;
  }
}

/**
 * Handler for MQTT messages: feeder reports (JSON) go to store.ingestFeed,
 * everything else is decoded as a ServiceEnvelope for store.ingest. What
 * cannot be parsed is counted in `counters` (feedMessages, feedErrors,
 * decodeErrors). An error from the store itself is a bug, not bad input: it
 * goes to `onStoreError` instead of the counters. Nothing is thrown.
 * @param {Pick<Store, 'ingest' | 'ingestFeed'>} store
 * @param {(topic: string) => boolean} isFeed
 * @param {{ feedMessages: number, feedErrors: number, decodeErrors: number }} counters
 * @param {(err: unknown, topic: string) => void} onStoreError
 * @returns {(topic: string, payload: Buffer) => void}
 */
export function createMessageHandler(store, isFeed, counters, onStoreError) {
  /**
   * @param {string} topic
   * @param {() => void} record
   */
  function recordSafely(topic, record) {
    try {
      record();
    } catch (err) {
      onStoreError(err, topic);
    }
  }
  return (topic, payload) => {
    if (isFeed(topic)) {
      counters.feedMessages++;
      let report;
      try {
        report = JSON.parse(payload.toString('utf8'));
      } catch {
        counters.feedErrors++;
        return;
      }
      recordSafely(topic, () => store.ingestFeed(topic, report));
      return;
    }
    let envelope;
    try {
      envelope = decodeServiceEnvelope(payload);
    } catch {
      // JSON uploads, feeder reports and corrupt envelopes are skipped.
      counters.decodeErrors++;
      return;
    }
    recordSafely(topic, () => store.ingest(topic, envelope));
  };
}

/**
 * Wrap a log line so it is written at most once every `intervalMs`. The first
 * call logs at once; calls inside the interval are only counted, and the next
 * line written reports that count (including itself) with the latest call's
 * arguments.
 * @template {unknown[]} A
 * @param {{ log: (line: string) => void, now: () => number, intervalMs: number, format: (count: number, ...args: A) => string }} options
 * @returns {(...args: A) => void}
 */
export function createThrottledLogger({ log, now, intervalMs, format }) {
  // -Infinity, not 0: "never logged" must not depend on the clock's origin,
  // so the first call is written even when now() is small (a test clock or a
  // monotonic one).
  let loggedAt = -Infinity;
  let unlogged = 0;
  return (...args) => {
    unlogged++;
    if (now() - loggedAt < intervalMs) return;
    log(format(unlogged, ...args));
    loggedAt = now();
    unlogged = 0;
  };
}

/**
 * Handler for an error the store threw while recording a message: logged at
 * most once a minute, with how many there were since the last line.
 * @param {() => number} now
 * @param {Pick<Console, 'error'>} log
 * @returns {(err: unknown, topic: string) => void}
 */
export function createStoreErrorLogger(now, log) {
  return createThrottledLogger({
    log: (line) => log.error(line),
    now,
    intervalMs: LOG_THROTTLE_MS,
    format: (count, /** @type {unknown} */ err, /** @type {string} */ topic) => `Could not record ${count} message(s); the latest, on ${topic}: ${errorStack(err)}`,
  });
}

/**
 * Handler for the subscriber's 'oversize' event. Oversized packets are dropped
 * unread; this logs them at most once a minute, with the declared size only
 * (/healthz carries the running count).
 * @param {number} maxPacketBytes
 * @param {() => number} now
 * @param {Pick<Console, 'warn'>} log
 * @returns {(bytes: number) => void}
 */
export function createOversizeLogger(maxPacketBytes, now, log) {
  return createThrottledLogger({
    log: (line) => log.warn(line),
    now,
    intervalMs: LOG_THROTTLE_MS,
    format: (count, /** @type {number} */ bytes) => `MQTT: skipped ${count} packet(s) over STATUS_MQTT_MAX_PACKET_BYTES (${maxPacketBytes}); the latest declared ${bytes} bytes.`,
  });
}

/**
 * Log the subscriber's connection events and pass its messages to `onMessage`.
 * @param {MqttSubscriber} mqtt
 * @param {{ config: Config, now: () => number, log: Log, onMessage: (topic: string, payload: Buffer) => void }} context
 */
function watchSubscriber(mqtt, { config, now, log, onMessage }) {
  if (config.mqttAllowPlaintext && mqtt.endpoint.secure === false) log.warn('STATUS_MQTT_ALLOW_PLAINTEXT=1: connecting without TLS; the broker password is sent unencrypted.');
  const topics = mqtt.topics;
  mqtt.on('connect', () => log.log(`Connected to ${mqtt.endpoint.host}:${mqtt.endpoint.port} as ${config.mqttUsername}; subscribed to ${topics.join(', ')}.`));
  mqtt.on('close', (reason) => log.warn(`MQTT connection closed (${reason}); reconnecting.`));
  mqtt.on('error', (err) => log.warn(`MQTT: ${err.message}`));
  mqtt.on('oversize', createOversizeLogger(config.mqttMaxPacketBytes, now, log));
  mqtt.on('message', onMessage);
}

/**
 * Handler for an error thrown while answering a request (a bug, such as the
 * store failing to build its snapshot): logged at most once a minute, with
 * how many there were since the last line.
 * @param {() => number} now
 * @param {Pick<Console, 'error'>} log
 * @returns {(err: unknown, target: string) => void}
 */
export function createRequestErrorLogger(now, log) {
  return createThrottledLogger({
    log: (line) => log.error(line),
    now,
    intervalMs: LOG_THROTTLE_MS,
    format: (count, /** @type {unknown} */ err, /** @type {string} */ target) => `Could not answer ${count} request(s); the latest, for ${target}: ${errorStack(err)}`,
  });
}

/**
 * The HTTP routes: /healthz answers `health()`, /api/status/summary the bytes
 * from `summary()`; anything else is 400, 404 or 405. A throw from either
 * route is answered 500 and passed to `onError`, so it cannot take the
 * process down.
 * @param {{ health: () => object, summary: () => Buffer, onError?: (err: unknown, target: string) => void }} routes
 * @returns {(req: http.IncomingMessage, res: http.ServerResponse) => void}
 */
export function createRequestHandler({ health, summary, onError = (err) => globalThis.console.error(err) }) {
  /**
   * @param {http.ServerResponse} res
   * @param {string} target
   * @param {() => unknown} body
   * @param {Record<string, string>} headers
   */
  function answer(res, target, body, headers) {
    let payload;
    try {
      payload = body();
    } catch (err) {
      onError(err, target);
      return send(res, 500, { error: 'internal error' }, { 'cache-control': 'no-store' });
    }
    send(res, 200, payload, headers);
  }

  return (req, res) => {
    // A request target such as `//[` is not a parseable URL; answer 400 rather
    // than letting the throw take the process down.
    let url;
    try {
      url = new URL(req.url ?? '', 'http://localhost');
    } catch {
      return send(res, 400, { error: 'bad request' }, { 'cache-control': 'no-store' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method not allowed' }, { allow: 'GET, HEAD' });

    if (url.pathname === '/healthz') {
      return answer(res, url.pathname, health, { 'cache-control': 'no-store' });
    }

    if (url.pathname === '/api/status/summary') {
      return answer(res, url.pathname, summary, { 'cache-control': 'public, max-age=30' });
    }

    send(res, 404, { error: 'not found' }, { 'cache-control': 'no-store' });
  };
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
 * @param {Config} [config]
 * @param {{ log?: Log, now?: () => number, exit?: (code: number) => void, createSubscriber?: CreateSubscriber,
 *   infrastructure?: unknown[], locations?: unknown[] }} [deps]
 */
export function createService(config = readConfig(), deps = {}) {
  const log = deps.log ?? globalThis.console;
  const now = deps.now ?? Date.now;
  const exit = deps.exit ?? ((code) => process.exit(code));
  /** @type {CreateSubscriber} */
  const createSubscriber = deps.createSubscriber ?? ((options) => new MqttSubscriber(options));
  const { mqttRoot, feedTopics } = config;

  const store = createStore({ infrastructure: deps.infrastructure ?? loadInfrastructure(log), locations: deps.locations ?? loadLocations(log), root: mqttRoot, now, options: config.storeOptions, warn: (msg) => log.warn(msg) });
  const { loadState, saveState, saveStateSync } = createPersistence(store, path.join(config.dataDir, 'status-state.json'), log);

  const counters = { decodeErrors: 0, feedMessages: 0, feedErrors: 0 };
  /** @param {string} topic */
  const isFeed = (topic) => feedTopics.some((f) => topicMatches(f, topic)) && !topic.startsWith(`${mqttRoot}/`);
  const mqtt = buildSubscriber(config, createSubscriber, log, now);
  if (mqtt) watchSubscriber(mqtt, { config, now, log, onMessage: createMessageHandler(store, isFeed, counters, createStoreErrorLogger(now, log)) });

  // The summary is serialised once per SNAPSHOT_TTL_MS and the bytes reused, so
  // a burst of requests costs neither a snapshot nor a JSON.stringify each.
  /** @type {Buffer | null} */
  let cached = null;
  let cachedAt = 0;
  function summaryBytes() {
    if (!cached || now() - cachedAt > SNAPSHOT_TTL_MS) {
      const collector = { mqtt: mqttState(mqtt), feeders: feedTopics.length > 0 };
      /** @type {Summary} */
      const summary = { ...store.snapshot(), collector };
      cached = Buffer.from(JSON.stringify(summary));
      cachedAt = now();
    }
    return cached;
  }
  const health = () => ({
    ok: true,
    mqtt: mqttState(mqtt),
    messages: mqtt?.messages ?? 0,
    decodeErrors: counters.decodeErrors,
    oversized: mqtt?.oversized ?? 0,
    feeds: { enabled: feedTopics.length > 0, topics: feedTopics, messages: counters.feedMessages, errors: counters.feedErrors },
  });

  const server = http.createServer(createRequestHandler({ health, summary: summaryBytes, onError: createRequestErrorLogger(now, log) }));

  /** @type {NodeJS.Timeout | undefined} */
  let housekeeping;

  /**
   * Every SAVE_EVERY_MS: prune, then save. An error from prune() is a bug; it
   * is logged and the state is still saved.
   */
  function housekeep() {
    try {
      store.prune();
    } catch (err) {
      log.error(`Could not prune old state: ${errorStack(err)}`);
    }
    saveState();
  }

  /** @type {Promise<http.Server> | null} the first start() call's promise */
  let starting = null;

  /**
   * Load saved state, connect to the broker and listen on `port`. Rejects,
   * with the broker connection and housekeeping stopped again, when the port
   * cannot be bound (in use, or not allowed). Runs once: a later call returns
   * the first call's promise and does nothing else, so it neither reloads
   * the saved state over live state nor starts a second housekeeping timer.
   * @param {number} [port]
   * @param {string} [host]
   * @returns {Promise<http.Server>}
   */
  function start(port = config.port, host) {
    starting ??= listen(port, host);
    return starting;
  }

  /**
   * @param {number} port
   * @param {string | undefined} host
   * @returns {Promise<http.Server>}
   */
  function listen(port, host) {
    loadState();
    mqtt?.start();
    housekeeping = setInterval(housekeep, SAVE_EVERY_MS);
    housekeeping.unref();
    return new Promise((resolve, reject) => {
      /** @param {Error} err */
      function failed(err) {
        mqtt?.stop();
        clearInterval(housekeeping);
        reject(err);
      }
      server.once('error', failed);
      server.listen(port, host, () => {
        server.off('error', failed);
        const address = server.address();
        log.log(`chsmesh status service listening on :${address && typeof address === 'object' ? address.port : address}`);
        resolve(server);
      });
    });
  }

  function shutdown() {
    saveStateSync();
    mqtt?.stop();
    clearInterval(housekeeping);
    const deadline = setTimeout(() => exit(0), SHUTDOWN_GRACE_MS);
    deadline.unref();
    server.close(() => {
      clearTimeout(deadline);
      exit(0);
    });
  }

  return { server, store, mqtt, start, shutdown, saveState, saveStateSync };
}

// Only when run as `node server.mjs`, not when a test imports this file.
function isMain() {
  try {
    const script = process.argv[1];
    return !!script && fs.realpathSync(script) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}
if (isMain()) {
  const service = createService();
  service.start().catch((err) => {
    console.error(`Could not start the status service: ${errorMessage(err)}`);
    process.exit(1);
  });
  process.on('SIGTERM', service.shutdown);
  process.on('SIGINT', service.shutdown);
}
