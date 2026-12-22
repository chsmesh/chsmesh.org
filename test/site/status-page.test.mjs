// The status page (src/client/statusPage.ts) against a fake DOM, a
// stand-in for Leaflet and a fake status service: what each section shows,
// what happens when one cannot be shown, and the notice shown when the
// service cannot be reached. Also the summary contract (src/client/statusSummary.ts).
// test/build/client-markup.test.mjs checks the built page has every block
// this fake page stands in for.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { FakeDocument, FakeEventTarget, h } from './support/fake-dom.mjs';
import { startPolling } from '../../src/client/statusPolling.ts';
import { createService, readConfig } from '../../services/status/server.mjs';

const { setUpStatusPage, formatTimeAgo, RENDERER_NAMES } = await import('../../src/client/statusPage.ts');
const { isPaused, parseSummary } = await import('../../src/client/statusSummary.ts');
const { STATUS_STAT_KEYS } = await import('../../src/utils/statusStats.ts');

const NOW = Date.now();
const MIN = 60_000;
const HOUR = 60 * MIN;
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
const hourLabel = (time) => new Date(time).toLocaleTimeString([], { hour: 'numeric' });

function summary(overrides = {}) {
  return {
    generatedAt: iso(0),
    lastMessageAt: iso(MIN),
    collector: { mqtt: 'connected' },
    totals: {
      activeNodes: 12,
      infrastructureUp: 3,
      infrastructureTotal: 5,
      infrastructureUnseen: 1,
      gatewaysOnline: 2,
      packets24h: 1234,
      channelUtilizationMedian: 7.5,
    },
    hops: [3, 1, 0, 0],
    hourly: [
      { hour: iso(2 * HOUR), packets: 10 },
      { hour: iso(HOUR), packets: 0 },
      { hour: iso(0), packets: 5 },
    ],
    blockHours: 3,
    infrastructure: [
      { id: '!a', name: 'Tower', area: 'Downtown', role: 'ROUTER', status: 'up', lastHeard: iso(10 * MIN), lastHeardSource: 'feeder', activity: [1, 0, 1], activityPct: 67, channelUtilization: 12, pos: null },
      { id: '!d', name: 'Hill', area: null, role: null, status: 'rebooting', lastHeard: null, lastHeardSource: null, activity: [0], activityPct: 0, channelUtilization: null, pos: null },
    ],
    sites: [{ id: '!a', name: 'Tower', kind: 'both', icon: 'router', badge: true, status: 'up', lastHeard: iso(10 * MIN), pos: { lat: 32.8, lon: -79.9 }, radiusM: 1000 }],
    gateways: [{ id: '!g', name: 'Gate', online: true, lastUpload: iso(5 * MIN), uploads24h: 4321 }],
    nodes: [
      { id: '!a', name: 'Tower', shortName: 'T', role: 'ROUTER', hw: 'RAK4631', lastHeard: iso(10 * MIN), hops: 0, gateways: 3, pos: { lat: 32.8, lon: -79.9 }, infrastructure: true },
      { id: '!b', name: null, shortName: null, role: 'CLIENT_MUTE', hw: null, lastHeard: iso(3 * HOUR), hops: null, gateways: 1, pos: { lat: 32.7, lon: -80 }, infrastructure: false },
      { id: '!c', name: 'Hidden', shortName: null, role: null, hw: null, lastHeard: iso(MIN), hops: 2, gateways: 1, pos: null, infrastructure: false },
    ],
    ...overrides,
  };
}

/** Records what the page asks of Leaflet. */
function fakeLeaflet() {
  const record = { fits: [], invalidated: 0, legend: null };
  const layerLike = (kind, args) => ({
    kind,
    args,
    popup: null,
    bindPopup(popup) {
      this.popup = popup;
      return this;
    },
    addTo(target) {
      target.added.push(this);
      return this;
    },
  });
  const map = {
    added: [],
    setView() {
      return this;
    },
    invalidateSize: () => record.invalidated++,
    fitBounds: (bounds, options) => record.fits.push({ bounds, options }),
  };
  const layer = {
    added: [],
    clearLayers() {
      this.added = [];
    },
    addTo() {
      return this;
    },
  };
  class Control {
    constructor(options) {
      this.options = options;
    }
    addTo(target) {
      this.element = this.onAdd(target);
      record.legend = this;
      return this;
    }
    remove() {
      record.legend = null;
    }
  }
  const L = {
    map: () => map,
    layerGroup: () => layer,
    tileLayer: (...args) => layerLike('tile', args),
    divIcon: (options) => ({ options }),
    circle: (...args) => layerLike('circle', args),
    marker: (...args) => layerLike('marker', args),
    circleMarker: (...args) => layerLike('circleMarker', args),
    featureGroup: (layers) => ({ getBounds: () => ({ layers }) }),
    Control,
  };
  return { L, map, layer, record };
}

