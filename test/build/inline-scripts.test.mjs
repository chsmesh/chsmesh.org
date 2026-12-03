// Checks the built site in dist/: nginx sends `script-src 'self'`, so a page
// may only run scripts loaded from a file. Any other <script> would be blocked
// in the browser, whatever attributes it carries. Run after `npm run build`
// (`npm run test:build`, as CI does).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const dist = fileURLToPath(new URL('../../dist', import.meta.url));
const skip = process.env.REQUIRE_DIST ? false : 'checks dist/ - run `npm run build && npm run test:build`';

/** Script types a browser treats as data, not code. */
const DATA_TYPES = new Set(['application/json', 'application/ld+json']);

/**
 * The <script> tags in a page that would run without a `src`.
 *
 * @param {string} html
 * @returns {string[]} the opening tags
 */
function inlineScripts(html) {
  const found = [];
  for (const [tag, attributes] of html.matchAll(/<script\b([^>]*)>/gi)) {
    if (/\ssrc\s*=/i.test(attributes)) continue;
    const type = attributes.match(/\stype\s*=\s*["']?([^"'\s>]+)/i)?.[1].toLowerCase();
    if (type && DATA_TYPES.has(type)) continue;
    found.push(tag);
  }
  return found;
}

test('should tell inline scripts from external ones and from data', () => {
  assert.deepEqual(inlineScripts('<script src="/a.js"></script><script type="module" src="/b.js"></script>'), []);
  assert.deepEqual(inlineScripts('<script type="application/json" data-form-config>{}</script>'), []);
  assert.deepEqual(inlineScripts('<script type="application/ld+json">{}</script>'), []);
  for (const tag of [
    '<script>',
    '<script type="module">',
    '<script defer>',
    '<script data-astro-rerun>',
    '<script type="text/javascript" id="x">',
    '<SCRIPT nonce="abc">',
    '<script data-src="/a.js">',
  ]) {
    assert.deepEqual(inlineScripts(`${tag}run()</script>`), [tag]);
  }
});

test('should ship no inline executable script in any page', { skip }, () => {
  const pages = readdirSync(dist, { recursive: true }).filter((name) => name.endsWith('.html'));
  assert.ok(pages.length > 10, 'dist/ must hold the built pages');
  for (const name of pages) {
    const found = inlineScripts(readFileSync(join(dist, name), 'utf8'));
    assert.deepEqual(found, [], `${name} has an inline script the CSP would block`);
  }
});
