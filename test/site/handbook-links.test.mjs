// The handbook page's link rewriting (src/client/handbookLinks.ts), against a
// fake DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDocument, h } from './support/fake-dom.mjs';
import { setUpHandbookLinks } from '../../src/client/handbookLinks.ts';

/** Two guide chapters, each with an "overview" heading, and the links given. */
function handbook(linksInA) {
  const document = new FakeDocument();
  const links = linksInA.map((href) => h(document, 'a', { href }, href));
  const chapterA = h(document, 'section', { id: 'guide-a', class: 'handbook-chapter' }, h(document, 'div', { class: 'prose' }, h(document, 'h2', { id: 'overview' }, 'Overview'), ...links));
  const chapterB = h(document, 'section', { id: 'guide-b', class: 'handbook-chapter' }, h(document, 'div', { class: 'prose' }, h(document, 'h2', { id: 'setup' }, 'Setup')));
  document.body.append(h(document, 'article', { class: 'handbook' }, chapterA, chapterB));
  setUpHandbookLinks({ win: { document } });
  return links.map((link) => link.getAttribute('href'));
}

test('links into the handbook point at the copy here, with chapter-prefixed sections', () => {
  assert.deepEqual(handbook(['#overview', '/guides/b/', '/guides/b/#setup', '/guides/elsewhere/']), ['#guide-a--overview', '#guide-b', '#guide-b--setup', '/guides/elsewhere/']);
});

test('a malformed fragment is left as it is and the rest are still rewritten', () => {
  assert.deepEqual(handbook(['#%E0%A4%A', '#overview', '/guides/b/#%E0%A4%A', '/guides/b/#setup']), ['#%E0%A4%A', '#guide-a--overview', '/guides/b/#%E0%A4%A', '#guide-b--setup']);
});
