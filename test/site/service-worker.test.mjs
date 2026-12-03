// Runs the real service worker (src/sw/service-worker.js, with the constants
// the build injects) against a fake cache, network and clock, and checks what
// a visitor gets in each situation the worker exists for.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createHash, webcrypto } from 'node:crypto';
import { retiredServiceWorkerSource, serviceWorkerSource } from '../../src/integrations/offline.mjs';

const ORIGIN = 'https://chsmesh.org';
const PRECACHE = ['/', '/guides/', '/guides/initial-setup/', '/offline/', '/_astro/site.abc123.css'];

const response = (body, init = {}) => {
  const res = new Response(body, { status: init.status ?? 200 });
  // A fetched same-origin response is "basic"; one built by hand is "default".
  Object.defineProperty(res, 'type', { value: init.type ?? 'basic' });
  if (init.redirected) Object.defineProperty(res, 'redirected', { value: true });
  return res;
};

/**
 * @param {(url: string, request: Request) => Response | Promise<Response>} network
 *   The fake server. Throw to fail the request as a dead connection does.
 */
function startWorker(network, { version = 'v1', stores = new Map(), brokenStorage = false, precache = PRECACHE, revisions = {}, source } = {}) {
  const listeners = {};
  const fetched = [];
  const messages = [];
  let skippedWaiting = false;
  let claimed = false;
  let unregistered = false;

  const key = (request) => {
    const url = new URL(typeof request === 'string' ? request : request.url, ORIGIN);
    return url.pathname + url.search;
  };
  const storageError = () => {
    throw new DOMException('Quota exceeded', 'QuotaExceededError');
  };
  const caches = {
    open: async (name) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        match: async (request) => store.get(key(request))?.clone(),
        put: async (request, res) => {
          if (brokenStorage) storageError();
          // Like the real thing, done only once the whole body has arrived.
          const body = await res.arrayBuffer();
          store.set(key(request), response(body, { status: res.status }));
        },
        keys: async () => [...store.keys()].map((path) => new Request(new URL(path, ORIGIN))),
        delete: async (request) => store.delete(key(request)),
      };
    },
    match: async (request, { cacheName }) => {
      if (brokenStorage) storageError();
      return stores.get(cacheName)?.get(key(request))?.clone();
    },
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
  };

  const context = vm.createContext({
    URL,
    Request,
    Response,
    Promise,
    setTimeout,
    crypto: webcrypto,
    caches,
    fetch: async (request, init = {}) => {
      const req = typeof request === 'string' ? new Request(new URL(request, ORIGIN)) : request;
      fetched.push({ path: key(req), cache: init.cache ?? req.cache });
      return network(key(req), req);
    },
    self: {
      location: new URL(`${ORIGIN}/sw.js`),
      addEventListener: (type, listener) => void (listeners[type] = listener),
      skipWaiting: async () => void (skippedWaiting = true),
      registration: { unregister: async () => (unregistered = true) },
      clients: {
        claim: async () => void (claimed = true),
        matchAll: async () => [{ postMessage: (message) => messages.push(message) }],
      },
    },
  });
  // The worker builds relative Requests; resolve them against the site.
  context.Request = class extends Request {
    constructor(input, init) {
      super(typeof input === 'string' ? new URL(input, ORIGIN) : input, init);
    }
  };
  vm.runInContext(source ?? serviceWorkerSource({ urls: precache, version, revisions }), context);

  /** Dispatch a lifecycle event and wait for everything it asked to wait for. */
  const lifecycle = async (type) => {
    const pending = [];
    listeners[type]({ waitUntil: (promise) => pending.push(promise) });
    await Promise.all(pending);
  };

  /**
   * Dispatch a fetch event. `answer` is what the worker passed to
   * respondWith, or undefined when it left the request to the browser.
   */
  const dispatch = (path, init = {}) => {
    const { mode = 'navigate', ...rest } = init;
    const req = new Request(new URL(path, ORIGIN), rest);
    Object.defineProperty(req, 'mode', { value: mode });
    /** @type {Promise<Response> | undefined} */
    let answer;
    const pending = [];
    listeners.fetch({
      request: req,
      resultingClientId: rest.clientId ?? '',
      respondWith: (promise) => void (answer = promise),
      waitUntil: (promise) => pending.push(promise),
    });
    return { answer, pending };
  };

  /** The worker's response, once any background work it started is done. */
  const request = async (path, init) => {
    const { answer, pending } = dispatch(path, init);
    const res = await answer;
    await Promise.all(pending);
    return res;
  };

  /** Ask, as the page with this client id, how it was served. */
  const servedHow = (id) => {
    const replies = [];
    listeners.message({ data: { type: 'served-how' }, source: { id, postMessage: (message) => replies.push(message) } });
    return replies[0];
  };

  return {
    lifecycle,
    dispatch,
    servedHow,
    request,
    fetched,
    messages,
    stores,
    /** Paths saved in the cache of this version, or in the named cache. */
    saved: (name = version) => [...(stores.get(`chsmesh-offline-${name}`)?.keys() ?? [])],
    text: (path, name = version) => stores.get(`chsmesh-offline-${name}`).get(path).clone().text(),
    get skippedWaiting() {
      return skippedWaiting;
    },
    get claimed() {
      return claimed;
    },
    get unregistered() {
      return unregistered;
    },
    /** Whether the worker handles requests at all. */
    get handlesFetch() {
      return 'fetch' in listeners;
    },
  };
}

