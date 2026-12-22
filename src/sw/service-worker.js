// Service worker for offline reading. This file is a template, not served as
// is: the build (src/integrations/offline.ts) writes dist/sw.js as five
// injected constants followed by this text:
//
//   VERSION      fingerprint of everything in PRECACHE; a deploy that changes
//                any of it produces a different sw.js, which is what makes
//                browsers install the new worker
//   PRECACHE     URLs saved at install: the guides and core pages, plus the
//                CSS, scripts and images they use
//   OFFLINE_URL  the page shown for a page that was never saved
//   REVISIONS    for each PRECACHE URL whose name is not a content hash, the
//                start of the SHA-256 of its bytes. A new version downloads
//                only the files it does not already hold (see install).
//   CACHE_PREFIX the start of every cache name, shared with the page
//                (src/utils/offlineContract.ts)
//
// Strategy:
//   pages             network first, so an update shows as soon as it is
//                     published; the saved copy when the network fails, answers
//                     5xx, or takes longer than SAVED_TIMEOUT_MS
//   /_astro/ files    cache first; their names are content hashes
//   other site files  network first, saved copy as the fallback
//   /api/, /admin/    never touched: live data and the CMS
//
// Two caches:
//   chsmesh-offline-<VERSION>  exactly PRECACHE. The next version builds its
//                              own, copying what has not changed, and then
//                              deletes this one.
//   chsmesh-offline-runtime    everything else a visitor has opened: other
//                              pages, downloaded PDFs. Kept across versions,
//                              or every deploy would take them off the device.
//                              Only its hashed files that no saved page uses
//                              any more are dropped (pruneRuntime). The
//                              previous version's hashed files spend one
//                              version here (keepHashedFiles).
//
// Saving is always best effort. A full disk or blocked storage must never
// turn an answer the network gave into an error.
//
// A classic script with no imports, so every browser that has service workers
// can run it. test/site/service-worker.test.mjs runs it against fakes.

const CACHE = CACHE_PREFIX + VERSION;
const RUNTIME_CACHE = CACHE_PREFIX + 'runtime';
const PRECACHED = new Set(PRECACHE);
const BYPASS = ['/api/', '/admin/'];
// A phone with bars but no working connection never fails a request, it just
// waits. Past this, a saved page is shown while the request carries on and
// refreshes the saved copy if it ever completes.
const SAVED_TIMEOUT_MS = 3000;
// With nothing saved the only alternative is the offline page, which is the
// wrong answer on a connection that is merely slow. Wait much longer for it.
const UNSAVED_TIMEOUT_MS = 10000;

/** @typedef {import('../utils/offlineContract.ts').WorkerMessage} WorkerMessage What the worker posts to a page. */
/** @typedef {import('../utils/offlineContract.ts').PageMessage} PageMessage What a page posts to the worker. */
/** @typedef {import('../utils/offlineContract.ts').ServedFallback} Fallback How a navigation was answered from the cache. */

/** @type {Map<string, Fallback>} Client id -> how its navigation was answered from the cache. */
const servedFallback = new Map();

/**
 * Pages are directories ("/guides/x/"); anything with an extension is a file.
 *
 * @param {string} pathname
 */
const looksLikeFile = (pathname) => /\.[a-z0-9]+$/i.test(pathname);

/**
 * Cache key of a page: no query string, and the slash nginx would redirect to.
 *
 * @param {string} pathname
 */
const pageKey = (pathname) => (pathname.endsWith('/') ? pathname : pathname + '/');

/**
 * Cache key of anything else: the path, with its query string.
 *
 * @param {URL} url
 */
const fileKey = (url) => url.pathname + url.search;

/** @param {Response} response */
const cacheable = (response) => response.ok && response.type === 'basic' && !response.redirected;

/**
 * @template T
 * @param {number} ms
 * @param {T} [value]
 * @returns {Promise<T | undefined>}
 */
const after = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));

/**
 * The saved copy under `key`, or undefined - also when storage is unusable.
 *
 * @param {string} key
 */
async function matchSaved(key) {
  try {
    return (await caches.match(key, { cacheName: CACHE })) || (await caches.match(key, { cacheName: RUNTIME_CACHE }));
  } catch {
    return undefined;
  }
}

/**
 * Save a copy of `response` under `key` without holding the response back:
 * the write finishes in the background, and a failure is dropped.
 *
 * @param {FetchEvent} event
 * @param {string} key
 * @param {Response} response
 */
function save(event, key, response) {
  if (!cacheable(response)) return;
  const copy = response.clone();
  event.waitUntil(
    caches
      .open(PRECACHED.has(key) ? CACHE : RUNTIME_CACHE)
      .then((cache) => cache.put(key, copy))
      .catch(() => {})
  );
}

