/**
 * What the page and the service worker must agree on. src/client/offlineUi.ts
 * imports these; src/integrations/offline.ts imports them too and writes
 * CACHE_PREFIX in front of the worker (src/sw/service-worker.js and the
 * retired worker), which cannot import anything.
 */

/** Where the build writes the worker, and the URL the page registers. */
export const SERVICE_WORKER_PATH = '/sw.js';

/** Every cache the worker makes starts with this. */
export const CACHE_PREFIX = 'chsmesh-offline-';

/**
 * Pages that are only a frame around live data. The build does not save them
 * at install, and the page does not give a visited copy the "available
 * offline" badge, since it has nothing to read offline.
 */
export const LIVE_ONLY_PAGES = ['/status/'];