const online = (url) => response(`fresh ${url}`);
const offline = () => {
  throw new TypeError('Failed to fetch');
};

async function installed(network = online, options) {
  // Storage only breaks, where a test asks for that, once the worker is in.
  const worker = startWorker(online, { ...options, brokenStorage: false });
  await worker.lifecycle('install');
  await worker.lifecycle('activate');
  // Swap the network only after a successful install.
  const live = startWorker(network, { ...options, stores: worker.stores });
  return live;
}

test('should save every listed page and file at install, bypassing the HTTP cache for pages', async () => {
  const worker = startWorker(online);
  await worker.lifecycle('install');

  assert.deepEqual(worker.saved().sort(), [...PRECACHE].sort());
  assert.equal(worker.skippedWaiting, true);
  const cacheMode = Object.fromEntries(worker.fetched.map(({ path, cache }) => [path, cache]));
  assert.equal(cacheMode['/guides/initial-setup/'], 'reload', 'a page must not come from the one-hour HTTP cache');
  assert.equal(cacheMode['/_astro/site.abc123.css'], 'default', 'hashed files never change, so the HTTP cache is fine');
});

test('should fail the install when a listed file is missing, so the old worker stays', async () => {
  const worker = startWorker((url) => (url === '/guides/' ? response('gone', { status: 404 }) : online(url)));
  await assert.rejects(worker.lifecycle('install'), /\/guides\/ answered 404/);
  assert.equal(worker.skippedWaiting, false);
  assert.equal(worker.stores.has('chsmesh-offline-v1'), false, 'a half-filled cache must not be left behind');
});

test('should drop the caches of older versions on activate and tell open pages', async () => {
  const stores = new Map([
    ['chsmesh-offline-old', new Map()],
    ['chsmesh-offline-runtime', new Map()],
    ['someone-elses-cache', new Map()],
  ]);
  const worker = startWorker(online, { version: 'v2', stores });
  await worker.lifecycle('install');
  await worker.lifecycle('activate');

  assert.deepEqual([...stores.keys()].sort(), ['chsmesh-offline-runtime', 'chsmesh-offline-v2', 'someone-elses-cache']);
  assert.equal(worker.claimed, true);
  // Compared as JSON: the message object was made inside the worker's realm.
  assert.equal(JSON.stringify(worker.messages), '[{"type":"offline-ready"}]');
});

/** What the build would put in REVISIONS for a site where `body(url)` is each page's text. */
const revisionsOf = (body, urls = PRECACHE) =>
  Object.fromEntries(
    urls.filter((url) => !url.startsWith('/_astro/')).map((url) => [url, createHash('sha256').update(body(url)).digest('hex').slice(0, 16)])
  );

test('should download only the files that changed when a new version installs', async () => {
  const stores = new Map();
  const v1 = (url) => `fresh ${url}`;
  await installed(online, { stores, revisions: revisionsOf(v1) });

  const v2 = (url) => (url === '/guides/initial-setup/' ? 'edited guide' : v1(url));
  const second = startWorker((url) => response(v2(url)), { stores, version: 'v2', revisions: revisionsOf(v2) });
  await second.lifecycle('install');

  assert.deepEqual(second.fetched.map(({ path }) => path), ['/guides/initial-setup/']);
  assert.deepEqual(second.saved('v2').sort(), [...PRECACHE].sort(), 'the new cache is still complete');
  assert.equal(await second.text('/guides/initial-setup/', 'v2'), 'edited guide');
  assert.equal(await second.text('/guides/', 'v2'), 'fresh /guides/');
  assert.equal(await second.text('/_astro/site.abc123.css', 'v2'), 'fresh /_astro/site.abc123.css');
  // The first worker is still the one answering until the second activates.
  assert.equal(await stores.get('chsmesh-offline-v1').get('/guides/initial-setup/').clone().text(), 'fresh /guides/initial-setup/');
});

