// Client side of the `dynamic-array` fields in SubmissionForm.astro: the
// "Add link" style lists, one row of sub-fields per item.
//
// Rows live in the DOM and nowhere else. A row is added or removed as a single
// node, so what was typed into the other rows is never re-rendered, and submit
// reads the values straight from the inputs. Rows are built with DOM calls,
// never markup strings, so a label or option from the config is only ever text.
import { CONTROL_CLASS, type FormField } from '../../utils/form/formContract.ts';
import { element } from '../dom.ts';

// min-h/min-w-11 = a 44px tap target; the negative margin keeps the word
// lined up with the fields above it.
const REMOVE_CLASS =
  'min-h-11 min-w-11 -ml-3 px-3 inline-flex items-center rounded text-sm font-medium text-red-700 hover:text-red-800 hover:underline focus:outline-none focus:ring-2 focus:ring-red-400';

export interface DynamicArrayFields {
  /** Each field's rows as objects keyed by sub-field name; fields with no rows are left out. */
  collect(): Record<string, Record<string, string>[]>;
  /** Remove every row. */
  reset(): void;
}

// One labelled control. It has no `name`: it stays out of FormData and is read
// by collect(). It is inside the <form>, so `required` drives native
// constraint validation; `aria-required` announces it to screen readers (some
// older ATs do not map `required` on dynamically inserted nodes).
function subFieldControl(doc: Document, subField: FormField, id: string): HTMLElement {
  const wrapper = element('div', '', '', doc);
  const label = element('label', 'block text-sm font-medium text-neutral-700 mb-1', subField.label, doc);
  label.setAttribute('for', id);
  if (subField.required) {
    const mark = element('span', 'text-red-700 ml-0.5', '*', doc);
    mark.setAttribute('aria-hidden', 'true');
    label.append(mark);
  }

  let control: HTMLElement;
  if (subField.type === 'select') {
    control = element('select', CONTROL_CLASS, '', doc);
    for (const option of subField.options ?? []) {
      const node = element('option', '', option.label, doc);
      node.setAttribute('value', option.value);
      control.append(node);
    }
  } else {
    control = element('input', CONTROL_CLASS, '', doc);
    control.setAttribute('type', subField.type);
    control.setAttribute('placeholder', subField.placeholder ?? '');
  }
  control.id = id;
  control.dataset.subField = subField.name;
  if (subField.required) {
    control.setAttribute('required', '');
    control.setAttribute('aria-required', 'true');
  }

  wrapper.append(label, control);
  return wrapper;
}

// Names each row "Link 2" and its button "Remove link 2", by position.
function numberRows(container: HTMLElement): void {
  const itemLabel = container.dataset.itemLabel || 'Item';
  container.querySelectorAll<HTMLElement>('[data-array-item]').forEach((row, index) => {
    row.setAttribute('aria-label', `${itemLabel} ${index + 1}`);
    row.querySelector('[data-remove-item]')?.setAttribute('aria-label', `Remove ${itemLabel.toLowerCase()} ${index + 1}`);
  });
}

function rowValues(row: Element): Record<string, string> {
  const item: Record<string, string> = {};
  row.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-sub-field]').forEach((control) => {
    item[control.dataset.subField ?? ''] = control.value;
  });
  return item;
}

/**
 * Wire up every dynamic-array field of `form`, whose config id is `formId`.
 * It takes the form's whole field list and picks the dynamic-array ones
 * itself, because one handle serves them all (a single row counter keeps ids
 * unique); initPhotoField, by contrast, sets up one field per call. Rows are
 * built in `win`'s document, the form's. Throws, as initPhotoField does, when
 * a field's list or Add button is missing.
 */
export function initDynamicArrayFields(win: Window, form: HTMLFormElement, fields: FormField[], formId: string): DynamicArrayFields {
  const doc = win.document;
  const arrayFields = fields.filter((field) => field.type === 'dynamic-array');
  let rowCount = 0; // only ever grows, so ids stay unique after a removal

  // Each field with its list and Add button, which the build always renders.
  const slots = arrayFields.map((field) => {
    const list = form.querySelector<HTMLElement>(`[data-array-field="${field.name}"]`);
    const add = form.querySelector<HTMLElement>(`[data-add-item="${field.name}"]`);
    if (!list || !add) throw new Error(`Dynamic array field markup incomplete: ${formId} ${field.name}`);
    return { field, list, add };
  });

  function addRow({ field, list, add }: (typeof slots)[number]): HTMLElement {
    const rowId = rowCount++;
    const row = element('div', 'bg-white p-3 rounded border border-neutral-200 space-y-3', '', doc);
    row.dataset.arrayItem = '';
    row.setAttribute('role', 'group');
    for (const subField of field.subFields ?? []) {
      row.append(subFieldControl(doc, subField, `${formId}-${field.name}-${rowId}-${subField.name}`));
    }

    const remove = element('button', REMOVE_CLASS, 'Remove', doc);
    remove.type = 'button';
    remove.dataset.removeItem = '';
    remove.addEventListener('click', () => {
      row.remove();
      numberRows(list);
      // The focused button went with its row. Without this, focus falls back
      // to <body> and a keyboard user starts again from the top.
      add.focus();
    });
    row.append(remove);

    list.append(row);
    numberRows(list);
    return row;
  }

  for (const slot of slots) {
    slot.add.addEventListener('click', () => {
      // Straight into the new row, ready to type.
      addRow(slot).querySelector<HTMLElement>('input, select')?.focus();
    });
  }

  return {
    collect() {
      const result: Record<string, Record<string, string>[]> = {};
      for (const { field, list } of slots) {
        const rows = Array.from(list.querySelectorAll('[data-array-item]'), rowValues);
        if (rows.length > 0) result[field.name] = rows;
      }
      return result;
    },
    reset() {
      for (const { list } of slots) list.replaceChildren();
    },
  };
}
