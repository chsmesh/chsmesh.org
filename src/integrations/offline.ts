// Writes dist/sw.js, the service worker that keeps the guides and core pages
// readable offline. It runs when `astro build` finishes, because only then do
// the pages and their hashed /_astro/ files exist to be listed.
//
// The worker itself is src/sw/service-worker.js; this module decides what it
// saves at install and stamps that list with a fingerprint. No Astro imports
// beyond a type, so test/site/offline.test.mjs can run it.
import type { AstroIntegration } from 'astro';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CACHE_PREFIX, LIVE_ONLY_PAGES, SERVICE_WORKER_PATH } from '../utils/offlineContract.ts';

export const MANIFEST_PATH = '/manifest.webmanifest';
/** Shown for a page that was never saved. Must itself be saved. */
export const OFFLINE_PATH = '/offline/';

// Pages left out of the install-time download. They still work online, and a
// visited page is saved like any other.
//   /admin/   the CMS: a 1.9 MB bundle that is useless without GitHub
//   LIVE_ONLY_PAGES  live data (/status/ also loads the map library)
const NOT_PRECACHED = ['/admin/', ...LIVE_ONLY_PAGES];

const TEMPLATE = fileURLToPath(new URL('../sw/service-worker.js', import.meta.url));
const RETIRED_TEMPLATE = fileURLToPath(new URL('../sw/retired-service-worker.js', import.meta.url));

/** Every file under `dir`, as paths relative to it with forward slashes. */
function walk(dir: string, prefix = ''): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const relative = prefix + entry.name;
    return entry.isDirectory() ? walk(path.join(dir, entry.name), `${relative}/`) : [relative];
  });
}

/**
 * URLs of the built pages to save at install: every directory with an
 * index.html, minus NOT_PRECACHED. 404.html is not a directory page, so it is
 * left out; an unknown URL offline gets the offline page instead. `files` are
 * dist-relative paths.
 */
export function precachePages(files: string[]): string[] {
  return files
    .filter((file) => file === 'index.html' || file.endsWith('/index.html'))
    .map((file) => `/${file.slice(0, -'index.html'.length)}`)
    .filter((url) => !NOT_PRECACHED.some((prefix) => url.startsWith(prefix)))
    .sort();
}

// Hex digits of a file's SHA-256 kept as its revision. The worker hashes the
// copy it holds and compares the start, so this only has to tell two versions
// of one page apart.
const REVISION_LENGTH = 16;

/** dist-relative path of a URL: "%20" in a link is a space in the file name. */
const toDistPath = (url: string): string => {
  try {
    return decodeURI(url);
  } catch {
    return url;
  }
};

// Photos that went through Astro's asset pipeline: today, the build gallery's
// (src/assets/builds/). Members add them at up to 1.5 MB each and the home
// page shows the newest, so they are saved when a visitor sees them, not at
// install. Images a stylesheet uses are still followed in precacheList.
const CONTENT_PHOTO = /^\/_astro\/.*\.(?:png|jpe?g|gif|webp|avif)$/i;

/**
 * The site's own files that `html` loads and the worker saves at install:
 * hashed /_astro/ scripts and stylesheets, and images and icons from public/.
 * Links to other pages and to PDFs are not followed, and neither are content
 * photos (CONTENT_PHOTO).
 */
