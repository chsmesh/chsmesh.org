// Checks how analytics is wired into the built pages in dist/. Run after
// `npm run build` (`npm run test:build`, as CI does).
// test/site/analytics.test.mjs covers the opt-out logic and the event queue.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';
import { ANALYTICS_SRC } from '../../src/utils/analytics.mjs';

const dist = fileURLToPath(new URL('../../dist/', import.meta.url));
const skip = process.env.REQUIRE_DIST ? false : 'checks dist/ - run `npm run build && npm run test:build`';

/** Every built HTML page as [path, html]. */
function pages() {
  return readdirSync(dist, { recursive: true })
    .filter((name) => name.endsWith('.html'))
    .map((name) => [relative(dist, join(dist, name)), readFileSync(join(dist, name), 'utf8')]);
}

test('should never put the tracker in a page as a static tag', { skip }, () => {
  // A tag in the HTML would load for everyone, skipping the Do Not Track and
  // Global Privacy Control check that the page's own script makes first.
  const { host } = new URL(ANALYTICS_SRC);
  const all = pages();
  assert.ok(all.length > 20, 'expected the built pages');
  for (const [path, html] of all) {
    for (const [tag] of html.matchAll(/<(?:script|link|img|iframe)\b[^>]*>/g)) {
      assert.ok(!tag.includes(host), `${path} loads from the analytics origin without the opt-out check: ${tag}`);
    }
  }
});

test('should give each form one id for both its "opened" and its "submitted" event', { skip }, () => {
  // Opening a form reports the id of the <form> in the dialog; submitting it
  // reports the id in the form's config. They have to be the same element.
  let forms = 0;
  for (const [path, html] of pages()) {
    for (const [, attributes, json] of html.matchAll(/<script\b([^>]*\bdata-form-config\b[^>]*)>([\s\S]*?)<\/script>/g)) {
      const { id } = JSON.parse(json).config;
      assert.ok(id, `${path}: a form config has no id`);
      assert.match(attributes, new RegExp(`\\sdata-form-id="${id}"`), `${path}: ${id}`);
      assert.equal(html.split(`<form id="${id}"`).length - 1, 1, `${path}: expected exactly one <form id="${id}">`);
      forms++;
    }
  }
  assert.ok(forms > 0, 'expected to find submission forms in the built pages');
});
