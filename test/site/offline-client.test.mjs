// The browser side of offline reading (src/utils/offlineClient.mjs), run
// against fake `navigator`, `caches` and DOM: the "you are offline" banner,
// the "saved on this device" badge, and service worker registration.
// offline.test.mjs and service-worker.test.mjs cover the worker itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pageKey, setUpOffline } from '../../src/utils/offlineClient.mjs';
import { FakeDocument, FakeEventTarget, h, setGlobals } from './support/fake-dom.mjs';

/** Let the promise chains setUpOffline() starts run to the end. */
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
};

/**
 * A fake browser. `worker` is false for a browser without service workers,
 * `active` says whether a worker controls the site, `saved` lists the page
 * keys in the cache, and `online` is navigator.onLine.
 */
function browser(t, { pathname = '/guides/first-node/', online = true, worker = true, active = true, saved = [], registrations = [] } = {}) {
  const document = new FakeDocument();
  const banner = h(document, 'div', { 'data-offline-banner': true, hidden: true });
  const badges = [h(document, 'span', { 'data-offline-indicator': true, hidden: true }), h(document, 'span', { 'data-offline-indicator': true, hidden: true })];
  document.body.append(banner, ...badges);

  const window = new FakeEventTarget();
  const serviceWorker = Object.assign(new FakeEventTarget(), {
    registered: [],
    register: async (url) => serviceWorker.registered.push(url),
    getRegistration: async () => (active ? { active: {} } : undefined),
    getRegistrations: async () => registrations,
  });
  const navigator = { onLine: online, ...(worker ? { serviceWorker } : {}) };
  const asked = [];
  const caches = {
    match: async (key) => {
      asked.push(key);
      return saved.includes(key) ? {} : undefined;
    },
  };
  setGlobals(t, { document, window, navigator, caches, location: { pathname } });
  return { banner, badges, window, navigator, serviceWorker, asked, saved };
}

test('should save a page under its path with a trailing slash, as the worker does', () => {
  assert.equal(pageKey('/guides/first-node/'), '/guides/first-node/');
  assert.equal(pageKey('/guides/first-node'), '/guides/first-node/');
  assert.equal(pageKey('/'), '/');
});

test('should show the offline banner only while the browser reports no connection', async (t) => {
  const page = browser(t, { online: true });
  setUpOffline({ enabled: true });
  assert.equal(page.banner.hidden, true);

  page.navigator.onLine = false;
  await page.window.dispatch('offline');
  assert.equal(page.banner.hidden, false);

  page.navigator.onLine = true;
  await page.window.dispatch('online');
  assert.equal(page.banner.hidden, true);
});

test('should show the banner straight away on a page opened offline', (t) => {
  const page = browser(t, { online: false });
  setUpOffline({ enabled: true });
  assert.equal(page.banner.hidden, false);
});

test('should register the worker and mark a page that is saved on the device', async (t) => {
  const page = browser(t, { pathname: '/guides/first-node', saved: ['/guides/first-node/'] });
  setUpOffline({ enabled: true });
  await settle();
  assert.deepEqual(page.serviceWorker.registered, ['/sw.js']);
  assert.deepEqual(page.asked, ['/guides/first-node/'], 'looked up under the key the worker saves it with');
  assert.deepEqual(page.badges.map((badge) => badge.hidden), [false, false]);
});

test('should not mark a page that is not saved, or that no worker could serve', async (t) => {
  const notSaved = browser(t, { saved: [] });
  setUpOffline({ enabled: true });
  await settle();
  assert.deepEqual(notSaved.badges.map((badge) => badge.hidden), [true, true]);

  const noWorkerYet = browser(t, { active: false, saved: ['/guides/first-node/'] });
  setUpOffline({ enabled: true });
  await settle();
  assert.deepEqual(noWorkerYet.badges.map((badge) => badge.hidden), [true, true], 'a saved copy only opens offline through a worker');
});

test('should mark the page once the worker reports that everything is saved', async (t) => {
  const page = browser(t, { saved: [] });
  setUpOffline({ enabled: true });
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
  const page = browser(t, { saved: ['/guides/first-node/'] });
  globalThis.caches.match = async () => {
    throw new Error('The operation is insecure.');
  };
  page.serviceWorker.register = async () => {
    throw new Error('registration failed');
  };
  const rejections = [];
  const onRejection = (reason) => rejections.push(reason);
  process.on('unhandledRejection', onRejection);
  t.after(() => process.off('unhandledRejection', onRejection));

  setUpOffline({ enabled: true });
  await settle();
  assert.deepEqual(page.badges.map((badge) => badge.hidden), [true, true]);
  assert.deepEqual(rejections, []);
});

test('should only run the banner in a browser without service workers', async (t) => {
  const page = browser(t, { worker: false, online: false });
  assert.doesNotThrow(() => setUpOffline({ enabled: true }));
  await settle();
  assert.equal(page.banner.hidden, false);
  assert.deepEqual(page.badges.map((badge) => badge.hidden), [true, true]);
  assert.deepEqual(page.asked, []);
});

test('should remove a leftover worker under astro dev instead of registering one', async (t) => {
  const removed = [];
  const registrations = ['a', 'b'].map((name) => ({ unregister: () => removed.push(name) }));
  const page = browser(t, { registrations, saved: ['/guides/first-node/'] });
  setUpOffline({ enabled: false });
  await settle();
  assert.deepEqual(removed, ['a', 'b']);
  assert.deepEqual(page.serviceWorker.registered, []);
  assert.deepEqual(page.badges.map((badge) => badge.hidden), [true, true]);
  assert.equal(page.banner.hidden, true, 'the banner still follows the connection');
});
