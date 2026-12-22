// Browser side of offline reading: registers the service worker (dist/sw.js,
// written by src/integrations/offline.ts) and drives the three bits of UI in
// Layout.astro and OfflineIndicator.astro:
//
//   [data-offline-indicator]  shown once this page is saved on the device
//   [data-offline-banner]     shown while the browser reports no connection
//   [data-fallback-banner]    shown when the device is online but the worker
//                             had to answer with a saved copy or the offline page
//
// All three start `hidden`, so a browser without service workers shows none of them.

import {
  CACHE_PREFIX,
  LIVE_ONLY_PAGES,
  SERVICE_WORKER_PATH,
  isWorkerMessage,
  type PageMessage,
  type ServedFallback,
} from '../utils/offlineContract.ts';
import type { PageWindow } from './dom.ts';

/**
 * The markup this script drives, all rendered `hidden`. Each fallback banner
 * holds one `[data-fallback="<kind>"]` text per SERVED_FALLBACKS kind.
 * test/build/client-markup.test.mjs checks the built pages carry them.
 */
export const OFFLINE_UI = {
  indicator: '[data-offline-indicator]',
  banner: '[data-offline-banner]',
  fallbackBanner: '[data-fallback-banner]',
  fallbackText: '[data-fallback]',
} as const;

const show = (doc: Document, selector: string, visible: boolean) => {
  for (const element of doc.querySelectorAll<HTMLElement>(selector)) element.hidden = !visible;
};

/** Same key the worker saves a page under: no query string, trailing slash. */
export const pageKey = (pathname: string): string => (pathname.endsWith('/') ? pathname : `${pathname}/`);

/**
 * Whether a saved copy of the page at `pathname` is worth having offline. The
 * worker still keeps a copy of a live-only page a visitor has opened, but it
 * does not get the "available offline" badge.
 */
export const isReadableOffline = (pathname: string): boolean => !LIVE_ONLY_PAGES.some((prefix) => pageKey(pathname).startsWith(prefix));

/**
 * The site was slow or failing and the worker answered from the cache. Offline
 * the other banner already says why; this one is for a device that is online.
 */
function showFallback(fallback: ServedFallback | null, win: Window) {
  if (!fallback || win.navigator.onLine === false) return;
  for (const banner of win.document.querySelectorAll<HTMLElement>(OFFLINE_UI.fallbackBanner)) {
    for (const text of banner.querySelectorAll<HTMLElement>(OFFLINE_UI.fallbackText)) text.hidden = text.dataset.fallback !== fallback;
    banner.querySelector('button')?.addEventListener('click', () => win.location.reload());
    banner.hidden = false;
  }
}

async function updateIndicator(win: Window) {
  try {
    const { pathname } = win.location;
    if (!isReadableOffline(pathname)) return;
    // A saved copy only opens offline if a worker is there to serve it.
    const registration = await win.navigator.serviceWorker.getRegistration();
    const saved = registration?.active && (await win.caches.match(pageKey(pathname)));
    show(win.document, OFFLINE_UI.indicator, Boolean(saved));
  } catch {
    // Storage can be blocked (private windows); the page works without it.
  }
}

/**
 * `enabled` is false under `astro dev`, which has no sw.js. A worker left over
 * from a production preview on the same localhost port is removed there, with
 * what it saved, so it cannot serve stale files. The same switch takes the
 * worker off visitors' devices if offline reading is ever removed; see
 * `retired` in src/integrations/offline.ts for the other half.
 */
export function setUpOffline({ enabled, win = window }: { enabled: boolean; win?: PageWindow }) {
  const { navigator, caches } = win;
  const updateBanner = () => show(win.document, OFFLINE_UI.banner, navigator.onLine === false);
  win.addEventListener('online', updateBanner);
  win.addEventListener('offline', updateBanner);
  updateBanner();

  if (!('serviceWorker' in navigator)) return;
  if (!enabled) {
    navigator.serviceWorker
      .getRegistrations()
      .then((registrations) => Promise.all(registrations.map((registration) => registration.unregister())))
      .then(() => caches.keys())
      .then((names) => Promise.all(names.filter((name) => name.startsWith(CACHE_PREFIX)).map((name) => caches.delete(name))))
      // The old worker may then go on serving stale pages, so say why.
      .catch((error: unknown) => win.console.warn('Could not remove the old service worker and its saved files', error));
    return;
  }

  // The worker posts this once a new version has saved everything.
  navigator.serviceWorker.addEventListener('message', (event) => {
    const data: unknown = event.data;
    if (!isWorkerMessage(data)) return;
    if (data.type === 'offline-ready') updateIndicator(win);
    else showFallback(data.fallback, win);
  });
  // Ask the worker that served this page whether it had to use the cache.
  navigator.serviceWorker.controller?.postMessage({ type: 'served-how' } satisfies PageMessage);
  // Without a worker the page still works; it just cannot be read offline.
  navigator.serviceWorker
    .register(SERVICE_WORKER_PATH)
    .catch((error: unknown) => win.console.warn('Offline reading unavailable: the service worker did not register', error));
  updateIndicator(win);
}
