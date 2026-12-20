import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SPECS } from '../../services/submissions/specs.mjs';

// The submission form builds its category and difficulty options from the
// site taxonomy (src/content/taxonomies/default.md, editable in the CMS),
// but the service validates against its own copies in specs.mjs, because the
// service image does not ship the site's content. The copies must match: a
// key in the taxonomy but not the service is offered by the form and then
// rejected with a 400 (this happened to 'preparedness' guides).
const taxonomy = readFileSync(new URL('../../src/content/taxonomies/default.md', import.meta.url), 'utf8');

/** The `key:` values listed under one top-level list in the taxonomy front matter. */
function taxonomyKeys(list) {
  const section = taxonomy.split(/^(?=\S)/m).find((block) => block.startsWith(`${list}:`));
  assert.ok(section, `the taxonomy has a ${list} list`);
  return [...section.matchAll(/^\s*-\s*key:\s*(\S+)\s*$/gm)].map((m) => m[1]);
}

const pairs = [
  ['guide', 'category', 'guideCategories'],
  ['guide', 'difficulty', 'guideDifficulties'],
  ['resource', 'category', 'resourceCategories'],
];

for (const [kind, field, list] of pairs) {
  test(`the service accepts exactly the taxonomy's ${list} for ${kind}.${field}`, () => {
    const spec = SPECS[kind].fields[field];
    assert.equal(spec.type, 'enum');
    assert.deepEqual([...spec.values].sort(), taxonomyKeys(list).sort());
  });
}