/** @param {Request} request */
const pathOf = (request) => new URL(request.url).pathname;

/**
 * The text of every page saved in `cache`.
 *
 * @param {Cache} cache
 * @returns {Promise<string[]>}
 */
async function savedPageTexts(cache) {
  const pages = (await cache.keys()).filter((request) => pathOf(request).endsWith('/'));
  const responses = await Promise.all(pages.map((request) => cache.match(request)));
  return Promise.all(responses.flatMap((response) => (response ? [response.text()] : [])));
}

/**
 * Drop the hashed /_astro/ files in the runtime cache that nothing saved
 * uses any more. Their names change with their content, so each deploy
 * strands the old ones, and the CMS bundle (1.9 MB a release) is stranded
 * from the start: /admin/ is never saved, so no saved page names it. Left
 * alone they pile up until the browser clears the whole site's storage,
 * saved guides included.
 *
 * A file is in use when a saved page names it, or a script or stylesheet
 * that is itself in use does. Pages, PDFs and other unhashed files stay.
 */
async function pruneRuntime() {
  try {
    const runtime = await caches.open(RUNTIME_CACHE);
    const hashed = (await runtime.keys()).filter((request) => pathOf(request).startsWith('/_astro/'));
    if (hashed.length === 0) return;

    // Texts still to search for file names: the saved pages first, then each
    // script or stylesheet found to be in use.
    const queue = [...(await savedPageTexts(runtime)), ...(await savedPageTexts(await caches.open(CACHE)))];
    /** @type {Set<Request>} */
    const inUse = new Set();
    for (let text = queue.pop(); text !== undefined; text = queue.pop()) {
      for (const request of hashed) {
        const pathname = pathOf(request);
        if (inUse.has(request) || !text.includes(pathname.slice(pathname.lastIndexOf('/') + 1))) continue;
        inUse.add(request);
        if (!/\.(?:js|css)$/.test(pathname)) continue;
        const response = await runtime.match(request);
        if (response) queue.push(await response.text());
      }
    }
    await Promise.all(hashed.filter((request) => !inUse.has(request)).map((request) => runtime.delete(request)));
  } catch {
    // Best effort: the files are only taking up room.
  }
}

/** @param {ArrayBuffer} buffer */
const hex = (buffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('');

/**
 * Whether `response` holds exactly the bytes the build has for `url`.
 *
 * @param {string} url
 * @param {Response} response
 */
async function unchanged(url, response) {
  if (!response.ok) return false;
  // The name of a hashed file says what is in it.
  if (url.startsWith('/_astro/')) return true;
  const revision = REVISIONS[url];
  if (!revision) return false;
  const digest = await crypto.subtle.digest('SHA-256', await response.clone().arrayBuffer());
  return hex(digest).startsWith(revision);
}

/**
 * A copy of `url` that an earlier version (or a visit) already saved and that
 * still matches this build, or undefined. Any failure means "download it".
 *
 * @param {string} url
 * @param {string[]} cacheNames
 */
async function alreadySaved(url, cacheNames) {
  for (const name of cacheNames) {
    try {
      const response = await caches.match(url, { cacheName: name });
      if (response && (await unchanged(url, response))) return response;
    } catch {
      // Unreadable storage, or no crypto: fall through to the network.
    }
  }
  return undefined;
}

/**
 * Copy the hashed files of the caches about to be deleted into the runtime
 * cache. A tab still showing a page from before the deploy may yet ask for
 * them (a lazy image, a script chunk), and the server no longer has them.
 * pruneRuntime drops them at the next version, unless a saved page uses them.
 *
 * @param {string[]} oldNames
 */
async function keepHashedFiles(oldNames) {
  try {
    const runtime = await caches.open(RUNTIME_CACHE);
    for (const name of oldNames) {
      const old = await caches.open(name);
      for (const request of await old.keys()) {
        const key = fileKey(new URL(request.url));
        if (!key.startsWith('/_astro/') || PRECACHED.has(key)) continue;
        const response = await old.match(request);
        if (response) await runtime.put(key, response);
      }
    }
  } catch {
    // Best effort: an old tab falls back to asking the server.
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(CACHE);
        const others = (await caches.keys()).filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE);
        await Promise.all(
          PRECACHE.map(async (url) => {
            // Most deploys change a page or two. Everything else is copied
            // from what is already on the device instead of downloaded again.
            const copy = await alreadySaved(url, others);
            if (copy) return cache.put(url, copy);
            // Pages are served with a one-hour HTTP cache; skip it so the copy
            // saved here is the one this worker's VERSION describes.
            const request = new Request(url, { cache: url.startsWith('/_astro/') ? 'default' : 'reload' });
            const response = await fetch(request);
            if (!cacheable(response)) throw new Error(`precache: ${url} answered ${response.status}`);
            await cache.put(url, response);
          })
        );
      } catch (error) {
        // Leave no half-filled cache behind for a worker that never activates.
        await caches.delete(CACHE).catch(() => {});
        throw error;
      }
      // Pages are network first, so a new worker can take over open tabs
      // without them seeing a mix of old and new files.
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const old = (await caches.keys()).filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE && name !== RUNTIME_CACHE);
      // Before the old files move in, clear out the ones from a version ago.
      await pruneRuntime();
      await keepHashedFiles(old);
      await Promise.all(old.map((name) => caches.delete(name)));
      await self.clients.claim();
      // Lets open pages show their "available offline" indicator
      // (src/client/offlineUi.ts) without a reload.
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clients) client.postMessage(/** @satisfies {WorkerMessage} */ ({ type: 'offline-ready' }));
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (BYPASS.some((prefix) => url.pathname.startsWith(prefix))) return;
  // Partial responses cannot be stored, and a saved full response is the
  // wrong answer to a range request.
  if (request.headers.has('range')) return;

  let answer;
  if (request.mode === 'navigate') answer = servePage(event, url);
  else if (url.pathname.startsWith('/_astro/')) answer = cacheFirst(event, fileKey(url));
  else answer = networkFirst(event, fileKey(url));
  event.respondWith(answer);
});

