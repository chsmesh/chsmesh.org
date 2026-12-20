// What the header and footer mark as current, and the page title
// (src/utils/pageNav.mjs, used by src/layouts/Layout.astro).
import test from 'node:test';
import assert from 'node:assert/strict';
import { ariaCurrentFor, fullPageTitle, HEADER_SECTION_FOR } from '../../src/utils/pageNav.mjs';

test('the page being viewed is "page" in every menu', () => {
  assert.equal(ariaCurrentFor('/guides/', '/guides/'), 'page');
  assert.equal(ariaCurrentFor('/guides/', '/guides/', { sections: true }), 'page');
  assert.equal(ariaCurrentFor('/', '/'), 'page');
});

test('header links mark the section that holds the page', () => {
  assert.equal(ariaCurrentFor('/guides/', '/guides/first-node/', { sections: true }), 'true');
  assert.equal(ariaCurrentFor('/guides/', '/guides/first-node/'), undefined, 'the footer marks only the page itself');
  for (const [page, section] of Object.entries(HEADER_SECTION_FOR)) {
    assert.equal(ariaCurrentFor(section, page, { sections: true }), 'true', page);
  }
});

test('home and outside links are never a section', () => {
  assert.equal(ariaCurrentFor('/', '/guides/', { sections: true }), undefined);
  assert.equal(ariaCurrentFor('https://discord.gg/x', '/guides/', { sections: true }), undefined);
  assert.equal(ariaCurrentFor('/meetups/', '/guides/', { sections: true }), undefined);
});

test('a title gets the site name unless it already has it', () => {
  assert.equal(fullPageTitle('Guides', 'CHS Mesh'), 'Guides | CHS Mesh');
  assert.equal(fullPageTitle('CHS Mesh - Charleston Mesh Radio', 'CHS Mesh'), 'CHS Mesh - Charleston Mesh Radio');
});
