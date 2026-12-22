// Opening and closing a dialog (src/client/modal.ts, behind Modal.astro)
// against a fake DOM: the `modal:open` event, focus moving in and staying in,
// Escape and the close controls, the inert page behind, and focus going back.
// test/build/client-markup.test.mjs checks the built pages carry the same
// attributes as the fake page below.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDocument, FakeElement, h } from './support/fake-dom.mjs';

const { setUpModals, FOCUS_DELAY_MS } = await import('../../src/client/modal.ts');

/** A page with a header, an opener button and a modal holding a form, as Modal.astro renders it. */
function page(t, { withForm = true } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const document = new FakeDocument();
  const header = h(document, 'header', {}, h(document, 'a', { href: '/' }, 'Home'));
  const opener = h(document, 'button', { 'data-modal-open': 'guide-modal' }, 'Submit a guide');
  const backdrop = h(document, 'div', { class: 'modal-backdrop', 'data-modal-close': 'guide-modal' });
  const close = h(document, 'button', { type: 'button', class: 'modal-close', 'data-modal-close': 'guide-modal' });
  const title = h(document, 'h2', { 'data-modal-title': true }, 'Submit a guide');
  const field = h(document, 'input', { name: 'title' });
  const hiddenField = h(document, 'input', { type: 'hidden', name: 'token' });
  const submit = h(document, 'button', { type: 'submit' }, 'Send');
  const content = withForm
    ? h(document, 'form', { id: 'guide-form' }, title, hiddenField, field, submit)
    : h(document, 'div', {}, title, h(document, 'a', { href: '/guides/' }, 'Guides'));
  const modal = h(
    document,
    'div',
    { id: 'guide-modal', class: 'modal hidden', role: 'dialog', 'aria-modal': 'true' },
    backdrop,
    h(document, 'div', { class: 'modal-content' }, close, content)
  );
  const main = h(document, 'main', {}, opener, h(document, 'div', {}, modal), h(document, 'p', {}, 'Text'));
  const script = h(document, 'script', { src: '/x.js' });
  document.body.append(header, main, script);

  const tracked = [];
  // Only `win` is handed in: no globals are faked, so a stray use of one fails.
  const win = {
    document,
    HTMLElement: FakeElement,
    CustomEvent,
    // Read when called, so it is the mocked timer.
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    umami: { track: (name, data) => tracked.push([name, data]) },
  };
  setUpModals({ win });

  const isOpen = () => !modal.classList.contains('hidden');
  const settle = () => t.mock.timers.tick(FOCUS_DELAY_MS);
  const key = async (key, shiftKey = false) => {
    let prevented = false;
    await document.dispatch('keydown', { key, shiftKey, preventDefault: () => (prevented = true) });
    return prevented;
  };
  /** Click the opener the way a person does: it has focus first. */
  const open = async () => {
    opener.focus();
    await opener.click();
    settle();
  };
  return { document, header, main, opener, modal, backdrop, close, title, field, submit, script, tracked, isOpen, settle, key, open };
}

test('the opener shows the dialog, names it after its title and records the form opening', async (t) => {
  const { document, modal, title, opener, tracked, isOpen } = page(t);
  assert.equal(modal.getAttribute('aria-labelledby'), 'guide-modal-title');
  assert.equal(title.id, 'guide-modal-title');
  opener.focus();
  await opener.click();
  assert.equal(isOpen(), true);
  assert.equal(document.body.classList.contains('modal-open'), true);
  assert.deepEqual(tracked, [['form-open', { form: 'guide-form' }]]);
});

test('modal:open fires before focus moves in, then focus lands on the first field', async (t) => {
  const { document, modal, opener, field, settle } = page(t);
  const seen = [];
  modal.addEventListener('modal:open', () => seen.push(document.activeElement));
  opener.focus();
  await opener.click();
  assert.deepEqual(seen, [opener], 'listeners run while the opener still has focus');
  assert.equal(document.activeElement, opener, 'focus waits a moment');
  settle();
  assert.equal(document.activeElement, field, 'the hidden input is skipped');
});

test('with no form field, focus goes to the close button', async (t) => {
  const { document, close, open } = page(t, { withForm: false });
  await open();
  assert.equal(document.activeElement, close);
});

test('Tab and Shift+Tab wrap around inside the dialog', async (t) => {
  const { document, close, submit, header, key, open } = page(t);
  await open();
  submit.focus();
  assert.equal(await key('Tab'), true);
  assert.equal(document.activeElement, close, 'Tab from the last control goes to the first');
  assert.equal(await key('Tab', true), true);
  assert.equal(document.activeElement, submit, 'Shift+Tab from the first goes to the last');

  header.querySelector('a').focus();
  await key('Tab');
  assert.equal(document.activeElement, close, 'focus outside the dialog is brought back in');
});

test('Tab in the middle of the dialog is left to the browser', async (t) => {
  const { document, field, key, open } = page(t);
  await open();
  assert.equal(await key('Tab'), false);
  assert.equal(document.activeElement, field);
});

test('the page behind is inert while open, and only what was made inert is restored', async (t) => {
  const { header, main, opener, script, modal, open, close } = page(t);
  const alreadyInert = h(main.ownerDocument, 'aside', {});
  alreadyInert.inert = true;
  main.append(alreadyInert);
  await open();
  assert.equal(header.inert, true);
  assert.equal(opener.inert, true);
  assert.equal(main.querySelector('p').inert, true);
  assert.equal(main.inert, undefined, 'an ancestor of the dialog stays usable');
  assert.equal(modal.inert, undefined);
  assert.equal(script.inert, undefined, 'scripts are left alone');
  await close.click();
  assert.equal(header.inert, false);
  assert.equal(opener.inert, false);
  assert.equal(alreadyInert.inert, true, 'something inert before opening stays inert');
});

test('Escape closes the dialog and gives focus back to the opener', async (t) => {
  const { document, modal, opener, isOpen, key, open } = page(t);
  const closed = [];
  modal.addEventListener('modal:close', (event) => closed.push(event.type));
  await open();
  await key('Escape');
  assert.equal(isOpen(), false);
  assert.equal(document.body.classList.contains('modal-open'), false);
  assert.equal(document.activeElement, opener);
  assert.deepEqual(closed, ['modal:close']);
  await key('Escape');
  assert.deepEqual(closed, ['modal:close'], 'a closed dialog does not close again');
});

test('the close button and the backdrop close it', async (t) => {
  const { document, opener, close, backdrop, isOpen, open } = page(t);
  await open();
  await close.click();
  assert.equal(isOpen(), false);
  assert.equal(document.activeElement, opener);
  await open();
  await backdrop.click();
  assert.equal(isOpen(), false);
});

test('keys do nothing while no dialog is open', async (t) => {
  const { key } = page(t);
  assert.equal(await key('Tab'), false);
});

test('opening a dialog that is already open changes nothing, so closing still restores the page', async (t) => {
  const { document, header, opener, field, modal, close, tracked, open, settle } = page(t);
  const opened = [];
  modal.addEventListener('modal:open', (event) => opened.push(event.type));
  await open();
  assert.equal(document.activeElement, field);
  // A second click on an opener while the dialog is up (a script, or a
  // browser that does not honour `inert`).
  await opener.click();
  settle();
  assert.deepEqual(opened, ['modal:open'], 'modal:open fires once');
  assert.equal(tracked.length, 1, 'and the form-open event is recorded once');
  await close.click();
  assert.equal(header.inert, false, 'the page behind is usable again');
  assert.equal(document.activeElement, opener, 'focus goes back to the real opener');
});
