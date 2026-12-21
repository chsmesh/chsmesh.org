// Checks the built site in dist/: the service worker the build wrote must
// list the guides and core pages, and every file it lists must exist, or the
// worker's install fails in the browser and nothing is saved. Run after
// `npm run build` (`npm run test:build`, as CI does).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import vm from 'node:vm';
import { pngSize } from '../png.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = join(root, 'dist');
const skip = process.env.REQUIRE_DIST ? false : 'checks dist/ - run `npm run build && npm run test:build`';

/** The constants the build injected at the top of dist/sw.js. */
function workerConfig() {
  const source = readFileSync(join(dist, 'sw.js'), 'utf8');
  const header = source.split('\n').slice(0, 5).join('\n');
  return vm.runInNewContext(`${header}\n({ VERSION, PRECACHE, OFFLINE_URL, REVISIONS, CACHE_PREFIX })`);
}

const distFile = (url) => {
  const file = decodeURI(url);
  return join(dist, file.endsWith('/') ? `${file}index.html` : file);
};

test('should write a service worker that parses', { skip }, () => {
  const source = readFileSync(join(dist, 'sw.js'), 'utf8');
  assert.doesNotThrow(() => new vm.Script(source));
  assert.match(workerConfig().VERSION, /^[0-9a-f]{12}$/);
  assert.equal(workerConfig().CACHE_PREFIX, 'chsmesh-offline-');
});

test('should save every guide and the core pages for offline use', { skip }, () => {
  const { PRECACHE, OFFLINE_URL } = workerConfig();
  const guides = readdirSync(join(root, 'src/content/guides'))
    .filter((name) => /^[^_].*\.md$/.test(name))
    .map((name) => `/guides/${name.replace(/\.md$/, '')}/`);

  assert.ok(guides.length > 0);
  for (const url of ['/', '/guides/', '/handbook/', '/glossary/', OFFLINE_URL, ...guides]) {
    assert.ok(PRECACHE.includes(url), `${url} is not saved for offline use`);
  }
  for (const url of PRECACHE) {
    assert.equal(url.startsWith('/admin/') || url.startsWith('/status/'), false, `${url} should not be saved at install`);
  }
});

test('should save the stylesheets and scripts the saved pages load', { skip }, () => {
  const { PRECACHE } = workerConfig();
  const saved = new Set(PRECACHE);
  assert.ok(PRECACHE.some((url) => /^\/_astro\/.+\.css$/.test(url)), 'no stylesheet is saved: offline pages would be unstyled');
  assert.ok(PRECACHE.some((url) => /^\/_astro\/.+\.js$/.test(url)), 'no script is saved');

  // Found by file name anywhere in the page, not by how the build reads
  // attributes, so a change in how Astro writes them shows up here.
  let found = 0;
  for (const page of PRECACHE.filter((url) => url.endsWith('/'))) {
    const html = readFileSync(distFile(page), 'utf8');
    for (const [url] of html.matchAll(/\/_astro\/[\w.@~-]+\.(?:css|js)\b/g)) {
      found += 1;
      assert.ok(saved.has(url), `${page} loads ${url}, which is not saved for offline use`);
    }
  }
  assert.ok(found > 0);
});

test('should give every saved file that is not content-hashed the revision of its bytes', { skip }, () => {
  const { PRECACHE, REVISIONS } = workerConfig();
  const unhashed = PRECACHE.filter((url) => !url.startsWith('/_astro/'));
  assert.deepEqual(Object.keys(REVISIONS).sort(), [...unhashed].sort());
  for (const url of unhashed) {
    const digest = createHash('sha256').update(readFileSync(distFile(url))).digest('hex');
    assert.ok(REVISIONS[url].length >= 16 && digest.startsWith(REVISIONS[url]), `${url} has the wrong revision`);
  }
});

test('should only list files that are in dist/', { skip }, () => {
  for (const url of workerConfig().PRECACHE) {
    assert.ok(existsSync(distFile(url)), `sw.js lists ${url}, which is not in dist/`);
  }
});

test('should not save the CMS bundle or anything else outsized at install', { skip }, () => {
  // Every visitor downloads the list in the background on their first visit
  // and after each deploy that changes it, so nothing heavy may slip in the
  // way the 1.9 MB CMS bundle would. The limit is per file, not a total: the
  // list is meant to grow with every guide that is written.
  for (const url of workerConfig().PRECACHE) {
    const kB = Math.round(readFileSync(distFile(url)).length / 1024);
    assert.ok(kB < 500, `the service worker saves ${url} at install, which is ${kB} kB`);
  }
});

test('should link the manifest and icons from every page, and build them', { skip }, () => {
  const html = readFileSync(join(dist, 'guides/index.html'), 'utf8');
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest"/);
  assert.match(html, /<link rel="apple-touch-icon" href="\/icons\/apple-touch-icon\.png"/);
  assert.deepEqual(pngSize(readFileSync(join(dist, 'icons/apple-touch-icon.png'))), { width: 180, height: 180 });

  const manifest = JSON.parse(readFileSync(join(dist, 'manifest.webmanifest'), 'utf8'));
  for (const icon of manifest.icons) {
    const [width, height] = icon.sizes.split('x').map(Number);
    assert.deepEqual(pngSize(readFileSync(join(dist, icon.src))), { width, height }, icon.src);
  }
});

test('should keep the offline page out of search and the sitemap', { skip }, () => {
  assert.match(readFileSync(join(dist, 'offline/index.html'), 'utf8'), /<meta name="robots" content="noindex, nofollow"/);
  assert.doesNotMatch(readFileSync(join(dist, 'sitemap-0.xml'), 'utf8'), /\/offline\//);
});
