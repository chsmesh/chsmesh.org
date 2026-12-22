// When the status page asks the status service, and what one bad section or
// a dead connection does to it - see src/client/statusPolling.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchSummary, renderEach, startPolling } from '../../src/client/statusPolling.ts';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

/** The window fetchSummary is handed: this test's `fetch` and real timers. */
const fetchWindow = (fetch) => ({ fetch, setTimeout, clearTimeout, AbortController });

test('should return the summary the service answers with', async () => {
  const seen = [];
  const summary = await fetchSummary('/api/status/summary', {
    win: fetchWindow(async (url, init) => {
      seen.push([url, init.headers.accept]);
      return json({ generatedAt: 'now' });
    }),
  });

  assert.deepEqual(summary, { generatedAt: 'now' });
  assert.deepEqual(seen, [['/api/status/summary', 'application/json']]);
});

test('should reject an error answer and an answer that is not JSON', async () => {
  await assert.rejects(fetchSummary('/x', { win: fetchWindow(async () => json({}, 502)) }), /HTTP 502/);
  await assert.rejects(fetchSummary('/x', { win: fetchWindow(async () => new Response('<html>', { status: 200 })) }));
  // Its shape is parseSummary's to check (status-page.test.mjs).
  assert.deepEqual(await fetchSummary('/x', { win: fetchWindow(async () => json([])) }), []);
});

test('should give up on a request that gets no answer in time', async () => {
  const hanging = (_url, { signal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    });

  const timers = [];
  const win = {
    ...fetchWindow(hanging),
    // The page's timer, not the global one, gives up on the request.
    setTimeout: (callback, ms) => timers.push([callback, ms]),
    clearTimeout: () => {},
  };
  const pending = fetchSummary('/x', { win, timeoutMs: 20 });
  assert.deepEqual(timers.map(([, ms]) => ms), [20]);
  timers[0][0]();
  await assert.rejects(pending, { name: 'AbortError' });
});

test('should run every renderer and name the ones that threw', () => {
  const drawn = [];
  const reported = [];
  const failed = renderEach(
    {
      stats: (s) => drawn.push(`stats ${s.n}`),
      hourly: () => {
        throw new TypeError('hourly[12] is undefined');
      },
      nodes: (s) => drawn.push(`nodes ${s.n}`),
    },
    { n: 3 },
    (name, error) => reported.push(`${name}: ${error.message}`)
  );

  assert.deepEqual(failed, ['hourly']);
  assert.deepEqual(drawn, ['stats 3', 'nodes 3'], 'a renderer after the broken one still runs');
  assert.deepEqual(reported, ['hourly: hourly[12] is undefined']);
});

/** A page with a clock, a timer and events the test fires by hand. */
function fakePage() {
  const listeners = {};
  const on = (type, listener) => void (listeners[type] = listener);
  const page = {
    calls: 0,
    clock: 0,
    tick: null,
    document: { hidden: false, addEventListener: on },
    fire: (type) => listeners[type](),
    /** Lets a started refresh finish. */
    settle: () => new Promise((resolve) => setImmediate(resolve)),
  };
  page.poller = startPolling({
    refresh: async () => void page.calls++,
    intervalMs: 60_000,
    win: { addEventListener: on, document: page.document, setInterval: (fn) => void (page.tick = fn), Date: { now: () => page.clock } },
  });
  return page;
}

test('should refresh at once and on each turn of the timer', async () => {
  const page = fakePage();
  await page.settle();
  assert.equal(page.calls, 1);

  page.clock = 60_000;
  page.tick();
  await page.settle();
  assert.equal(page.calls, 2);
});

test('should not ask while the tab is hidden, and catch up when it is shown again', async () => {
  const page = fakePage();
  await page.settle();

  page.document.hidden = true;
  page.clock = 60_000;
  page.tick();
  page.clock = 120_000;
  page.tick();
  await page.settle();
  assert.equal(page.calls, 1, 'no request from a background tab');

  page.document.hidden = false;
  page.fire('visibilitychange');
  await page.settle();
  assert.equal(page.calls, 2, 'a missed turn is made up on return');

  page.document.hidden = true;
  page.fire('visibilitychange');
  page.document.hidden = false;
  page.clock = 125_000;
  page.fire('visibilitychange');
  await page.settle();
  assert.equal(page.calls, 2, 'a quick look away does not ask again');
});

test('should refresh when the connection comes back or goes away', async () => {
  const page = fakePage();
  await page.settle();

  page.fire('offline');
  await page.settle();
  page.fire('online');
  await page.settle();
  assert.equal(page.calls, 3);
});

test('should run one refresh at a time and survive one that throws', async () => {
  let release;
  let calls = 0;
  const listeners = {};
  const reported = [];
  const poller = startPolling({
    refresh: () => {
      calls++;
      return new Promise((resolve, reject) => (release = calls === 1 ? reject : resolve));
    },
    report: (error) => reported.push(error.message),
    win: {
      addEventListener: (type, listener) => void (listeners[type] = listener),
      document: { hidden: false, addEventListener: () => {} },
      setInterval: () => {},
      Date,
    },
  });
  await new Promise((resolve) => setImmediate(resolve));

  const second = poller.refreshNow();
  listeners.online();
  assert.equal(calls, 1, 'calls made during a refresh join it');

  release(new Error('service down'));
  await second;
  assert.deepEqual(reported, ['service down'], 'the failure is reported, not swallowed');

  const third = poller.refreshNow();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 2, 'a failed refresh does not block the next');
  release();
  await third;
});
