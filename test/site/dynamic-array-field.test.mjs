// The "add another" lists in the submission form
// (src/client/form/dynamicArrayField.ts), against a fake DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDocument, h, setGlobals } from './support/fake-dom.mjs';

const { initDynamicArrayFields } = await import('../../src/client/form/dynamicArrayField.ts');

const LINKS = {
  name: 'links',
  label: 'Links',
  type: 'dynamic-array',
  subFields: [
    { name: 'label', label: 'Label <b>', type: 'text', required: true, placeholder: 'Shop' },
    { name: 'type', label: 'Type', type: 'select', options: [{ value: 'shop', label: 'Shop & more' }] },
  ],
};

function setup(t) {
  const document = new FakeDocument();
  setGlobals(t, { document });
  const list = h(document, 'div', { 'data-array-field': 'links', 'data-item-label': 'Link' });
  const add = h(document, 'button', { 'data-add-item': 'links' });
  const form = h(document, 'form', {}, list, add);
  document.body.append(form);
  const fields = initDynamicArrayFields(form, 'resource-form', [{ name: 'title', label: 'T', type: 'text' }, LINKS]);
  return { document, list, add, fields };
}

test('adding a row builds labelled controls as text, numbered by position', async (t) => {
  const { document, list, add } = setup(t);
  await add.click();
  await add.click();
  const rows = list.querySelectorAll('[data-array-item]');
  assert.equal(rows.length, 2);
  assert.equal(rows[1].getAttribute('aria-label'), 'Link 2');
  assert.equal(rows[1].querySelector('[data-remove-item]').getAttribute('aria-label'), 'Remove link 2');

  const input = rows[0].querySelector('input');
  assert.equal(input.id, 'resource-form-links-0-label');
  assert.equal(input.getAttribute('required'), '');
  assert.equal(input.getAttribute('aria-required'), 'true');
  assert.equal(input.getAttribute('placeholder'), 'Shop');
  assert.equal(rows[0].querySelector('label').getAttribute('for'), input.id);
  assert.equal(rows[0].querySelector('label').textContent, 'Label <b>*', 'a label is text, never markup');
  assert.equal(rows[0].querySelector('option').textContent, 'Shop & more');
  assert.equal(document.activeElement, rows[1].querySelector('input'), 'focus moves into the new row');
});

test('removing a row renumbers the rest, keeps ids unique and returns focus to Add', async (t) => {
  const { document, list, add } = setup(t);
  await add.click();
  await add.click();
  await list.querySelectorAll('[data-array-item]')[0].querySelector('[data-remove-item]').click();
  const rows = list.querySelectorAll('[data-array-item]');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].getAttribute('aria-label'), 'Link 1');
  assert.equal(document.activeElement, add);
  await add.click();
  assert.equal(list.querySelectorAll('input').at(-1).id, 'resource-form-links-2-label');
});

test('collect reads the typed values; reset clears every row', async (t) => {
  const { list, add, fields } = setup(t);
  assert.deepEqual(fields.collect(), {}, 'a list with no rows is left out');
  await add.click();
  list.querySelector('input').value = 'Shop';
  list.querySelector('select').value = 'shop';
  assert.deepEqual(fields.collect(), { links: [{ label: 'Shop', type: 'shop' }] });
  fields.reset();
  assert.equal(list.querySelectorAll('[data-array-item]').length, 0);
});
