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

const show = (doc: Document, selector: string, visible: boolean) => {
  for (const element of doc.querySelectorAll<HTMLElement>(selector)) element.hidden = !visible;
};

/** Every cache the worker makes starts with this (src/sw/service-worker.js). */
const CACHE_PREFIX = 'chsmesh-offline-';

/** Same key the worker saves a page under: no query string, trailing slash. */
export const pageKey = (pathname: string): string => (pathname.endsWith('/') ? pathname : `${pathname}/`);

// Pages that are only a frame around live data. The worker still keeps a copy
// of one a visitor has opened, but that copy has nothing to read offline, so
// it does not get the "available offline" badge. Keep in step with the live
// pages in NOT_PRECACHED (src/integrations/offline.ts).
const LIVE_ONLY = ['/status/'];

/** Whether a saved copy of the page at `pathname` is worth having offline. */
export const readableOffline = (pathname: string): boolean => !LIVE_ONLY.some((prefix) => pageKey(pathname).startsWith(prefix));

/**
 * The site was slow or failing and the worker answered from the cache. Offline
 * the other banner already says why; this one is for a device that is online.
 */
export function showFallback(fallback: 'saved' | 'offline-page' | null | undefined, win: Window = window) {
  if (!fallback || win.navigator.onLine === false) return;
  for (const banner of win.document.querySelectorAll<HTMLElement>('[data-fallback-banner]')) {
    for (const text of banner.querySelectorAll<HTMLElement>('[data-fallback]')) text.hidden = text.dataset.fallback !== fallback;
    banner.querySelector('button')?.addEventListener('click', () => win.location.reload());
    banner.hidden = false;
  }
}

async function updateIndicator(win: Window) {
  try {
    const { pathname } = win.location;
    if (!readableOffline(pathname)) return;
    // A saved copy only opens offline if a worker is there to serve it.
    const registration = await win.navigator.serviceWorker.getRegistration();
    const saved = registration?.active && (await win.caches.match(pageKey(pathname)));
    show(win.document, '[data-offline-indicator]', Boolean(saved));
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
export function setUpOffline({ enabled, win = window }: { enabled: boolean; win?: Window }) {
  const { navigator, caches } = win;
  const updateBanner = () => show(win.document, '[data-offline-banner]', navigator.onLine === false);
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
      .catch(() => {});
    return;
  }

  // The worker posts this once a new version has saved everything.
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data?.type === 'offline-ready') updateIndicator(win);
    if (event.data?.type === 'served') showFallback(event.data.fallback, win);
  });
  // Ask the worker that served this page whether it had to use the cache.
  navigator.serviceWorker.controller?.postMessage({ type: 'served-how' });
  navigator.serviceWorker.register('/sw.js').catch(() => {});
  updateIndicator(win);
}
