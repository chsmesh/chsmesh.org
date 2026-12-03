import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { ANALYTICS_SRC, shouldLoadAnalytics, trackingOptedOut } from '../../src/utils/analytics.mjs';

const read = (path) => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');

test('should track when the browser sends no opt-out signal', () => {
  assert.equal(trackingOptedOut({}), false);
  assert.equal(trackingOptedOut({ doNotTrack: null, globalPrivacyControl: false }, { doNotTrack: undefined }), false);
  assert.equal(trackingOptedOut({ doNotTrack: '0' }), false);
  assert.equal(trackingOptedOut({ doNotTrack: 'unspecified' }), false);
});

test('should respect Do Not Track in every form browsers report it', () => {
  assert.equal(trackingOptedOut({ doNotTrack: '1' }), true);
  assert.equal(trackingOptedOut({ doNotTrack: 'yes' }), true);
  assert.equal(trackingOptedOut({ msDoNotTrack: '1' }), true);
  assert.equal(trackingOptedOut({}, { doNotTrack: '1' }), true);
});

test('should respect Global Privacy Control', () => {
  assert.equal(trackingOptedOut({ globalPrivacyControl: true }), true);
  assert.equal(trackingOptedOut({ globalPrivacyControl: true, doNotTrack: '0' }), true);
});

test('should load the tracker from the origin the CSP allows', () => {
  const headers = read('security-headers.conf');
  const { origin } = new URL(ANALYTICS_SRC);
  assert.match(headers, new RegExp(`script-src[^;]*\\s${origin.replaceAll('.', '\\.')}[\\s;]`));
  assert.match(headers, new RegExp(`connect-src[^;]*\\s${origin.replaceAll('.', '\\.')}[\\s;]`));
});

test('should load the tracker only on the live site', () => {
  assert.equal(shouldLoadAnalytics('chsmesh.org', {}), true);
  assert.equal(shouldLoadAnalytics('www.chsmesh.org', {}), true);
  assert.equal(shouldLoadAnalytics('localhost', {}), false);
  assert.equal(shouldLoadAnalytics('preview.chsmesh.org', {}), false);
  assert.equal(shouldLoadAnalytics('chsmesh.org', { globalPrivacyControl: true }), false);
});

// test/build/analytics.test.mjs checks the built pages: no static tracker
// tag, and one id shared by a form's "open" and "submit" events.

/**
 * A fresh copy of the module (it keeps its queue in module state) in a fake
 * page: just the globals loadAnalytics() and track() touch. Returns the
 * script elements the module appended to <head>.
 */
async function page(t, { hostname = 'chsmesh.org', nav = {} } = {}) {
  const appended = [];
  const fakes = {
    location: { hostname },
    navigator: nav,
    window: {},
    document: {
      createElement: (tag) => {
        const listeners = {};
        return { tag, dataset: {}, addEventListener: (type, fn) => (listeners[type] = fn), fire: (type) => listeners[type]() };
      },
      head: { append: (node) => appended.push(node) },
    },
  };
  for (const [name, value] of Object.entries(fakes)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => (before ? Object.defineProperty(globalThis, name, before) : delete globalThis[name]));
  }
  page.copies = (page.copies ?? 0) + 1;
  const module = await import(`../../src/utils/analytics.mjs?copy=${page.copies}`);
  return { ...module, appended, window: fakes.window };
}

/** A stand-in for the tracker's global, recording what it is sent. */
const umami = (sent = []) => ({ sent, track: (name, data) => sent.push([name, data]) });

test('should add the tracker script on the live site, with the website id', async (t) => {
  const { loadAnalytics, appended } = await page(t);
  loadAnalytics();
  assert.equal(appended.length, 1);
  assert.equal(appended[0].tag, 'script');
  assert.equal(appended[0].src, ANALYTICS_SRC);
  assert.equal(appended[0].defer, true);
  assert.match(appended[0].dataset.websiteId, /^[0-9a-f-]{36}$/);
});

test('should never contact the analytics origin for an opted-out or off-site visitor', async (t) => {
  for (const options of [{ nav: { doNotTrack: '1' } }, { nav: { globalPrivacyControl: true } }, { hostname: 'localhost' }, { hostname: 'preview.chsmesh.org' }]) {
    const { loadAnalytics, track, appended, window } = await page(t, options);
    loadAnalytics();
    assert.deepEqual(appended, [], JSON.stringify(options));
    // With no tracker coming, events are dropped rather than queued for ever.
    track('form-open', { form: 'guide-form' });
    window.umami = umami();
    track('later');
    assert.deepEqual(window.umami.sent, [['later', undefined]]);
  }
});

test('should hold events while the tracker loads and send them, in order, once it arrives', async (t) => {
  const { loadAnalytics, track, appended, window } = await page(t);
  loadAnalytics();
  track('form-open', { form: 'guide-form' });
  track('form-submit', { form: 'guide-form' });
  window.umami = umami();
  appended[0].fire('load');
  assert.deepEqual(window.umami.sent, [
    ['form-open', { form: 'guide-form' }],
    ['form-submit', { form: 'guide-form' }],
  ]);
  // Sent once: a later event is not preceded by the queue again.
  track('form-open', { form: 'meetup-form' });
  assert.equal(window.umami.sent.length, 3);
});

test('should cap the queue and drop it when the tracker fails to load', async (t) => {
  const capped = await page(t);
  capped.loadAnalytics();
  for (let i = 0; i < 50; i++) capped.track(`event-${i}`);
  capped.window.umami = umami();
  capped.appended[0].fire('load');
  assert.equal(capped.window.umami.sent.length, 20);
  assert.equal(capped.window.umami.sent[0][0], 'event-0');

  const blocked = await page(t);
  blocked.loadAnalytics();
  blocked.track('form-open');
  blocked.appended[0].fire('error');
  blocked.window.umami = umami();
  blocked.track('after');
  assert.deepEqual(blocked.window.umami.sent, [['after', undefined]]);
});

test('should never throw into the page, whatever the tracker does', async (t) => {
  const { track, window } = await page(t);
  window.umami = {
    track: () => {
      throw new Error('tracker bug');
    },
  };
  assert.doesNotThrow(() => track('form-open', { form: 'guide-form' }));
  delete globalThis.window;
  assert.doesNotThrow(() => track('no window at all'));
});