test('should not download again a page that a visit already refreshed', async () => {
  const stores = new Map();
  const v1 = (url) => `fresh ${url}`;
  const v2 = (url) => (url === '/guides/' ? 'edited list' : v1(url));
  // The deploy is live, but this browser still runs the first worker.
  const first = await installed((url) => response(v2(url)), { stores, revisions: revisionsOf(v1) });
  await first.request('/guides/');

  const second = startWorker((url) => response(v2(url)), { stores, version: 'v2', revisions: revisionsOf(v2) });
  await second.lifecycle('install');
  assert.deepEqual(second.fetched, []);
  assert.equal(await second.text('/guides/', 'v2'), 'edited list');
});

test('should download a saved copy again when it is not what the build has', async () => {
  const stores = new Map();
  // A worker from before revisions existed left these, and the site has
  // changed since: the names match but none of the pages do.
  await installed(online, { stores });
  const second = startWorker(online, { stores, version: 'v2', revisions: revisionsOf((url) => `other ${url}`) });
  await second.lifecycle('install');
  assert.deepEqual(
    second.fetched.map(({ path }) => path).sort(),
    PRECACHE.filter((url) => !url.startsWith('/_astro/')).sort()
  );
});

test('should download everything when the saved copies cannot be read', async () => {
  const stores = new Map();
  await installed(online, { stores, revisions: revisionsOf((url) => `fresh ${url}`) });
  const second = startWorker(online, { stores, version: 'v2', revisions: revisionsOf((url) => `fresh ${url}`), brokenStorage: true });
  // Saving fails too in this fake, which fails the install as it always did
  // and leaves the first worker in place. The point is that reading the old
  // copies failed quietly and the network was asked instead.
  await assert.rejects(second.lifecycle('install'), /Quota exceeded/);
  assert.equal(second.fetched.length, PRECACHE.length);
});

test("should keep the last version's hashed files for a tab that still shows an old page", async () => {
  const stores = new Map();
  const pages = PRECACHE.filter((url) => !url.startsWith('/_astro/'));
  await installed(online, { stores });

  const second = await installed(offline, { stores, version: 'v2', precache: [...pages, '/_astro/site.def456.css'] });
  assert.equal(stores.has('chsmesh-offline-v1'), false);
  // The old tab asks for its stylesheet after the server has stopped serving it.
  const res = await second.request('/_astro/site.abc123.css', { mode: 'no-cors' });
  assert.equal(await res.text(), 'fresh /_astro/site.abc123.css');

  await installed(offline, { stores, version: 'v3', precache: [...pages, '/_astro/site.ghi789.css'] });
  assert.deepEqual([...stores.get('chsmesh-offline-runtime').keys()], ['/_astro/site.def456.css'], 'only one version back is kept');
});

test('should delete what was saved and unregister when the retired worker takes over', async () => {
  const stores = new Map([['someone-elses-cache', new Map()]]);
  const first = await installed(online, { stores });
  await first.request('/meetups/some-meetup/');
  assert.equal(stores.size, 3);

  const retired = startWorker(offline, { stores, source: retiredServiceWorkerSource() });
  await retired.lifecycle('install');
  await retired.lifecycle('activate');

  assert.equal(retired.skippedWaiting, true);
  assert.equal(retired.unregistered, true);
  assert.deepEqual([...stores.keys()], ['someone-elses-cache']);
  assert.equal(retired.handlesFetch, false, 'every request must go straight to the network');
});

test('should serve a page from the network when online and refresh the saved copy', async () => {
  const worker = await installed((url) => response(`updated ${url}`));
  const res = await worker.request('/guides/initial-setup/');

  assert.equal(await res.text(), 'updated /guides/initial-setup/');
  assert.equal(await worker.text('/guides/initial-setup/'), 'updated /guides/initial-setup/');
  // Revalidated with the server, so a copy from the one-hour HTTP cache
  // cannot replace a newer one saved at install.
  assert.equal(worker.fetched.at(-1).cache, 'no-cache');
});

test('should serve the saved page when the network is down', async () => {
  const worker = await installed(offline);
  const res = await worker.request('/guides/initial-setup/');
  assert.equal(await res.text(), 'fresh /guides/initial-setup/');
});

