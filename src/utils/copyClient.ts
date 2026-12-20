// Copy buttons: `<button data-copy="text to copy" data-copied-label="Copied" hidden>`.
//
// A button starts `hidden` and is shown only where the browser can copy, so
// nobody is offered a button that does nothing (no JavaScript, an old browser,
// a page not served over HTTPS). After a copy the button says so for a moment,
// and so does the nearest `[data-copy-status]` (a live region), for a screen
// reader.

/** How long a button keeps its "Copied" label. */
export const COPIED_MS = 2000;

/**
 * @param {ParentNode} [root]
 * @param {{ clipboard?: { writeText?: (text: string) => Promise<void> }, setTimeout?: typeof setTimeout }} [options]
 * @returns {number} how many buttons were set up
 */
export function setUpCopyButtons(root = document, options = {}) {
  const clipboard = options.clipboard ?? globalThis.navigator?.clipboard;
  const later = options.setTimeout ?? setTimeout;
  if (typeof clipboard?.writeText !== 'function') return 0;

  /** @type {HTMLButtonElement[]} */
  const buttons = [...root.querySelectorAll('button[data-copy]')];
  for (const button of buttons) {
    const label = button.textContent;
    button.hidden = false;
    button.addEventListener('click', async () => {
      const status = button.closest('[data-copy-scope]')?.querySelector('[data-copy-status]');
      let message = button.dataset.copiedLabel ?? '';
      try {
        await clipboard.writeText(button.dataset.copy ?? '');
      } catch {
        // Refused (permissions, or the page lost focus): say so instead.
        message = button.dataset.copyFailedLabel ?? '';
      }
      if (!message) return;
      button.textContent = message;
      if (status) status.textContent = message;
      later(() => {
        button.textContent = label;
        if (status) status.textContent = '';
      }, COPIED_MS);
    });
  }
  return buttons.length;
}
