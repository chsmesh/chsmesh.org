// Checks the built /glossary/ page and the glossary tooltips in the built
// guides. Run after `npm run build` (`npm run test:build`, as CI does).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = join(root, 'dist');
const skip = process.env.REQUIRE_DIST ? false : 'checks dist/ - run `npm run build && npm run test:build`';

const read = (file) => readFileSync(join(dist, file), 'utf8');
const ids = (html) => [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
const duplicates = (list) => [...new Set(list.filter((item, i) => list.indexOf(item) !== i))];

/** Built pages that render guide content: every guide, and the handbook. */
function guidePages() {
  const guides = readdirSync(join(dist, 'guides'), { withFileTypes: true })
    .filter((item) => item.isDirectory() && existsSync(join(dist, 'guides', item.name, 'index.html')))
    .map((item) => `guides/${item.name}/index.html`);
  return [...guides, 'handbook/index.html'];
}

test('should give every link on the glossary page an anchor to land on', { skip }, () => {
  const html = read('glossary/index.html');
  const known = new Set(ids(html));
  const fragments = [...html.matchAll(/\shref="#([^"]+)"/g)].map((match) => match[1]);

  assert.ok(fragments.length > 100, 'expected the A-Z bar, the terms and the related links');
  // "#top" is the top of the document; it needs no element.
  for (const fragment of fragments) assert.ok(fragment === 'top' || known.has(fragment), `#${fragment} has no matching id`);
  assert.deepEqual(duplicates(ids(html)), []);
});

test('should ship the search box hidden and every entry visible without JavaScript', { skip }, () => {
  const html = read('glossary/index.html');

  // The script shows the box; without it there would be an input that does nothing.
  assert.match(html, /<div[^>]*\bdata-glossary-search\b[^>]*\bhidden\b/);
  assert.match(html, /<label for="glossary-search-input">/);
  assert.match(html, /<input[^>]*\bid="glossary-search-input"/);
  assert.match(html, /<p[^>]*\brole="status"[^>]*\bdata-glossary-status\b/);

  const entries = [...html.matchAll(/<div[^>]*\bdata-glossary-entry="([^"]*)"[^>]*>/g)];
  assert.ok(entries.length >= 48, `expected every term, found ${entries.length}`);
  for (const [tag, searchText] of entries) {
    assert.doesNotMatch(tag.replace(/="[^"]*"/g, ''), /\shidden\b/, 'no entry may ship hidden');
    assert.ok(searchText.length > 0 && searchText === searchText.toLowerCase(), `search text must be lower case: ${searchText}`);
  }
  assert.match(html, /<a href="#top" class="glossary-index-top"/);
});

test('should describe every linked term in a guide with its own tooltip', { skip }, () => {
  let terms = 0;
  for (const file of guidePages()) {
    const html = read(file);
    // The handbook holds every guide, each linking "node" once: the ids
    // carry the guide's name so that they do not collide there.
    const tipIds = ids(html).filter((id) => id.startsWith('glossary-tip-'));
    assert.deepEqual(duplicates(tipIds), [], `${file}: duplicate tooltip ids`);
    assert.doesNotMatch(html, /data-definition=/, `${file}: the definition belongs in the tooltip element`);

    // The term, then straight after it the tooltip it names.
    for (const [, describedBy, next] of html.matchAll(/<a href="[^"]*" class="glossary-term"(?: aria-describedby="([^"]*)")?>[^<]*<\/a>(<span[^>]*>)?/g)) {
      terms += 1;
      assert.ok(describedBy, `${file}: a glossary term has no aria-describedby`);
      assert.equal(next, `<span id="${describedBy}" class="glossary-tip" role="tooltip">`, `${file}: ${describedBy}`);
    }
    if (/class="glossary-term"/.test(html)) {
      assert.match(html, /<script type="module" src="\/_astro\/GlossaryTooltips[^"]*"/, `${file}: the tooltip script is not loaded`);
    }
  }
  assert.ok(terms > 100, `expected the guides to link glossary terms, found ${terms}`);
});

test('should link glossary terms in guides to entries that exist', { skip }, () => {
  const known = new Set(ids(read('glossary/index.html')));
  for (const file of guidePages().filter((name) => name.startsWith('guides/'))) {
    for (const [, slug] of read(file).matchAll(/href="\/glossary\/#([^"]+)" class="glossary-term"/g)) {
      assert.ok(known.has(slug), `${file}: /glossary/#${slug} has no entry`);
    }
  }
});
