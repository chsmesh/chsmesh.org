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
import { STATUS_MAP_SELECTOR, STATUS_PARTS } from '../../src/client/statusPage.ts';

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
