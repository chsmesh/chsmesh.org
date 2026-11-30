// The rehype plugin that fits a resource's markdown body to its card: headings
// drop below the card's <h3> and their ids cannot collide across the many
// bodies on /resources/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rehypeResourceBody } from '../../src/utils/rehypeResourceBody.mjs';

const heading = (tagName, text, properties = {}) => ({
  type: 'element',
  tagName,
  properties,
  children: [{ type: 'text', value: text }],
});
const tree = (...children) => ({ type: 'root', children });
const resource = { path: '/repo/src/content/resources/heltec-v3.md' };

test('should move resource headings two levels down, stopping at h6', () => {
  const root = tree(heading('h2', 'One'), heading('h3', 'Two'), heading('h5', 'Three'));
  rehypeResourceBody()(root, resource);
  assert.deepEqual(root.children.map((node) => node.tagName), ['h4', 'h5', 'h6']);
});

test('should prefix heading ids with the file name and keep them unique', () => {
  const root = tree(heading('h2', "What's Included"), heading('h2', "What's Included"), heading('h2', '???'));
  rehypeResourceBody()(root, resource);
  assert.deepEqual(
    root.children.map((node) => node.properties.id),
    ['heltec-v3-whats-included', 'heltec-v3-whats-included-1', 'heltec-v3-section']
  );
});

test('should leave every other collection alone', () => {
  const root = tree(heading('h2', 'Setup'));
  rehypeResourceBody()(root, { path: '/repo/src/content/guides/initial-setup.md' });
  assert.equal(root.children[0].tagName, 'h2');
  assert.equal(root.children[0].properties.id, undefined);
});