/** The status page's markup, as status.astro renders it, with the fakes wired up. */
function statusPage(t, { replies = [], elsewhere = true, leave = [] } = {}) {
  const document = new FakeDocument();
  const d = (attributes, ...children) => h(document, 'div', attributes, ...children);
  const part = (tag, name, attributes = {}, ...children) => h(document, tag, { 'data-status': name, ...attributes }, ...children);

  const stats = STATUS_STAT_KEYS.map((key) => d({ 'data-stat': key }, '–'));
  const parts = {
    updated: part('p', 'updated', { tabindex: '-1' }, 'Loading live status…'),
    stats: part('div', 'stats', {}, ...stats),
    unavailable: part('div', 'unavailable', {}, 'Unavailable'),
    offline: part('div', 'offline', { hidden: true }, 'Offline'),
    retry: part('button', 'retry', {}, 'Try again'),
    paused: part('div', 'paused', { class: 'card hidden' }),
    elsewhere: elsewhere ? part('div', 'elsewhere', { hidden: true }) : null,
    infrastructure: part('tbody', 'infrastructure'),
    hourly: part('div', 'hourly'),
    'hourly-axis': part('div', 'hourly-axis'),
    hops: part('ul', 'hops'),
    gateways: part('ul', 'gateways'),
    nodes: part('tbody', 'nodes'),
  };
  parts.notice = part('div', 'notice', { hidden: true }, parts.unavailable, parts.offline, parts.retry);
  parts.band = part('section', 'band', { class: 'bg-white border-b' }, d({}, parts.stats, parts.notice));
  parts.band.offsetHeight = 120;
  const mapEl = d({ id: 'status-map' });
  const live = (name, ...children) => d({ 'data-live': name }, ...children);
  const blocks = {
    infrastructure: live('infrastructure', parts.infrastructure),
    hourly: live('hourly', parts.hourly, parts['hourly-axis']),
    hops: live('hops', parts.hops),
    map: live('map', mapEl),
    gateways: live('gateways', parts.gateways),
    nodes: live('nodes', parts.nodes),
  };
  const groups = [d({ 'data-live-group': true }, blocks.hourly, blocks.hops), d({ 'data-live-group': true }, blocks.map, blocks.gateways)];
  parts.main = part('section', 'main', {}, d({}, parts.paused, ...(parts.elsewhere ? [parts.elsewhere] : []), blocks.infrastructure, ...groups, blocks.nodes));
  parts.main.boundingTop = 300;
  document.body.append(parts.updated, parts.band, parts.main);
  for (const name of leave) document.querySelector(`[data-status="${name}"]`).remove();

  const win = Object.assign(new FakeEventTarget(), { document, navigator: { onLine: true }, innerHeight: 1000, scrollY: 0 });
  const errors = [];
  t.mock.method(console, 'error', (...args) => errors.push(args));
  const asked = [];
  const leaflet = fakeLeaflet();
  const page = setUpStatusPage({
    L: leaflet.L,
    win,
    fetchSummary: async (url) => {
      asked.push(url);
      const reply = replies.shift();
      const value = typeof reply === 'function' ? await reply() : reply;
      if (value instanceof Error) throw value;
      return value;
    },
    startPolling: (options) => startPolling({ ...options, setInterval: () => {} }),
  });
  return { document, win, parts, stats, blocks, groups, leaflet, errors, asked, refresh: page.refresh };
}

const text = (element) => element.textContent;
const rows = (element) => element.children.map((row) => row.children.map(text));

