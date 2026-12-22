// Checks that the built pages in dist/ carry the markup the client scripts
// look for. The unit tests under test/site run each script against a fake
// page built by hand, so they stay green when a component renames an
// attribute; this catches that. Run after `npm run build`
// (`npm run test:build`, as CI does).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { OFFLINE_UI } from '../../src/client/offlineUi.ts';
import { STATUS_MAP_SELECTOR, STATUS_PARTS } from '../../src/client/statusPage.ts';
import { SERVED_FALLBACKS } from '../../src/utils/offlineContract.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = join(root, 'dist');
const skip = process.env.REQUIRE_DIST ? false : 'checks dist/ - run `npm run build && npm run test:build`';

const read = (path) => readFileSync(join(dist, path), 'utf8');
const pages = () => readdirSync(dist, { recursive: true }).filter((path) => path.endsWith('.html'));
const attr = (tag, name) => tag.match(new RegExp(`\\s${name}(?:="([^"]*)")?[\\s>]`))?.[1];
const tags = (html, pattern) => [...html.matchAll(pattern)].map((match) => match[0]);

test('the status page renders every block statusPage.ts requires', { skip }, () => {
  const html = read('status/index.html');
  const missing = STATUS_PARTS.filter((name) => !html.includes(`data-status="${name}"`));
  assert.deepEqual(missing, [], 'setUpStatusPage throws without these');
  assert.match(html, new RegExp(`\\sid="${STATUS_MAP_SELECTOR.slice(1)}"`));
});

test('every modal opener names a dialog on its page that it can close', { skip }, () => {
  let openers = 0;
  for (const page of pages()) {
    const html = read(page);
    for (const tag of tags(html, /<[^>]*\sdata-modal-open="[^"]*"[^>]*>/g)) {
      openers += 1;
      const id = attr(tag, 'data-modal-open');
      const dialog = tags(html, new RegExp(`<[^>]*\\sid="${id}"[^>]*>`, 'g'));
      assert.equal(dialog.length, 1, `${page}: one element with id="${id}"`);
      assert.equal(attr(dialog[0], 'role'), 'dialog', `${page}: #${id} is a dialog`);
      assert.match(html, new RegExp(`\\sdata-modal-close="${id}"`), `${page}: something closes #${id}`);
    }
  }
  assert.ok(openers > 0, 'found the form modals');
});

test('copy buttons start hidden, stay out of print, and have a status line', { skip }, () => {
  const html = read('guides/initial-setup/index.html');
  const start = html.indexOf('data-copy-scope');
  assert.notEqual(start, -1, 'the mesh settings card is on the page');
  const scope = html.slice(start, html.indexOf('</aside>', start));
  const buttons = tags(scope, /<button\b[^>]*\sdata-copy="[^"]*"[^>]*>/g);
  // The channel key and the channel link.
  assert.ok(buttons.length >= 2, 'found the copy buttons');
  assert.ok(buttons.some((tag) => attr(tag, 'data-copy').startsWith('https://')), 'the channel link can be copied');
  for (const tag of buttons) {
    assert.notEqual(attr(tag, 'data-copy'), '', tag);
    assert.match(tag, /\shidden[\s>]/, `shown only by copyButtons.ts: ${tag}`);
    assert.match(attr(tag, 'class') ?? '', /\bno-print\b/, tag);
  }
  assert.match(scope, /<[^>]*\srole="status"[^>]*\sdata-copy-status/);
});

test('every page carries the hidden offline banners and badge offlineUi.ts drives', { skip }, () => {
  /** The opening tags with an attribute selector's attribute, e.g. `[data-offline-banner]`. */
  const withAttr = (html, selector) => tags(html, new RegExp(`<[^>]*\\s${selector.slice(1, -1)}[\\s=>][^>]*>`, 'g'));
  const hidden = (tag) => /\shidden[\s>=]/.test(tag);
  // Pages on the site layout; the CMS admin page has its own.
  const sitePages = pages().filter((page) => read(page).includes('id="main"'));
  assert.ok(sitePages.length > 10, 'found the site pages');
  for (const page of sitePages) {
    const html = read(page);
    for (const selector of [OFFLINE_UI.banner, OFFLINE_UI.fallbackBanner, OFFLINE_UI.indicator]) {
      const found = withAttr(html, selector);
      assert.ok(found.length > 0, `${page}: has ${selector}`);
      for (const tag of found) assert.ok(hidden(tag), `${page}: starts hidden: ${tag}`);
    }
    const start = html.search(/<[^>]*\sdata-fallback-banner[\s>]/);
    const banner = html.slice(start, html.indexOf('</div>', start));
    const texts = withAttr(banner, OFFLINE_UI.fallbackText);
    assert.deepEqual(texts.map((tag) => attr(tag, 'data-fallback')).sort(), [...SERVED_FALLBACKS].sort(), `${page}: one text per fallback`);
    for (const tag of texts) assert.ok(hidden(tag), `${page}: starts hidden: ${tag}`);
  }
  // A guide shows the badge in its header too, beside the footer's.
  assert.ok(withAttr(read('guides/initial-setup/index.html'), OFFLINE_UI.indicator).length >= 2, 'the guide header has the badge');
});