test('should find the saved page for a slashless or query-string URL', async () => {
  const worker = await installed(offline);
  assert.equal(await (await worker.request('/guides/initial-setup')).text(), 'fresh /guides/initial-setup/');
  assert.equal(await (await worker.request('/guides/?utm_source=x')).text(), 'fresh /guides/');
});

test('should show the offline page for a page that was never saved', async () => {
  const worker = await installed(offline);
  const res = await worker.request('/meetups/some-meetup/');
  assert.equal(await res.text(), 'fresh /offline/');
});

test('should prefer the saved page over a server error', async () => {
  const worker = await installed(() => response('bad gateway', { status: 502 }));
  const res = await worker.request('/guides/');
  assert.equal(await res.text(), 'fresh /guides/');
  assert.equal(await worker.text('/guides/'), 'fresh /guides/', 'an error must not replace the saved copy');
});

test('should pass a 404 through and not save it', async () => {
  const worker = await installed(() => response('not found', { status: 404 }));
  const res = await worker.request('/no-such-page/');
  assert.equal(res.status, 404);
  assert.deepEqual(worker.saved('runtime'), []);
});

test('should not save a redirect in place of a page', async () => {
  const worker = await installed(() => response('', { type: 'opaqueredirect', status: 200 }));
  await worker.request('/about');
  assert.deepEqual(worker.saved('runtime'), []);
});

test('should answer from the saved copy when the network hangs', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const worker = await installed(() => new Promise(() => {}));
  // The request never settles, as on a phone with signal but no connection.
  const { answer } = worker.dispatch('/guides/');
  // Let the worker reach its timer, then run the clock past the timeout.
  await new Promise(setImmediate);
  t.mock.timers.tick(3000);
  assert.equal(await (await answer).text(), 'fresh /guides/');
});

test('should show the offline page when the network hangs on a page that was never saved', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const worker = await installed(() => new Promise(() => {}));
  const { answer } = worker.dispatch('/meetups/some-meetup/');
  await new Promise(setImmediate);

  // Slow is not offline: nothing is saved to show instead, so wait longer.
  t.mock.timers.tick(3000);
  let settled = false;
  answer.then(() => (settled = true));
  await new Promise(setImmediate);
  assert.equal(settled, false);

  t.mock.timers.tick(7000);
  assert.equal(await (await answer).text(), 'fresh /offline/');
});

test('should tell the page when it was given a saved copy or the offline page', async () => {
  const down = await installed(offline);
  await down.request('/guides/', { clientId: 'a' });
  await down.request('/meetups/some-meetup/', { clientId: 'b' });
  const first = down.servedHow('a');
  assert.equal(first.type, 'served');
  assert.equal(first.fallback, 'saved');
  assert.equal(down.servedHow('b').fallback, 'offline-page');
  // Told once: a later page in the same tab starts clean.
  assert.equal(down.servedHow('a').fallback, null);

  const failing = await installed(() => response('oops', { status: 503 }));
  await failing.request('/guides/', { clientId: 'c' });
  assert.equal(failing.servedHow('c').fallback, 'saved');

  const up = await installed();
  await up.request('/guides/', { clientId: 'd' });
  assert.equal(up.servedHow('d').fallback, null);
});

test('should answer before the page has finished saving', async () => {
  let finishBody;
  const worker = await installed(
    () =>
      response(new ReadableStream({ start: (controller) => (finishBody = () => controller.close()) }))
  );
  const { answer, pending } = worker.dispatch('/guides/');
  const res = await answer;
  assert.equal(res.status, 200, 'the response must not wait for its own body to be stored');
  finishBody();
  await Promise.all(pending);
});

test('should still answer from the network when nothing can be saved or read', async () => {
  const worker = await installed((url) => response(`updated ${url}`), { brokenStorage: true });

  assert.equal(await (await worker.request('/meetups/some-meetup/')).text(), 'updated /meetups/some-meetup/');
  assert.equal(await (await worker.request('/guides/')).text(), 'updated /guides/');
  assert.equal(await (await worker.request('/_astro/other.999.js', { mode: 'no-cors' })).text(), 'updated /_astro/other.999.js');
  assert.equal(await (await worker.request('/downloads/a.pdf')).text(), 'updated /downloads/a.pdf');
});