test('fills every section from the summary', async (t) => {
  const page = statusPage(t, { replies: [summary()] });
  await page.refresh();
  const { parts } = page;

  assert.deepEqual(page.asked, ['/api/status/summary']);
  assert.deepEqual(page.stats.map(text), ['12', '3 / 4', '2', (1234).toLocaleString(), '7.5%'], 'sites not yet seen are not counted');

  assert.deepEqual(rows(parts.infrastructure).map((row) => row.slice(0, 5)), [
    ['Tower', 'Downtown', 'Up', '10 min ago · heard by a feeder', '12%'],
    ['Hill', '–', 'rebooting', 'never', '–'],
  ]);
  const [upBadge, unknownBadge] = parts.infrastructure.querySelectorAll('span.rounded-full');
  assert.match(upBadge.className, /bg-green-100 text-green-800/);
  assert.match(unknownBadge.className, /bg-neutral-100 text-neutral-600/, 'an unknown status gets the neutral badge and its own name');
  const strip = parts.infrastructure.querySelector('div');
  assert.equal(strip.title, 'Heard in 67% of 3-hour blocks');
  assert.deepEqual(strip.children.map((cell) => cell.classList.contains('bg-primary-500')), [true, false, true]);

  const bars = parts.hourly.children;
  assert.deepEqual(bars.map((bar) => bar.style.height), ['100%', '2%', '50%']);
  assert.equal(bars[0].title, `${hourLabel(iso(2 * HOUR))}: 10 packets`);
  assert.deepEqual(parts['hourly-axis'].children.map(text), [hourLabel(iso(2 * HOUR)), hourLabel(iso(HOUR)), 'now']);

  assert.deepEqual(rows(parts.hops).map(([label, , share]) => [label, share]), [
    ['Direct', '75%'],
    ['1 hop', '25%'],
    ['2 hops', '0%'],
    ['3 hops', '0%'],
  ]);

  const [gateway] = parts.gateways.children;
  assert.equal(text(gateway), `Gate${(4321).toLocaleString()} uploads`);
  assert.equal(gateway.title, 'Last upload 5 min ago');

  assert.deepEqual(rows(parts.nodes), [
    ['Tower!a', 'router', 'RAK4631', '0', '3', '10 min ago'],
    ['!b', 'client mute', '–', '–', '1', '3 h ago'],
    ['Hidden!c', '–', '–', '2', '1', 'just now'],
  ]);

  assert.match(text(parts.updated), /^Updated .+ · last upload just now$/);
  assert.equal(parts.paused.classList.contains('hidden'), true);
  assert.deepEqual(page.errors, []);
});

test('says when no gateway has uploaded, and when nothing has arrived yet', async (t) => {
  const page = statusPage(t, { replies: [summary({ gateways: [], lastMessageAt: null })] });
  await page.refresh();
  assert.equal(text(page.parts.gateways), 'No gateways have uploaded in the last 24 hours.');
  assert.match(text(page.parts.updated), / · waiting for the first upload$/);
});

test('draws opted-in sites, then the other nodes with a position, and fits the map once', async (t) => {
  const page = statusPage(t, { replies: [summary(), summary(), summary({ sites: [] })] });
  const { layer, record } = page.leaflet;
  await page.refresh();

  assert.deepEqual(layer.added.map((item) => item.kind), ['circle', 'marker', 'circleMarker'], 'a placed site is not drawn again as a node, nor a node without a position');
  const [area, site, node] = layer.added;
  assert.deepEqual(area.args, [[32.8, -79.9], { radius: 1000, className: 'map-site-area', interactive: false }]);

  const icon = site.args[1].icon.options;
  assert.equal(icon.className, 'map-site-icon');
  assert.deepEqual(icon.iconSize, [18, 18]);
  assert.equal(icon.html.className, 'map-site map-site-router');
  assert.equal(icon.html.children[0].className, 'map-site-badge');
  assert.deepEqual(site.popup.children.map(text), ['Tower', 'Router and MQTT gateway · Up · 10 min ago', 'Approximate location, shared by its owner']);

  assert.equal(node.args[1].className, 'map-marker');
  assert.equal(node.args[1].radius, 6);
  assert.deepEqual(node.popup.children.map(text), ['!b', 'CLIENT_MUTE · 3 h ago']);

  assert.deepEqual(record.legend.element.children.map(text), ['Router', 'MQTT gateway', 'Router and gateway', 'Approximate area']);
  assert.deepEqual(record.fits.length, 1);
  assert.deepEqual(record.fits[0].bounds.layers, [area, site, node]);

  await page.refresh();
  assert.equal(layer.added.length, 3, 'a refresh replaces the markers');
  assert.equal(record.fits.length, 1, 'the visitor’s pan and zoom are kept');

  await page.refresh();
  assert.equal(record.legend, null, 'no legend without sites');
  assert.deepEqual(layer.added.map((item) => item.args[1].className), ['map-marker map-marker-infra', 'map-marker']);
});

