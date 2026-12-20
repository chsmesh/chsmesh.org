import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

/** A document that records the scripts added to it. */
function fakeDocument() {
  const scripts = [];
  return {
    scripts,
    head: { append: (script) => scripts.push(script) },
    createElement: () => {
      const listeners = {};
      const script = {
        src: '',
        removed: false,
        addEventListener: (type, listener) => (listeners[type] = listener),
        remove: () => (script.removed = true),
        fire: (type) => listeners[type](),
      };
      return script;
    },
  };
}

// The module keeps one promise for the page, so each test loads its own copy.
let copy = 0;
const load = async () => import(`../../src/client/form/turnstileClient.ts?copy=${copy++}`);

test('should add the Turnstile script once, however many forms ask', async () => {
  const { loadTurnstile, TURNSTILE_SRC } = await load();
  const doc = fakeDocument();
  const first = loadTurnstile(doc);
  const second = loadTurnstile(doc);
  assert.equal(first, second);
  assert.equal(doc.scripts.length, 1);
  assert.equal(doc.scripts[0].src, TURNSTILE_SRC);
  doc.scripts[0].fire('load');
  await first;
  loadTurnstile(doc);
  assert.equal(doc.scripts.length, 1);
});

test('should try again after a failed download', async () => {
  const { loadTurnstile } = await load();
  const doc = fakeDocument();
  const failed = loadTurnstile(doc);
  doc.scripts[0].fire('error');
  await assert.rejects(failed);
  assert.equal(doc.scripts[0].removed, true);
  loadTurnstile(doc);
  assert.equal(doc.scripts.length, 2);
});

test('should load Turnstile from the origin the CSP allows, without rendering by itself', async () => {
  const { TURNSTILE_SRC } = await load();
  const url = new URL(TURNSTILE_SRC);
  assert.equal(url.searchParams.get('render'), 'explicit');
  const headers = read('security-headers.conf');
  const origin = url.origin.replaceAll('.', '\\.');
  assert.match(headers, new RegExp(`script-src[^;]*\\s${origin}[\\s;]`));
  assert.match(headers, new RegExp(`frame-src[^;]*\\s${origin}[\\s;]`));
});

test('should load Turnstile only from the form script', () => {
  assert.doesNotMatch(read('src/layouts/Layout.astro'), /challenges\.cloudflare\.com|turnstile/i);
  assert.match(read('src/client/form/formTurnstile.ts'), /loadTurnstile\(\)/);
  assert.match(read('src/client/form/submissionFormClient.ts'), /initFormTurnstile\(/);
});
