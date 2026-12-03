// The four constants the build writes in front of service-worker.js
// (src/integrations/offline.mjs). Declared here so `astro check` knows them.
declare const VERSION: string;
declare const PRECACHE: string[];
declare const OFFLINE_URL: string;
declare const REVISIONS: Record<string, string>;
