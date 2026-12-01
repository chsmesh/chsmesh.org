// Checks the built /resources/ page in dist/. The markdown under a resource's
// frontmatter used to be dropped, which hid the things a buyer most needs to
// read: which version to order, what is not in the box, and the battery
// polarity warning. Run after `npm run build` (`npm run test:build`, as CI
// does).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = join(root, 'dist');
const skip = process.env.REQUIRE_DIST ? false : 'checks dist/ - run `npm run build && npm run test:build`';

const page = () => readFileSync(join(dist, 'resources/index.html'), 'utf8');
/** The <article> of one resource, by the entry's id. */
const card = (html, id) => {
  const start = html.indexOf(`<article id="resource-${id}"`);
  assert.notEqual(start, -1, `no card for ${id}`);
  return html.slice(start, html.indexOf('</article>', start));
};

test("should show the text under a resource's frontmatter on its card", { skip }, () => {
  const rak = card(page(), 'rak-wisblock-starter-kit');
  assert.match(rak, /<details[\s>]/);
  assert.match(rak, /Compare the red and black wires with the markings on the board before connecting anything\./);
  assert.match(rak, /Order the US915 version\./);
});

test('should name each disclosure after its resource', { skip }, () => {
  const summaries = [...page().matchAll(/<summary[^>]*>([\s\S]*?)<\/summary>/g)].map((match) =>
    match[1].replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, '').trim()
  );
  assert.ok(summaries.length > 0, 'expected at least one disclosure');
  for (const name of summaries) assert.match(name, /^More details about \S/);
  assert.equal(new Set(summaries).size, summaries.length, 'two disclosures share a name');
});

test('should keep body headings below the card title and their ids unique', { skip }, () => {
  const html = page();
  const bodies = [...html.matchAll(/<details[\s\S]*?<\/details>/g)].map((match) => match[0]);
  for (const body of bodies) {
    const shallow = body.match(/<h[1-3][\s>]/);
    assert.equal(shallow, null, `a resource body has a heading above h4: ${shallow?.[0]}`);
  }
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
  const repeated = ids.filter((id, index) => ids.indexOf(id) !== index);
  assert.deepEqual(repeated, [], 'ids used more than once on /resources/');
});
