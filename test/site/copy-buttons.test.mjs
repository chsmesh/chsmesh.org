// The copy buttons on the mesh settings card (src/client/copyButtons.ts).
// test/build/client-markup.test.mjs checks the card's built markup.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setUpCopyButtons } from '../../src/client/copyButtons.ts';
import { readStyles } from './support/styles.mjs';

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
  return { button, status, document: { querySelectorAll: () => [button] } };
}

/** A window with `clipboard`, whose pending timers go into `timers` (cleared ones are removed). */
function fakeWindow(document, clipboard, timers = []) {
  const ids = new Map();
  let next = 0;
  return {
    document,
    navigator: { clipboard },
    setTimeout: (callback) => {
      next += 1;
      ids.set(next, callback);
      timers.push(callback);
      return next;
    },
    clearTimeout: (id) => {
      const callback = ids.get(id);
      if (!callback) return;
      ids.delete(id);
      timers.splice(timers.indexOf(callback), 1);
    },
  };
}

test('should leave the buttons hidden where the browser cannot copy', () => {
  const { button, document } = fakeCard({ copy: 'AQ==' });
  assert.equal(setUpCopyButtons({ win: fakeWindow(document, {}) }), 0);
  assert.equal(setUpCopyButtons({ win: fakeWindow(document, undefined) }), 0);
  assert.equal(button.hidden, true);
});

test('should copy the value, say so, then put the label back', async () => {
  const { button, status, document } = fakeCard({ copy: 'AQ==', copiedLabel: 'Copied' });
  const copied = [];
  const timers = [];
  const clipboard = { writeText: async (text) => void copied.push(text) };
  assert.equal(setUpCopyButtons({ win: fakeWindow(document, clipboard, timers) }), 1);
  assert.equal(button.hidden, false);

  await button.click();
  assert.deepEqual(copied, ['AQ==']);
  assert.equal(button.textContent, 'Copied');
  assert.equal(status.textContent, 'Copied');

  timers[0]();
  assert.equal(button.textContent, 'Copy key');
  assert.equal(status.textContent, '');
});

test('should give a repeated click the full "Copied" time', async () => {
  const { button, status, document } = fakeCard({ copy: 'AQ==', copiedLabel: 'Copied' });
  const timers = [];
  setUpCopyButtons({ win: fakeWindow(document, { writeText: async () => {} }, timers) });

  await button.click();
  await button.click();
  // The first click's restore was cancelled, so only the second one is left.
  assert.equal(timers.length, 1);
  assert.equal(button.textContent, 'Copied');
  timers[0]();
  assert.equal(button.textContent, 'Copy key');
  assert.equal(status.textContent, '');
});

test('should say when the browser refuses to copy', async () => {
  const { button, status, document } = fakeCard({ copy: 'AQ==', copiedLabel: 'Copied', copyFailedLabel: 'Could not copy' });
  const clipboard = {
    writeText: async () => {
      throw new Error('denied');
    },
  };
  setUpCopyButtons({ win: fakeWindow(document, clipboard) });
  await button.click();
  assert.equal(button.textContent, 'Could not copy');
  assert.equal(status.textContent, 'Could not copy');
});

test('should stop every transition for visitors who ask for less motion', () => {
  const css = readStyles();
  const start = css.indexOf('@media (prefers-reduced-motion: reduce)');
  assert.notEqual(start, -1);
  const block = css.slice(start, css.indexOf('\nbody {', start));
  assert.match(block, /\*,\s*::before,\s*::after\s*\{\s*transition: none !important;/);
});