/**
 * Answer a page navigation: the network, unless it is too slow or failing and
 * there is a saved copy (or, for a page never saved, the offline page).
 *
 * @param {FetchEvent} event
 * @param {URL} url
 * @returns {Promise<Response>}
 */
async function servePage(event, url) {
  const key = pageKey(url.pathname);
  const cached = await matchSaved(key);
  // A link to a file, such as a PDF download. Offline it must fail rather
  // than hand over the offline page under the file's name. A saved page wins
  // over the look of the URL: "/guides/setup.md" and "/guides/firmware-2.5"
  // are pages.
  if (!cached && looksLikeFile(url.pathname)) return networkFirst(event, fileKey(url));

  // `no-cache` revalidates with the server instead of trusting the one-hour
  // HTTP cache, which could hand back a page older than the saved copy and
  // then overwrite it.
  const network = fetch(event.request, { cache: 'no-cache' }).then((response) => {
    save(event, key, response);
    return response;
  });
  // The request carries on after a timeout has answered, to refresh the copy.
  event.waitUntil(network.catch(() => {}));

  // What the page is told it got, if it asks (see the message listener).
  const note = (/** @type {Fallback} */ kind) => {
    const id = event.resultingClientId;
    if (!id) return;
    servedFallback.set(id, kind);
    // The page asks once, as it loads. Do not let unasked notes pile up.
    if (servedFallback.size > 50) servedFallback.delete(/** @type {string} */ (servedFallback.keys().next().value));
  };
  const fallback = async () => {
    note(cached ? 'saved' : 'offline-page');
    return cached || (await matchSaved(OFFLINE_URL)) || Response.error();
  };
  try {
    const response = await Promise.race([network, after(cached ? SAVED_TIMEOUT_MS : UNSAVED_TIMEOUT_MS)]);
    if (!response) return await fallback();
    // A server error is no better than no answer when a good copy is saved.
    if (response.status >= 500 && cached) return await fallback();
    return response;
  } catch {
    return fallback();
  }
}

// A page asks how it was served, so it can say "this is a saved copy" when the
// device is online but the site was slow or failing (src/client/offlineUi.ts).
// Best effort: the browser may stop the worker between the two, and then the
// page simply shows nothing.
self.addEventListener('message', (event) => {
  if (/** @type {PageMessage | undefined} */ (event.data)?.type !== 'served-how' || !event.source) return;
  // Only a page (a Client) sends this. Anything else has no id, and gets null.
  const fallback = servedFallback.get(/** @type {Client} */ (event.source).id) ?? null;
  servedFallback.delete(/** @type {Client} */ (event.source).id);
  event.source.postMessage(/** @satisfies {WorkerMessage} */ ({ type: 'served', fallback }));
});

/**
 * @param {FetchEvent} event
 * @param {string} key
 * @returns {Promise<Response>}
 */
async function cacheFirst(event, key) {
  const cached = await matchSaved(key);
  if (cached) return cached;
  const response = await fetch(event.request);
  save(event, key, response);
  return response;
}

/**
 * @param {FetchEvent} event
 * @param {string} key
 * @returns {Promise<Response>}
 */
async function networkFirst(event, key) {
  try {
    const response = await fetch(event.request);
    save(event, key, response);
    return response;
  } catch (error) {
    const cached = await matchSaved(key);
    if (cached) return cached;
    throw error;
  }
}
