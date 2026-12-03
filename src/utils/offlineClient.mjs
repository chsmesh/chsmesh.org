// Browser side of offline reading: registers the service worker (dist/sw.js,
// written by src/integrations/offline.mjs) and drives the two bits of UI in
// Layout.astro and OfflineIndicator.astro:
//
//   [data-offline-indicator]  shown once this page is saved on the device
//   [data-offline-banner]     shown while the browser reports no connection
//
// Both start `hidden`, so a browser without service workers shows neither.

const show = (selector, visible) => {
  for (const element of document.querySelectorAll(selector)) element.hidden = !visible;
};

/** Every cache the worker makes starts with this (src/sw/service-worker.js). */
const CACHE_PREFIX = 'chsmesh-offline-';

/** Same key the worker saves a page under: no query string, trailing slash. */
export const pageKey = (pathname) => (pathname.endsWith('/') ? pathname : `${pathname}/`);

async function updateIndicator() {
  try {
    // A saved copy only opens offline if a worker is there to serve it.
    const registration = await navigator.serviceWorker.getRegistration();
    const saved = registration?.active && (await caches.match(pageKey(location.pathname)));
    show('[data-offline-indicator]', Boolean(saved));
  } catch {
    // Storage can be blocked (private windows); the page works without it.
  }
}

/**
 * @param {{ enabled: boolean }} options `enabled` is false under `astro dev`,
 *   which has no sw.js. A worker left over from a production preview on the
 *   same localhost port is removed there, with what it saved, so it cannot
 *   serve stale files. The same switch takes the worker off visitors' devices
 *   if offline reading is ever removed; see `retired` in
 *   src/integrations/offline.mjs for the other half.
 */
export function setUpOffline({ enabled }) {
  const updateBanner = () => show('[data-offline-banner]', navigator.onLine === false);
  window.addEventListener('online', updateBanner);
  window.addEventListener('offline', updateBanner);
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
    if (event.data?.type === 'offline-ready') updateIndicator();
  });
  navigator.serviceWorker.register('/sw.js').catch(() => {});
  updateIndicator();
}
