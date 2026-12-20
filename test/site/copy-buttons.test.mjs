// The copy buttons on the mesh settings card (src/client/copyButtons.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setUpCopyButtons } from '../../src/client/copyButtons.ts';
import { readStyles } from './support/styles.mjs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

/** One button inside a card with a status line, as far as the script can tell. */
function fakeCard(dataset) {
  const status = { textContent: '' };
  const button = {
    hidden: true,
    textContent: 'Copy key',
    dataset,
    addEventListener: (_type, listener) => (button.click = listener),
    closest: () => ({ querySelector: () => status }),
  };
  return { button, status, root: { querySelectorAll: () => [button] } };
}

test('should leave the buttons hidden where the browser cannot copy', () => {
  const { button, root } = fakeCard({ copy: 'AQ==' });
  assert.equal(setUpCopyButtons(root, { clipboard: {} }), 0);
  assert.equal(button.hidden, true);
});

test('should copy the value, say so, then put the label back', async () => {
  const { button, status, root } = fakeCard({ copy: 'AQ==', copiedLabel: 'Copied' });
  const copied = [];
  const timers = [];
  const clipboard = { writeText: async (text) => void copied.push(text) };
  assert.equal(setUpCopyButtons(root, { clipboard, setTimeout: (callback) => timers.push(callback) }), 1);
  assert.equal(button.hidden, false);

  await button.click();
  assert.deepEqual(copied, ['AQ==']);
  assert.equal(button.textContent, 'Copied');
  assert.equal(status.textContent, 'Copied');

  timers[0]();
  assert.equal(button.textContent, 'Copy key');
  assert.equal(status.textContent, '');
});

test('should say when the browser refuses to copy', async () => {
  const { button, status, root } = fakeCard({ copy: 'AQ==', copiedLabel: 'Copied', copyFailedLabel: 'Could not copy' });
  const clipboard = {
    writeText: async () => {
      throw new Error('denied');
    },
  };
  setUpCopyButtons(root, { clipboard, setTimeout: () => {} });
  await button.click();
  assert.equal(button.textContent, 'Could not copy');
  assert.equal(status.textContent, 'Could not copy');
});

test('should offer the channel key and the channel link to copy', () => {
  const card = read('src/components/MeshSettings.astro');
  assert.match(card, /data-copy=\{channel\.key\}/);
  assert.match(card, /data-copy=\{mesh\.share\.url\}/);
  // Hidden until the script shows them, and never printed.
  for (const tag of card.match(/<button[^>]*data-copy=[^>]*>/gs)) {
    assert.match(tag, /\shidden\s/);
    assert.match(tag, /no-print/);
  }
  assert.match(card, /role="status" data-copy-status/);
});

test('should stop every transition for visitors who ask for less motion', () => {
  const css = readStyles();
  const start = css.indexOf('@media (prefers-reduced-motion: reduce)');
  assert.notEqual(start, -1);
  const block = css.slice(start, css.indexOf('\nbody {', start));
  assert.match(block, /\*,\s*::before,\s*::after\s*\{\s*transition: none !important;/);
});