test('should keep a visited page and a downloaded PDF when a new version takes over', async () => {
  const stores = new Map();
  const first = await installed(online, { stores });
  await first.request('/meetups/some-meetup/');
  await first.request('/downloads/chsmesh-field-handbook.pdf');
  assert.deepEqual(first.saved('runtime').sort(), ['/downloads/chsmesh-field-handbook.pdf', '/meetups/some-meetup/']);

  const second = await installed(offline, { stores, version: 'v2' });
  assert.equal(stores.has('chsmesh-offline-v1'), false);
  assert.equal(await (await second.request('/meetups/some-meetup/')).text(), 'fresh /meetups/some-meetup/');
  assert.equal(await (await second.request('/downloads/chsmesh-field-handbook.pdf')).text(), 'fresh /downloads/chsmesh-field-handbook.pdf');
});

test('should drop the hashed files no saved page uses when a new version takes over', async () => {
  const stores = new Map();
  const site = (url) => {
    if (url === '/meetups/some-meetup/') return response('<script src="/_astro/meetup.111.js"></script><img src="/_astro/photo.222.jpg">');
    if (url === '/_astro/meetup.111.js') return response('import"./chunk.333.js";');
    return online(url);
  };
  const first = await installed(site, { stores });
  await first.request('/meetups/some-meetup/');
  for (const file of ['meetup.111.js', 'chunk.333.js', 'photo.222.jpg', 'cms.444.js', 'old-status.555.css']) {
    await first.request(`/_astro/${file}`, { mode: 'no-cors' });
  }
  await first.request('/downloads/chsmesh-field-handbook.pdf');

  await installed(offline, { stores, version: 'v2' });
  assert.deepEqual([...stores.get('chsmesh-offline-runtime').keys()].sort(), [
    // Imported by meetup.111.js and named nowhere in the page.
    '/_astro/chunk.333.js',
    '/_astro/meetup.111.js',
    '/_astro/photo.222.jpg',
    '/downloads/chsmesh-field-handbook.pdf',
    '/meetups/some-meetup/',
  ]);
});

test('should keep a photo that a page saved at install shows', async () => {
  const stores = new Map();
  const site = (url) => (url === '/' ? response('<img src="/_astro/build.666.jpg">') : online(url));
  const first = await installed(site, { stores });
  await first.request('/_astro/build.666.jpg', { mode: 'no-cors' });

  const second = startWorker(site, { stores, version: 'v2' });
  await second.lifecycle('install');
  await second.lifecycle('activate');
  assert.deepEqual([...stores.get('chsmesh-offline-runtime').keys()], ['/_astro/build.666.jpg']);
});

test('should treat a saved page as a page even when its address looks like a file', async () => {
  const stores = new Map();
  const first = await installed(online, { stores });
  await first.request('/guides/firmware-2.5/');

  const later = startWorker(offline, { stores });
  assert.equal(await (await later.request('/guides/firmware-2.5')).text(), 'fresh /guides/firmware-2.5/');
});

test('should serve hashed files from the cache without asking the network', async () => {
  const worker = await installed(offline);
  const res = await worker.request('/_astro/site.abc123.css', { mode: 'no-cors' });
  assert.equal(await res.text(), 'fresh /_astro/site.abc123.css');
  assert.equal(worker.fetched.length, 0);
});

test('should save other site files as they are fetched and fall back to them offline', async () => {
  const stores = new Map();
  const first = await installed(online, { stores });
  await first.request('/downloads/chsmesh-field-handbook.pdf');

  const later = startWorker(offline, { stores });
  const res = await later.request('/downloads/chsmesh-field-handbook.pdf');
  assert.equal(await res.text(), 'fresh /downloads/chsmesh-field-handbook.pdf');
});

test('should fail a file download that was never saved rather than hand over the offline page', async () => {
  const worker = await installed(offline);
  await assert.rejects(worker.request('/downloads/chsmesh-guide-initial-setup.pdf'), /Failed to fetch/);
});

test('should leave the API, the CMS, other origins, writes and range requests to the browser', async () => {
  const worker = await installed(online);

  assert.equal(await worker.request('/api/status/summary', { mode: 'cors' }), undefined);
  assert.equal(await worker.request('/admin/'), undefined);
  assert.equal(await worker.request('https://stats.sendtrl.com/s.js', { mode: 'no-cors' }), undefined);
  assert.equal(await worker.request('/api/submit/guide', { method: 'POST', mode: 'cors' }), undefined);
  assert.equal(await worker.request('/downloads/x.pdf', { headers: { range: 'bytes=0-99' } }), undefined);
  assert.equal(worker.fetched.length, 0);
});
