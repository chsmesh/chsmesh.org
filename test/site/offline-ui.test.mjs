// The browser side of offline reading (src/client/offlineUi.ts), run
// against fake `navigator`, `caches` and DOM: the "you are offline" banner,
// the "saved on this device" badge and which pages get it, and service
// worker registration.
// offline.test.mjs and service-worker.test.mjs cover the worker itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pageKey, isReadableOffline, setUpOffline } from '../../src/client/offlineUi.ts';
import { CACHE_PREFIX } from '../../src/utils/offlineContract.ts';
import { FakeDocument, FakeEventTarget, h } from './support/fake-dom.mjs';

/** Let the promise chains setUpOffline() starts run to the end. */
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
};

/**
 * A fake browser. `worker` is false for a browser without service workers,
 * `active` says whether a worker controls the site, `saved` lists the page
 * keys in the cache, and `online` is navigator.onLine.
 */
function browser({ pathname = '/guides/first-node/', online = true, worker = true, active = true, saved = [], registrations = [], cacheNames = [] } = {}) {
  const document = new FakeDocument();
  const banner = h(document, 'div', { 'data-offline-banner': true, hidden: true });
  const badges = [h(document, 'span', { 'data-offline-indicator': true, hidden: true }), h(document, 'span', { 'data-offline-indicator': true, hidden: true })];
  document.body.append(banner, ...badges);

  const serviceWorker = Object.assign(new FakeEventTarget(), {
    registered: [],
    register: async (url) => serviceWorker.registered.push(url),
    getRegistration: async () => (active ? { active: {} } : undefined),
    getRegistrations: async () => registrations,
  });
  const navigator = { onLine: online, ...(worker ? { serviceWorker } : {}) };
  const asked = [];
  const deleted = [];
  const caches = {
    match: async (key) => {
      asked.push(key);
      return saved.includes(key) ? {} : undefined;
    },
    keys: async () => cacheNames,
    delete: async (name) => deleted.push(name),
  };
  const warnings = [];
  const console = { warn: (...args) => warnings.push(args) };
  const reloads = [];
  const location = { pathname, reload: () => reloads.push(pathname) };
  const window = Object.assign(new FakeEventTarget(), { document, navigator, caches, location, console });
  return { banner, badges, window, navigator, serviceWorker, asked, saved, deleted, warnings, reloads };
}

test('should save a page under its path with a trailing slash, as the worker does', () => {
  assert.equal(pageKey('/guides/first-node/'), '/guides/first-node/');
  assert.equal(pageKey('/guides/first-node'), '/guides/first-node/');
  assert.equal(pageKey('/'), '/');
});

test('should not call a saved copy of a live-data page readable offline', () => {
  assert.equal(isReadableOffline('/status/'), false);
  assert.equal(isReadableOffline('/status'), false);
  assert.equal(isReadableOffline('/guides/initial-setup/'), true);
  assert.equal(isReadableOffline('/'), true);
  assert.equal(isReadableOffline('/builds/'), true);
});

test('should show the offline banner only while the browser reports no connection', async () => {
  const page = browser({ online: true });
  setUpOffline({ enabled: true, win: page.window });
  assert.equal(page.banner.hidden, true);

  page.navigator.onLine = false;
  await page.window.dispatch('offline');
  assert.equal(page.banner.hidden, false);

  page.navigator.onLine = true;
  await page.window.dispatch('online');
  assert.equal(page.banner.hidden, true);
});

test('should show the banner straight away on a page opened offline', () => {
  const page = browser({ online: false });
  setUpOffline({ enabled: true, win: page.window });
  assert.equal(page.banner.hidden, false);
});

test('should register the worker and mark a page that is saved on the device', async () => {
  const page = browser({ pathname: '/guides/first-node', saved: ['/guides/first-node/'] });
  setUpOffline({ enabled: true, win: page.window });
  await settle();
  assert.deepEqual(page.serviceWorker.registered, ['/sw.js']);
  assert.deepEqual(page.asked, ['/guides/first-node/'], 'looked up under the key the worker saves it with');
  assert.deepEqual(page.badges.map((badge) => badge.hidden), [false, false]);
});

test('should not mark a page that is not saved, or that no worker could serve', async () => {
  const notSaved = browser({ saved: [] });
  setUpOffline({ enabled: true, win: notSaved.window });
  await settle();
  assert.deepEqual(notSaved.badges.map((badge) => badge.hidden), [true, true]);

  const noWorkerYet = browser({ active: false, saved: ['/guides/first-node/'] });
  setUpOffline({ enabled: true, win: noWorkerYet.window });
  await settle();
  assert.deepEqual(noWorkerYet.badges.map((badge) => badge.hidden), [true, true], 'a saved copy only opens offline through a worker');
});

