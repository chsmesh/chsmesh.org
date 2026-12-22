// src/content/taxonomies/default.md owns the guide and resource category and
// difficulty keys (see src/utils/taxonomyKeys.ts). The content schema and the
// CMS keep copies, and this test holds each copy to the taxonomy. Without it,
// a key added to the taxonomy shows up in the submission form, and the entry
// that comes back fails the content schema at build time, or the CMS cannot
// pick it. The service's copy is checked in test/submissions/taxonomy.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GUIDE_CATEGORIES, GUIDE_DIFFICULTIES, RESOURCE_CATEGORIES } from '../../src/utils/taxonomyKeys.ts';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');
const taxonomy = read('../../src/content/taxonomies/default.md');
const cmsConfig = read('../../public/admin/config.yml');

/** The `key:` values listed under one top-level list in the taxonomy front matter. */
function taxonomyKeys(list) {
  const section = taxonomy.split(/^(?=\S)/m).find((block) => block.startsWith(`${list}:`));
  assert.ok(section, `the taxonomy has a ${list} list`);
  return [...section.matchAll(/^\s*-\s*key:\s*(\S+)\s*$/gm)].map((m) => m[1]);
}

/** The option values of one select field in one CMS collection. */
function cmsOptions(collection, field) {
  const start = cmsConfig.search(new RegExp(`^  - name: ${collection}$`, 'm'));
  assert.notEqual(start, -1, `the CMS config has a ${collection} collection`);
  const rest = cmsConfig.slice(start + 1);
  const end = rest.search(/^  - name: /m);
  const block = end === -1 ? rest : rest.slice(0, end);
  const fieldMatch = new RegExp(`^(\\s*)- name: ${field}\\n((?:\\1  .*\\n)+)`, 'm').exec(block);
  assert.ok(fieldMatch, `the CMS ${collection} collection has a ${field} field`);
  return [...fieldMatch[2].matchAll(/value:\s*([\w-]+)/g)].map((m) => m[1]);
}

const copies = [
  ['guideCategories', GUIDE_CATEGORIES, ['guides', 'category']],
  ['guideDifficulties', GUIDE_DIFFICULTIES, ['guides', 'difficulty']],
  ['resourceCategories', RESOURCE_CATEGORIES, ['resources', 'category']],
];

for (const [list, schemaKeys, [collection, field]] of copies) {
  test(`the content schema accepts exactly the taxonomy's ${list}`, () => {
    assert.deepEqual([...schemaKeys].sort(), taxonomyKeys(list).sort());
  });

  test(`the CMS offers exactly the taxonomy's ${list} for ${collection}.${field}`, () => {
    assert.deepEqual(cmsOptions(collection, field).sort(), taxonomyKeys(list).sort());
  });
}

test("the CMS offers exactly the taxonomy's guideCategories for the home page's guides section", () => {
  const start = cmsConfig.search(/^ {6}- name: home$/m);
  assert.notEqual(start, -1, 'the CMS config has a home page file');
  const rest = cmsConfig.slice(start + 1);
  const home = rest.slice(0, rest.search(/^ {6}- name: /m));
  const section = /^( *)- name: guidesSection\n((?:\1 {2}.*\n)+)/m.exec(home);
  assert.ok(section, 'the home page has a guidesSection');
  const field = /^( *)- name: category\n((?:\1 {2}.*\n)+)/m.exec(section[2]);
  assert.ok(field, 'the guides section has a category field');
  assert.deepEqual([...field[2].matchAll(/value:\s*([\w-]+)/g)].map((m) => m[1]).sort(), taxonomyKeys('guideCategories').sort());
});
