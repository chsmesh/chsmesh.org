import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { ANALYTICS_SRC, setUpAnalytics, shouldLoadAnalytics, track, trackingOptedOut } from '../../src/client/analytics.ts';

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
 * A fake page: just the parts of `window` setUpAnalytics() and track() touch.
 * `appended` holds the script elements added to <head>.
 */
function page({ hostname = 'chsmesh.org', nav = {} } = {}) {
  const appended = [];
  const win = {
    location: { hostname },
    navigator: nav,
    document: {
      createElement: (tag) => {
        const listeners = {};
        return { tag, dataset: {}, addEventListener: (type, fn) => (listeners[type] = fn), fire: (type) => listeners[type]() };
      },
      head: { append: (node) => appended.push(node) },
    },
  };
  return { win, appended };
}

/** A stand-in for the tracker's global, recording what it is sent. */
const umami = (sent = []) => ({ sent, track: (name, data) => sent.push([name, data]) });

test('should add the tracker script on the live site, with the website id, once', () => {
  const { win, appended } = page();
  setUpAnalytics({ win });
  assert.equal(appended.length, 1);
  assert.equal(appended[0].tag, 'script');
  assert.equal(appended[0].src, ANALYTICS_SRC);
  assert.equal(appended[0].defer, true);
  assert.match(appended[0].dataset.websiteId, /^[0-9a-f-]{36}$/);
  setUpAnalytics({ win });
  assert.equal(appended.length, 1, 'a second call does not add a second tracker');
});

test('should never contact the analytics origin for an opted-out or off-site visitor', () => {
  for (const options of [{ nav: { doNotTrack: '1' } }, { nav: { globalPrivacyControl: true } }, { hostname: 'localhost' }, { hostname: 'preview.chsmesh.org' }]) {
    const { win, appended } = page(options);
    setUpAnalytics({ win });
    assert.deepEqual(appended, [], JSON.stringify(options));
    // With no tracker coming, events are dropped rather than queued for ever.
    track(win, 'form-open', { form: 'guide-form' });
    win.umami = umami();
    track(win, 'later');
    assert.deepEqual(win.umami.sent, [['later', undefined]]);
  }
});

test('should hold events while the tracker loads and send them, in order, once it arrives', () => {
  const { win, appended } = page();
  setUpAnalytics({ win });
  track(win, 'form-open', { form: 'guide-form' });
  track(win, 'form-submit', { form: 'guide-form' });
  win.umami = umami();
  appended[0].fire('load');
  assert.deepEqual(win.umami.sent, [
    ['form-open', { form: 'guide-form' }],
    ['form-submit', { form: 'guide-form' }],
  ]);
  // Sent once: a later event is not preceded by the queue again.
  track(win, 'form-open', { form: 'meetup-form' });
  assert.equal(win.umami.sent.length, 3);
});

test('should keep each page’s queue to itself', () => {
  const first = page();
  const second = page();
  setUpAnalytics({ win: first.win });
  setUpAnalytics({ win: second.win });
  track(first.win, 'first');
  second.win.umami = umami();
  second.appended[0].fire('load');
  assert.deepEqual(second.win.umami.sent, []);
});

test('should cap the queue and drop it when the tracker fails to load', () => {
  const capped = page();
  setUpAnalytics({ win: capped.win });
  for (let i = 0; i < 50; i++) track(capped.win, `event-${i}`);
  capped.win.umami = umami();
  capped.appended[0].fire('load');
  assert.equal(capped.win.umami.sent.length, 20);
  assert.equal(capped.win.umami.sent[0][0], 'event-0');

  const blocked = page();
  setUpAnalytics({ win: blocked.win });
  track(blocked.win, 'form-open');
  blocked.appended[0].fire('error');
  blocked.win.umami = umami();
  track(blocked.win, 'after');
  assert.deepEqual(blocked.win.umami.sent, [['after', undefined]]);
});

test('should never throw into the page, whatever the tracker does', () => {
  const { win } = page();
  win.umami = {
    track: () => {
      throw new Error('tracker bug');
    },
  };
  assert.doesNotThrow(() => track(win, 'form-open', { form: 'guide-form' }));
  const broken = Object.defineProperty({}, 'umami', {
    get() {
      throw new Error('blocked');
    },
  });
  assert.doesNotThrow(() => track(broken, 'unreadable tracker'));
});
