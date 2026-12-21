// The constants the build writes in front of service-worker.js, and
// CACHE_PREFIX in front of retired-service-worker.js (src/integrations/offline.ts). Declared here so `tsc -p src/sw` (part of
// `npm run check`) knows them.
declare const VERSION: string;
declare const PRECACHE: string[];
declare const OFFLINE_URL: string;
declare const REVISIONS: Record<string, string>;
declare const CACHE_PREFIX: string;
