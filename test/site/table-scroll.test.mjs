// Markdown tables must sit in a scroll box, or a wide one pushes the whole
// page sideways on a phone - see src/utils/rehypeTableScroll.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rehypeTableScroll } from '../../src/utils/rehypeTableScroll.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const table = () => ({ type: 'element', tagName: 'table', properties: {}, children: [] });

test('should wrap a markdown table in a focusable scroll region', () => {
  const tree = {
    type: 'root',
    children: [{ type: 'element', tagName: 'p', properties: {}, children: [] }, table()],
  };

  rehypeTableScroll()(tree);

  const [paragraph, wrapper] = tree.children;
  assert.equal(paragraph.tagName, 'p');
  assert.equal(wrapper.tagName, 'div');
  assert.deepEqual(wrapper.properties.className, ['table-scroll']);
  assert.equal(wrapper.properties.tabIndex, 0);
  assert.equal(wrapper.properties.role, 'region');
  assert.ok(wrapper.properties.ariaLabel);
  assert.equal(wrapper.children.length, 1);
  assert.equal(wrapper.children[0].tagName, 'table');
});

test('should wrap a nested table once and leave other content alone', () => {
  const tree = {
    type: 'root',
    children: [
      {
        type: 'element',
        tagName: 'blockquote',
        properties: {},
        children: [table(), { type: 'text', value: 'plain' }],
      },
    ],
  };

  rehypeTableScroll()(tree);

  const quote = tree.children[0];
  assert.equal(quote.children[0].tagName, 'div');
  assert.equal(quote.children[0].children[0].tagName, 'table');
  assert.deepEqual(quote.children[1], { type: 'text', value: 'plain' });
});

test('should register the table plugin and style its wrapper', () => {
  const config = fs
    .readFileSync(path.join(repoRoot, 'astro.config.mjs'), 'utf8')
    .replace(/\/\/.*$/gm, '');
  assert.match(config, /rehypePlugins:\s*\[[\s\S]*\brehypeTableScroll\b[\s\S]*\]/);

  const css = fs.readFileSync(path.join(repoRoot, 'src/styles/global.css'), 'utf8');
  assert.match(css, /\.prose \.table-scroll\s*\{[^}]*overflow-x:\s*auto/);
});
