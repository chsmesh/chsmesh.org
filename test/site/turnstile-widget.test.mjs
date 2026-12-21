// The Turnstile check on a submission form (src/client/form/turnstileWidget.ts):
// nothing loads until the form is used, the widget renders once, and a used
// token is reset.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDocument, h, setGlobals } from './support/fake-dom.mjs';

const { initFormTurnstile, TOKEN_FIELD } = await import('../../src/client/form/turnstileWidget.ts');

/** A form with a Turnstile slot, inside a modal, and a fake Turnstile API. */
function setup(t, { slot = true } = {}) {
  const document = new FakeDocument();
  const rendered = [];
  const resets = [];
  const api = {
    render: (container, options) => (rendered.push({ container, options }), `widget-${rendered.length}`),
    reset: (id) => resets.push(id),
  };
  setGlobals(t, { document, window: { turnstile: api } });
  const slotNode = h(document, 'div', { 'data-turnstile': true });
  const form = h(document, 'form', {}, ...(slot ? [slotNode] : []));
  const modal = h(document, 'div', { class: 'modal' }, form);
  document.body.append(modal);
  return { document, form, modal, slotNode, rendered, resets, turnstile: initFormTurnstile(form, { siteKey: 'key', action: 'guide' }) };
}

/** Let the Turnstile script "load" (the first time only), then let promises run. */
async function loaded(document) {
  for (const script of document.head.querySelectorAll('script')) await script.dispatch('load');
  await new Promise((resolve) => setImmediate(resolve));
}

test('a form without a slot has no check', (t) => {
  assert.equal(setup(t, { slot: false }).turnstile, null);
});

test('nothing loads until the form is touched; then the widget renders once', async (t) => {
  const { document, form, slotNode, rendered } = setup(t);
  await loaded(document);
  assert.equal(rendered.length, 0, 'a page view alone never contacts Cloudflare');

  await form.dispatch('focusin');
  await loaded(document);
  assert.equal(rendered.length, 1);
  assert.equal(rendered[0].container, slotNode);
  assert.deepEqual(rendered[0].options, {
    sitekey: 'key',
    action: 'guide',
    size: 'flexible',
    theme: 'auto',
    'response-field-name': TOKEN_FIELD,
  });

  await form.dispatch('pointerdown');
  await loaded(document);
  assert.equal(rendered.length, 1);
});

test('opening the modal mounts it too', async (t) => {
  const { document, modal, rendered } = setup(t);
  await modal.dispatch('modal:open');
  await loaded(document);
  assert.equal(rendered.length, 1);
});

test('reset only touches a widget that was rendered', async (t) => {
  const { document, turnstile, resets } = setup(t);
  turnstile.reset();
  assert.deepEqual(resets, []);
  turnstile.mount();
  await loaded(document);
  turnstile.reset();
  assert.deepEqual(resets, ['widget-1']);
});

test('a failed download is remembered, tried again on the next mount, and forgotten once it loads', async (t) => {
  const { form, rendered } = setup(t);
  let attempts = 0;
  let succeed = false;
  const turnstile = initFormTurnstile(form, {
    siteKey: 'key',
    action: 'guide',
    load: async () => {
      attempts++;
      if (!succeed) throw new Error('Turnstile did not load');
    },
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  assert.equal(turnstile.failed(), false);
  turnstile.mount();
  await settle();
  assert.equal(turnstile.failed(), true, 'a blocked script is remembered');
  turnstile.mount();
  await settle();
  assert.equal(attempts, 2, 'each mount tries again');
  succeed = true;
  turnstile.mount();
  await settle();
  assert.equal(turnstile.failed(), false);
  assert.equal(rendered.length, 1);
});