test('should mark the page once the worker reports that everything is saved', async () => {
  const page = browser({ saved: [] });
  setUpOffline({ enabled: true, win: page.window });
  await settle();
  assert.equal(page.badges[0].hidden, true);

  page.saved.push('/guides/first-node/');
  await page.serviceWorker.dispatch('message', { data: { type: 'something-else' } });
  await settle();
  assert.equal(page.badges[0].hidden, true, 'other messages are not a reason to look again');

  await page.serviceWorker.dispatch('message', { data: { type: 'offline-ready' } });
  await settle();
  assert.deepEqual(page.badges.map((badge) => badge.hidden), [false, false]);
});

test('should do without the badge when storage is blocked, and never throw', async (t) => {
  const page = browser({ saved: ['/guides/first-node/'] });
  page.window.caches.match = async () => {
    throw new Error('The operation is insecure.');
  };
  page.serviceWorker.register = async () => {
    throw new Error('registration failed');
  };
  const rejections = [];
  const onRejection = (reason) => rejections.push(reason);
  process.on('unhandledRejection', onRejection);
  t.after(() => process.off('unhandledRejection', onRejection));

  setUpOffline({ enabled: true, win: page.window });
  await settle();
  assert.deepEqual(page.badges.map((badge) => badge.hidden), [true, true]);
  assert.deepEqual(rejections, []);
  assert.equal(page.warnings.length, 1, 'a failed registration is logged, since offline reading is then off');
  assert.match(page.warnings[0][0], /service worker did not register/);
  assert.equal(page.warnings[0][1].message, 'registration failed');
});

test('should not log anything when the worker registers', async () => {
  const page = browser();
  setUpOffline({ enabled: true, win: page.window });
  await settle();
  assert.deepEqual(page.warnings, []);
});

/** A page with the "saved copy" banner, as Layout.astro has it. */
function withFallbackBanner(page) {
  const document = page.window.document;
  const banner = h(document, 'div', { 'data-fallback-banner': true, hidden: true });
  const texts = ['saved', 'offline-page'].map((kind) => h(document, 'p', { 'data-fallback': kind }));
  const reload = h(document, 'button');
  banner.append(...texts, reload);
  document.body.append(banner);
  return { banner, texts, reload };
}

test('should ask how the page was served, and say so when the worker used the cache', async () => {
  const page = browser();
  const asked = [];
  page.serviceWorker.controller = { postMessage: (message) => asked.push(message) };
  const fallback = withFallbackBanner(page);
  setUpOffline({ enabled: true, win: page.window });
  assert.deepEqual(asked, [{ type: 'served-how' }]);

  await page.serviceWorker.dispatch('message', { data: { type: 'served', fallback: 'saved' } });
  assert.equal(fallback.banner.hidden, false);
  assert.deepEqual(fallback.texts.map((text) => text.hidden), [false, true]);
  await fallback.reload.dispatch('click');
  assert.equal(page.reloads.length, 1, 'the button reloads the page');
});

test('should ignore a malformed message from the worker', async () => {
  const page = browser();
  const fallback = withFallbackBanner(page);
  setUpOffline({ enabled: true, win: page.window });
  for (const data of [null, 'served', { type: 'served' }, { type: 'served', fallback: 'nonsense' }, { type: 'served', fallback: 1 }]) {
    await page.serviceWorker.dispatch('message', { data });
  }
  assert.equal(fallback.banner.hidden, true);

  await page.serviceWorker.dispatch('message', { data: { type: 'served', fallback: null } });
  assert.equal(fallback.banner.hidden, true, 'null means the network answered');
});

test('should only run the banner in a browser without service workers', async () => {
  const page = browser({ worker: false, online: false });
  assert.doesNotThrow(() => setUpOffline({ enabled: true, win: page.window }));
  await settle();
  assert.equal(page.banner.hidden, false);
  assert.deepEqual(page.badges.map((badge) => badge.hidden), [true, true]);
  assert.deepEqual(page.asked, []);
});

test('should remove a leftover worker under astro dev instead of registering one', async () => {
  const removed = [];
  const registrations = ['a', 'b'].map((name) => ({ unregister: () => removed.push(name) }));
  const page = browser({ registrations, saved: ['/guides/first-node/'], cacheNames: [`${CACHE_PREFIX}abc`, 'someone-else'] });
  setUpOffline({ enabled: false, win: page.window });
  await settle();
  assert.deepEqual(removed, ['a', 'b']);
  assert.deepEqual(page.deleted, [`${CACHE_PREFIX}abc`], 'only the site worker\'s caches');
  assert.deepEqual(page.warnings, []);
  assert.deepEqual(page.serviceWorker.registered, []);
  assert.deepEqual(page.badges.map((badge) => badge.hidden), [true, true]);
  assert.equal(page.banner.hidden, true, 'the banner still follows the connection');
});

test('should log a leftover worker it could not remove', async () => {
  const registrations = [{ unregister: () => Promise.reject(new Error('unregister failed')) }];
  const page = browser({ registrations });
  setUpOffline({ enabled: false, win: page.window });
  await settle();
  assert.equal(page.warnings.length, 1);
  assert.match(page.warnings[0][0], /Could not remove the old service worker/);
  assert.equal(page.warnings[0][1].message, 'unregister failed');
});