test('labels a site status or kind this page does not know by its own name', async (t) => {
  const site = { ...summary().sites[0], kind: 'relay', icon: 'relay', badge: false, status: 'rebooting', lastHeard: null };
  const page = statusPage(t, { replies: [summary({ sites: [site] })] });
  await page.refresh();
  const marker = page.leaflet.layer.added[1];
  assert.equal(marker.popup.children[1].textContent, 'relay · rebooting');
  assert.deepEqual(marker.args[1].icon.options.iconSize, [12, 12]);
});

test('hides only the section that could not be shown, and says so', async (t) => {
  const page = statusPage(t, { replies: [summary({ hops: null, totals: null })] });
  await page.refresh();

  assert.equal(page.blocks.hops.hidden, true);
  for (const name of ['infrastructure', 'hourly', 'map', 'gateways', 'nodes']) assert.equal(page.blocks[name].hidden, false, name);
  assert.deepEqual(page.stats.map(text), ['–', '–', '–', '–', '–']);
  assert.match(text(page.parts.updated), / · some sections could not be shown$/);
  assert.deepEqual(page.errors.map(([message]) => message), ['Status: could not show "stats"', 'Status: could not show "hops"']);
});

test('shows the paused note when the collector is not connected or has gone quiet', async (t) => {
  const page = statusPage(t, {
    replies: [
      summary({ collector: { mqtt: 'connecting' } }),
      summary({ lastMessageAt: iso(31 * MIN) }),
      summary({ lastMessageAt: null }),
    ],
  });
  const pausedShown = () => !page.parts.paused.classList.contains('hidden');
  await page.refresh();
  assert.equal(pausedShown(), true);
  await page.refresh();
  assert.equal(pausedShown(), true);
  await page.refresh();
  assert.equal(pausedShown(), false, 'connected and not yet heard from anyone is not a pause');
});

test('swaps the tiles and sections for the notice when the first answer fails, keeping the layout', async (t) => {
  const page = statusPage(t, { replies: [new Error('HTTP 502')] });
  await page.refresh();
  const { parts } = page;

  assert.equal(text(parts.updated), 'Live status unavailable');
  assert.equal(parts.notice.hidden, false);
  assert.equal(parts.stats.hidden, true);
  assert.equal(parts.unavailable.hidden, false);
  assert.equal(parts.offline.hidden, true);
  assert.equal(parts.elsewhere.hidden, false);
  assert.ok([...Object.values(page.blocks), ...page.groups].every((block) => block.hidden));
  assert.equal(parts.band.classList.contains('bg-primary-50'), true);
  assert.equal(parts.band.style.minHeight, '120px');
  assert.equal(parts.main.style.minHeight, '700px');
  assert.equal(page.errors.length, 1);
  assert.equal(page.errors[0][0], 'Status: could not refresh');
  assert.match(page.errors[0][1].message, /HTTP 502/);
});

test('treats an answer that is not a status summary as a failure', async (t) => {
  const { collector, ...withoutCollector } = summary();
  const page = statusPage(t, { replies: [withoutCollector] });
  await page.refresh();
  assert.equal(page.parts.notice.hidden, false);
  assert.match(page.errors[0][1].message, /not a status summary/);
});

test('says the visitor is offline rather than that the service is down', async (t) => {
  const page = statusPage(t, { replies: [new TypeError('Failed to fetch')], elsewhere: false });
  page.win.navigator.onLine = false;
  await page.refresh();
  assert.equal(text(page.parts.updated), 'You are offline');
  assert.equal(page.parts.unavailable.hidden, true);
  assert.equal(page.parts.offline.hidden, false);
});

