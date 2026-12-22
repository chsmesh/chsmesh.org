/**
 * What the page and the service worker must agree on. src/client/offlineUi.ts
 * imports these; src/integrations/offline.ts imports them too and writes
 * CACHE_PREFIX in front of the worker (src/sw/service-worker.js and the
 * retired worker), which cannot import anything at run time. The worker
 * names the message types below in JSDoc, so `tsc -p src/sw` checks what it
 * posts against them.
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

/** How the worker answered a navigation from the cache, when it had to. */
export const SERVED_FALLBACKS = ['saved', 'offline-page'] as const;
export type ServedFallback = (typeof SERVED_FALLBACKS)[number];

/**
 * What the worker posts to a page: `offline-ready` once a new version has
 * saved everything, and `served` in answer to the page's `served-how`.
 */
export type WorkerMessage = { type: 'offline-ready' } | { type: 'served'; fallback: ServedFallback | null };

/** What the page posts to the worker, to ask how it was served. */
export type PageMessage = { type: 'served-how' };

const FALLBACKS: readonly unknown[] = [...SERVED_FALLBACKS, null];

/** Whether `data`, from a `message` event, is one of the worker's messages. */
export function isWorkerMessage(data: unknown): data is WorkerMessage {
  if (typeof data !== 'object' || data === null) return false;
  const { type, fallback } = data as { type?: unknown; fallback?: unknown };
  return type === 'offline-ready' || (type === 'served' && FALLBACKS.includes(fallback));
}