export function referencedFiles(html: string): string[] {
  const found = new Set<string>();
  // Astro writes attributes in double quotes today; single quotes and no
  // quotes are read too, so a change there cannot empty the list unnoticed.
  for (const [, double, single, bare] of html.matchAll(/\s(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    const [, url] = /^(\/[^/?#][^?#]*)/.exec(double ?? single ?? bare ?? '') ?? [];
    if (!url) continue;
    if (CONTENT_PHOTO.test(url)) continue;
    if (url.startsWith('/_astro/') || /\.(?:png|jpe?g|gif|svg|webp|avif|ico|webmanifest)$/i.test(url)) {
      // As the browser will request it: HTML escapes "&" in attributes.
      found.add(url.replace(/&amp;/g, '&'));
    }
  }
  return [...found];
}

export interface PrecacheList {
  urls: string[];
  revisions: Record<string, string>;
  version: string;
  bytes: number;
}

/**
 * Everything the worker saves at install, the fingerprint of it all, and a
 * revision for each file whose name does not already say what is in it. The
 * version is what tells a browser there is something new; the revisions are
 * what let the worker download only the files that changed.
 */
export function precacheList(distDir: string): PrecacheList {
  const files = walk(distDir);
  const inDist = new Set(files.map((file) => `/${file}`));
  // URLs stay as the pages write them ("/images/t-beam%20case.png"), since
  // that is what the browser will ask the worker for; files are found decoded.
  const read = (url: string) => {
    const file = toDistPath(url);
    return fs.readFileSync(path.join(distDir, file.endsWith('/') ? `${file}index.html` : file));
  };

  const pages = precachePages(files);
  if (!pages.includes(OFFLINE_PATH)) {
    throw new Error(`The build has no ${OFFLINE_PATH} page, which the service worker falls back to.`);
  }

  const assets = new Set<string>();
  const queue: string[] = [];
  const add = (url: string, from: string) => {
    if (assets.has(url)) return;
    if (!inDist.has(toDistPath(url))) throw new Error(`${from} uses ${url}, which is not in the build.`);
    assets.add(url);
    queue.push(url);
  };

  for (const page of pages) {
    for (const url of referencedFiles(read(page).toString('utf8'))) add(url, page);
  }
  // The manifest is linked from every page; its icons are only named inside it.
  if (assets.has(MANIFEST_PATH)) {
    const manifest: { icons?: { src: string }[] } = JSON.parse(read(MANIFEST_PATH).toString('utf8'));
    for (const icon of manifest.icons ?? []) add(icon.src, MANIFEST_PATH);
  }
  // Scripts import other chunks and stylesheets pull in images, by file name.
  // Follow those too, or a saved page would load without them.
  const hashed = files.filter((file) => file.startsWith('_astro/')).map((file) => `/${file}`);
  while (queue.length > 0) {
    const url = queue.pop()!;
    if (!/\.(?:js|css)$/.test(url)) continue;
    const text = read(url).toString('utf8');
    for (const other of hashed) {
      if (text.includes(path.posix.basename(other))) add(other, url);
    }
  }

  const urls = [...pages, ...[...assets].sort()];
  // The worker's own code is part of the version: a changed worker then
  // builds a cache of its own instead of writing into the one the worker it
  // replaces is still serving from.
  const hash = createHash('sha256').update(fs.readFileSync(TEMPLATE)).update('\0');
  const revisions: Record<string, string> = {};
  let bytes = 0;
  for (const url of urls) {
    const body = read(url);
    bytes += body.length;
    hash.update(url).update('\0').update(body).update('\0');
    if (!url.startsWith('/_astro/')) revisions[url] = createHash('sha256').update(body).digest('hex').slice(0, REVISION_LENGTH);
  }
  return { urls, revisions, version: hash.digest('hex').slice(0, 12), bytes };
}

/** The text of sw.js: the injected constants, then the worker. */
export function serviceWorkerSource(
  { urls, version, revisions = {} }: Pick<PrecacheList, 'urls' | 'version'> & { revisions?: Record<string, string> },
  template: string = fs.readFileSync(TEMPLATE, 'utf8')
): string {
  return [
    `const VERSION = ${JSON.stringify(version)};`,
    `const PRECACHE = ${JSON.stringify(urls)};`,
    `const OFFLINE_URL = ${JSON.stringify(OFFLINE_PATH)};`,
    `const REVISIONS = ${JSON.stringify(revisions)};`,
    `const CACHE_PREFIX = ${JSON.stringify(CACHE_PREFIX)};`,
    '',
    template,
  ].join('\n');
}

/** The text of the sw.js that removes the worker from visitors' devices. */
export const retiredServiceWorkerSource = (): string =>
  [`const CACHE_PREFIX = ${JSON.stringify(CACHE_PREFIX)};`, '', fs.readFileSync(RETIRED_TEMPLATE, 'utf8')].join('\n');

/**
 * `retired: true` is how offline reading is switched off. Removing this
 * integration is not enough: the worker already on a visitor's device would go
 * on serving its saved pages whenever they are offline, with nothing left to
 * update it. With `retired` the build writes a sw.js that deletes the saved
 * files and unregisters the worker (src/sw/retired-service-worker.js). Leave it
 * in place from then on.
 */
export default function offline({ retired = false }: { retired?: boolean } = {}): AstroIntegration {
  return {
    name: 'chsmesh-offline',
    hooks: {
      'astro:build:done': ({ dir, logger }) => {
        const distDir = fileURLToPath(dir);
        if (retired) {
          fs.writeFileSync(path.join(distDir, SERVICE_WORKER_PATH), retiredServiceWorkerSource());
          logger.info('sw.js removes the offline copy from visitors\' devices (retired)');
          return;
        }
        const precache = precacheList(distDir);
        fs.writeFileSync(path.join(distDir, SERVICE_WORKER_PATH), serviceWorkerSource(precache));
        logger.info(
          `sw.js saves ${precache.urls.length} files (${Math.round(precache.bytes / 1024)} kB) for offline use, version ${precache.version}`
        );
      },
    },
  };
}
