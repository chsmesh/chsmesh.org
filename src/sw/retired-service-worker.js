// The service worker to ship if offline reading is ever removed. The build
// writes this as dist/sw.js when astro.config.mjs has `offline({ retired:
// true })` (see src/integrations/offline.ts), with CACHE_PREFIX
// (src/utils/offlineContract.ts) written in front of it.
//
// A worker that is already on a visitor's device keeps serving its saved
// pages until it is replaced: deleting sw.js from the site does not remove
// it. Browsers check /sw.js for an update on every visit, so this file takes
// over from the old worker, deletes what it saved, and unregisters itself.
// Keep it deployed for good; it costs nothing.

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => name.startsWith(CACHE_PREFIX)).map((name) => caches.delete(name)));
      await self.registration.unregister();
    })()
  );
});