test('keeps the last picture up when a later refresh fails', async (t) => {
  const first = summary();
  const page = statusPage(t, { replies: [first, new Error('timeout'), new Error('timeout')] });
  await page.refresh();
  const shownAt = new Date(first.generatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  await page.refresh();
  assert.equal(text(page.parts.updated), `Could not refresh · showing the picture from ${shownAt}`);
  assert.equal(page.parts.notice.hidden, true);
  assert.equal(page.blocks.nodes.hidden, false);
  assert.equal(page.parts.infrastructure.children.length, 2);

  page.win.navigator.onLine = false;
  await page.refresh();
  assert.equal(text(page.parts.updated), `You are offline · showing the picture from ${shownAt}`);
});

test('the retry button tries again, then puts the data back and moves focus off itself', async (t) => {
  let answer;
  const page = statusPage(t, { replies: [new Error('down'), () => new Promise((resolve) => (answer = resolve))] });
  await page.refresh();
  const { retry, notice, updated } = page.parts;
  retry.focus();

  const clicked = retry.click();
  assert.equal(retry.getAttribute('aria-disabled'), 'true');
  assert.equal(text(retry), 'Checking…');
  await retry.click();
  assert.equal(page.asked.length, 2, 'a second click while checking does nothing');

  answer(summary());
  await clicked;
  assert.equal(retry.hasAttribute('aria-disabled'), false);
  assert.equal(text(retry), 'Try again');
  assert.equal(notice.hidden, true);
  assert.equal(page.parts.stats.hidden, false);
  assert.equal(page.parts.band.style.minHeight, '');
  assert.equal(page.parts.band.classList.contains('bg-white'), true);
  assert.equal(page.document.activeElement, updated);
  assert.equal(page.leaflet.record.invalidated, 1, 'the map is resized once it is visible again');
});

test('fails clearly when the page is missing a block it always renders', (t) => {
  assert.throws(() => statusPage(t, { leave: ['hops'] }), /Status page: no element matches \[data-status="hops"\]/);
});

test('has one renderer for each live block in the page, plus the stats bar', () => {
  const source = fs.readFileSync(fileURLToPath(new URL('../../src/pages/status.astro', import.meta.url)), 'utf8');
  const blocks = [...source.matchAll(/data-live="([a-z]+)"/g)].map(([, name]) => name).sort();
  assert.deepEqual([...RENDERER_NAMES].sort(), [...blocks, 'stats'].sort());
});

test('says how long ago in words', () => {
  assert.equal(formatTimeAgo(null, NOW), 'never');
  assert.equal(formatTimeAgo(iso(60_000), NOW), 'just now');
  assert.equal(formatTimeAgo(iso(30 * MIN), NOW), '30 min ago');
  assert.equal(formatTimeAgo(iso(5 * HOUR), NOW), '5 h ago');
  assert.equal(formatTimeAgo(iso(3 * 24 * HOUR), NOW), '3 days ago');
});

test('says unknown for a time it cannot parse, and just now for one in the future', () => {
  assert.equal(formatTimeAgo('not a time', NOW), 'unknown');
  assert.equal(formatTimeAgo('2026-13-45T99:00:00Z', NOW), 'unknown');
  assert.equal(formatTimeAgo(new Date(NOW + 10 * MIN).toISOString(), NOW), 'just now');
});

test('accepts a summary only with the fields the page reads outside its sections', () => {
  const good = summary();
  assert.equal(parseSummary(good), good);
  for (const bad of [null, [], { ...good, generatedAt: 'soon' }, { ...good, lastMessageAt: undefined }, { ...good, collector: undefined }, { ...good, collector: { mqtt: 1 } }]) {
    assert.throws(() => parseSummary(bad), /not a status summary/);
  }
});

test('calls the data paused by the collector’s connection and the age of the last message', () => {
  assert.equal(isPaused(summary()), false);
  assert.equal(isPaused(summary({ collector: { mqtt: 'disabled' } })), true);
  assert.equal(isPaused(summary({ lastMessageAt: iso(30 * MIN) })), false);
  assert.equal(isPaused(summary({ lastMessageAt: iso(30 * MIN + 1) })), true);
  assert.equal(isPaused(summary({ lastMessageAt: null })), false);
});

// The summary shape is declared twice: by the service (services/status
// store.mjs and server.mjs) and by the page (src/client/statusSummary.ts).
// This runs the real service on the packet fixtures its own tests use, takes
// its answer over HTTP, and checks the page accepts it and draws every section.

/** The fields statusSummary.ts declares for each row; the page reads only these. */
const DECLARED = {
  summary: ['generatedAt', 'lastMessageAt', 'collector', 'totals', 'hops', 'hourly', 'blockHours', 'infrastructure', 'sites', 'gateways', 'nodes'],
  totals: ['activeNodes', 'infrastructureUp', 'infrastructureTotal', 'infrastructureUnseen', 'gatewaysOnline', 'packets24h', 'channelUtilizationMedian'],
  infrastructure: ['id', 'name', 'area', 'role', 'status', 'lastHeard', 'lastHeardSource', 'activity', 'activityPct', 'channelUtilization', 'pos'],
  sites: ['id', 'name', 'kind', 'icon', 'badge', 'status', 'lastHeard', 'pos', 'radiusM'],
  gateways: ['id', 'name', 'online', 'lastUpload', 'uploads24h'],
  nodes: ['id', 'name', 'shortName', 'role', 'hw', 'lastHeard', 'hops', 'gateways', 'pos', 'infrastructure'],
  hourly: ['hour', 'packets'],
};

/** Start the status service with a fake broker connection, feed it the fixture packets, and return its summary. */
async function serviceSummary(t) {
  const fixtures = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../status/fixtures.json', import.meta.url)), 'utf8'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chsmesh-status-contract-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const quiet = { log() {}, warn() {}, error() {} };
  let broker = null;
  const service = createService(readConfig({ STATUS_DATA_DIR: dataDir, STATUS_MQTT_PASSWORD: 'test' }, quiet), {
    log: quiet,
    infrastructure: [{ id: '!e20c4c89', name: 'LoCoMT-DT1', area: 'Downtown' }],
    locations: [{ id: '!e20c4c89', kind: 'router', lat: 32.78, lon: -79.93 }],
    exit: () => {},
    createSubscriber: (options) => {
      broker = Object.assign(new EventEmitter(), { options, connected: true, messages: 0, oversized: 0, start() {}, stop() {} });
      return broker;
    },
  });
  await service.start(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => service.server.close(resolve)));
  const root = 'msh/US/SC/LoCo';
  for (const name of ['nodeinfo', 'position', 'telemetry', 'text']) broker.emit('message', `${root}/2/e/LongFast/!3d506c26`, Buffer.from(fixtures[name], 'hex'));
  broker.emit('message', `${root}/2/map/`, Buffer.from(fixtures.mapReport, 'hex'));
  const res = await fetch(`http://127.0.0.1:${service.server.address().port}/api/status/summary`);
  return res.json();
}

const missing = (row, keys) => keys.filter((key) => !Object.hasOwn(row, key));

test('accepts the status service’s real summary and draws every section from it', async (t) => {
  const answer = await serviceSummary(t);

  assert.equal(parseSummary(answer), answer);
  assert.deepEqual(missing(answer, DECLARED.summary), []);
  assert.deepEqual(missing(answer.totals, DECLARED.totals), []);
  for (const section of ['infrastructure', 'sites', 'gateways', 'nodes', 'hourly']) {
    assert.ok(answer[section].length > 0, `the fixtures give the service at least one ${section} row`);
    for (const row of answer[section]) assert.deepEqual(missing(row, DECLARED[section]), [], `a ${section} row has every field the page declares`);
  }

  const page = statusPage(t, { replies: [answer] });
  await page.refresh();
  assert.deepEqual(page.errors, [], 'no renderer threw');
  for (const [name, block] of Object.entries(page.blocks)) assert.equal(block.hidden, false, `the ${name} section is shown`);
  assert.doesNotMatch(page.parts.updated.textContent, /could not be shown/);
  assert.ok(page.parts.nodes.children.length > 0);
  assert.ok(page.leaflet.layer.added.some((layer) => layer.kind === 'marker'), 'the opted-in site is on the map');
});
