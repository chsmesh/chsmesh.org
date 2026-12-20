// The header's menu button on narrow screens (src/client/mobileMenuClient.ts),
// against a fake DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDocument, FakeElement, FakeEventTarget, h } from './support/fake-dom.mjs';
import { setUpMobileMenu } from '../../src/client/mobileMenuClient.ts';

function page() {
  const document = new FakeDocument();
  const openIcon = h(document, 'svg', { 'data-menu-icon': 'open' });
  const closeIcon = h(document, 'svg', { 'data-menu-icon': 'close', class: 'hidden' });
  const button = h(document, 'button', { id: 'mobile-menu-btn', 'aria-expanded': 'false' }, openIcon, closeIcon);
  const link = h(document, 'a', { href: '/guides/' }, 'Guides');
  const menu = h(document, 'div', { id: 'mobile-menu', class: 'hidden' }, link);
  const header = h(document, 'header', {}, button, menu);
  const outside = h(document, 'p', {}, 'Body text');
  document.body.append(header, outside);

  const desktop = new FakeEventTarget();
  const win = { document, Node: FakeElement, Element: FakeElement, matchMedia: () => desktop };
  setUpMobileMenu(win);
  const isOpen = () => button.getAttribute('aria-expanded') === 'true';
  const fire = (type, event) => document.dispatch(type, event);
  return { document, button, menu, link, outside, openIcon, closeIcon, desktop, isOpen, fire };
}

test('the button opens and closes the menu and swaps its icon', async () => {
  const { button, menu, openIcon, closeIcon, isOpen, fire } = page();
  await fire('click', { target: button });
  assert.equal(isOpen(), true);
  assert.equal(menu.classList.contains('hidden'), false);
  assert.equal(openIcon.classList.contains('hidden'), true);
  assert.equal(closeIcon.classList.contains('hidden'), false);
  await fire('click', { target: button });
  assert.equal(isOpen(), false);
  assert.equal(menu.classList.contains('hidden'), true);
});

test('a click outside the header or on a menu link closes it', async () => {
  const { button, link, outside, isOpen, fire } = page();
  await fire('click', { target: button });
  await fire('click', { target: outside });
  assert.equal(isOpen(), false);
  await fire('click', { target: button });
  await fire('click', { target: link });
  assert.equal(isOpen(), false, 'a same-page link loads nothing, so the menu closes itself');
});

test('Escape closes it, returning focus to the button only from inside the header', async () => {
  const { document, button, link, outside, isOpen, fire } = page();
  await fire('click', { target: button });
  link.focus();
  await fire('keydown', { key: 'Escape' });
  assert.equal(isOpen(), false);
  assert.equal(document.activeElement, button);

  await fire('click', { target: button });
  outside.focus();
  await fire('keydown', { key: 'Escape' });
  assert.equal(isOpen(), false);
  assert.equal(document.activeElement, outside, 'focus elsewhere is left alone');
});

test('focus leaving the header closes it, but not focus leaving the window', async () => {
  const { button, link, outside, isOpen, fire } = page();
  await fire('click', { target: button });
  await fire('focusout', { target: link, relatedTarget: null });
  assert.equal(isOpen(), true);
  await fire('focusout', { target: link, relatedTarget: button });
  assert.equal(isOpen(), true);
  await fire('focusout', { target: link, relatedTarget: outside });
  assert.equal(isOpen(), false);
});

test('widening to the desktop layout closes an open menu', async () => {
  const { button, desktop, isOpen, fire } = page();
  await fire('click', { target: button });
  await desktop.dispatch('change', { matches: false });
  assert.equal(isOpen(), true);
  await desktop.dispatch('change', { matches: true });
  assert.equal(isOpen(), false);
});
