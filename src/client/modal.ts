// Browser side of Modal.astro: opening and closing dialogs, keeping focus
// inside the open one, making the page behind it inert, and giving focus back
// to whatever opened it. Each open fires `modal:open` on the dialog (and each
// close `modal:close`) for what it holds: SubmissionForm clears its messages
// and mounts its Turnstile check on `modal:open`.
import { track } from './analytics.ts';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

// How long after opening focus moves into the dialog.
export const FOCUS_DELAY_MS = 100;

// Remembers which element opened each modal so focus can be restored on close.
const openerByModal = new WeakMap<HTMLElement, HTMLElement>();

// What each open modal made inert, so closing undoes exactly that.
const inertedByModal = new WeakMap<HTMLElement, HTMLElement[]>();

function getFocusable(modal: HTMLElement): HTMLElement[] {
  return Array.from(modal.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.getClientRects().length > 0,
  );
}

// `aria-modal` only asks assistive tech to ignore the page behind; `inert`
// makes the browser do it, for pointer, keyboard and screen reader alike.
// The modal is not a child of <body>, so this walks up from it and takes
// every sibling on the way.
function setBackgroundInert(modal: HTMLElement, inert: boolean) {
  if (!inert) {
    inertedByModal.get(modal)?.forEach((element) => {
      element.inert = false;
    });
    inertedByModal.delete(modal);
    return;
  }
  const inerted: HTMLElement[] = [];
  const { body } = modal.ownerDocument;
  for (let node: HTMLElement = modal; node !== body && node.parentElement; node = node.parentElement) {
    for (const sibling of Array.from(node.parentElement.children)) {
      if (sibling === node || !(sibling instanceof HTMLElement) || sibling.inert) continue;
      if (['SCRIPT', 'STYLE', 'LINK', 'TEMPLATE'].includes(sibling.tagName)) continue;
      sibling.inert = true;
      inerted.push(sibling);
    }
  }
  inertedByModal.set(modal, inerted);
}

// Name a dialog that was not given one after its title.
function nameDialog(modal: HTMLElement) {
  if (modal.hasAttribute('aria-labelledby') || modal.hasAttribute('aria-label')) return;
  const title = modal.querySelector<HTMLElement>('[data-modal-title], h1, h2, h3, h4, h5, h6');
  if (!title) return;
  if (!title.id) title.id = `${modal.id}-title`;
  modal.setAttribute('aria-labelledby', title.id);
}

export function openModal(modal: HTMLElement) {
  const opener = modal.ownerDocument.activeElement;
  if (opener instanceof HTMLElement) {
    openerByModal.set(modal, opener);
  } else {
    openerByModal.delete(modal);
  }

  modal.classList.remove('hidden');
  modal.ownerDocument.body.classList.add('modal-open');
  setBackgroundInert(modal, true);
  // For what the dialog holds: a form clears the messages of its last visit.
  modal.dispatchEvent(new CustomEvent('modal:open'));

  // Move focus into the dialog: first visible form control if there is one,
  // else the first focusable element (the close button), else the dialog itself.
  const focusable = getFocusable(modal);
  const firstField = focusable.find((el) => ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
  const target = firstField ?? focusable[0] ?? modal;
  if (target === modal && !modal.hasAttribute('tabindex')) {
    modal.setAttribute('tabindex', '-1');
  }
  setTimeout(() => target.focus(), FOCUS_DELAY_MS);
}

export function closeModal(modal: HTMLElement) {
  if (modal.classList.contains('hidden')) return;
  modal.classList.add('hidden');
  modal.ownerDocument.body.classList.remove('modal-open');
  // Before focus goes back: the opener is inert until this runs.
  setBackgroundInert(modal, false);
  modal.dispatchEvent(new CustomEvent('modal:close'));

  // Restore focus to whatever opened the modal.
  const opener = openerByModal.get(modal);
  openerByModal.delete(modal);
  if (opener && opener.isConnected) {
    opener.focus();
  }
}

// Keep Tab / Shift+Tab inside the open dialog.
function trapFocus(modal: HTMLElement, e: KeyboardEvent) {
  const focusable = getFocusable(modal);
  const first = focusable[0];
  const last = focusable.at(-1);
  if (!first || !last) {
    e.preventDefault();
    return;
  }

  const active = modal.ownerDocument.activeElement;

  if (!(active instanceof HTMLElement) || !modal.contains(active)) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
    return;
  }

  if (e.shiftKey && active === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}

/** Dialogs are found by id in `win`'s page, and Escape and Tab are heard anywhere in it. */
export function setUpModals({ win = window }: { win?: Window } = {}) {
  const doc = win.document;
  doc.querySelectorAll<HTMLElement>('.modal[role="dialog"]').forEach(nameDialog);

  // Open modal
  doc.querySelectorAll('[data-modal-open]').forEach((trigger) => {
    trigger.addEventListener('click', () => {
      const modalId = trigger.getAttribute('data-modal-open');
      const modal = modalId ? doc.getElementById(modalId) : null;
      if (modal) {
        openModal(modal);
        // Same id that SubmissionForm sends with form-submit, so the two match up.
        const form = modal.querySelector('form');
        if (form) track('form-open', { form: form.id });
      }
    });
  });

  // Close modal (close button and backdrop)
  doc.querySelectorAll('[data-modal-close]').forEach((trigger) => {
    trigger.addEventListener('click', () => {
      const modalId = trigger.getAttribute('data-modal-close');
      const modal = modalId ? doc.getElementById(modalId) : null;
      if (modal) {
        closeModal(modal);
      }
    });
  });

  // Escape closes, Tab stays trapped inside the open dialog
  doc.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' && e.key !== 'Tab') return;

    const openModalEl = doc.querySelector<HTMLElement>('.modal:not(.hidden)');
    if (!openModalEl) return;

    if (e.key === 'Escape') {
      closeModal(openModalEl);
    } else {
      trapFocus(openModalEl, e);
    }
  });
}
