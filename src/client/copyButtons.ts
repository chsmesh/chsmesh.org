// Copy buttons: `<button data-copy="text to copy" data-copied-label="Copied" hidden>`.
//
// A button starts `hidden` and is shown only where the browser can copy, so
// nobody is offered a button that does nothing (no JavaScript, an old browser,
// a page not served over HTTPS). After a copy the button says so for a moment,
// and so does the nearest `[data-copy-status]` (a live region), for a screen
// reader.

/** How long a button keeps its "Copied" label. */
const COPIED_MS = 2000;

/** The parts of `window` the buttons use: the clipboard and a timer. */
export type CopyWindow = Pick<Window, 'setTimeout' | 'clearTimeout'> & { document: ParentNode; navigator?: { clipboard?: Partial<Pick<Clipboard, 'writeText'>> } };

/** Set up the buttons under `root` (default: `win`'s whole page). Returns how many were set up. */
export function setUpCopyButtons({ win = window, root = win.document }: { win?: CopyWindow; root?: ParentNode } = {}): number {
  const clipboard = win.navigator?.clipboard;
  const writeText = clipboard?.writeText?.bind(clipboard);
  if (typeof writeText !== 'function') return 0;

  const buttons = [...root.querySelectorAll<HTMLButtonElement>('button[data-copy]')];
  for (const button of buttons) {
    const label = button.textContent;
    // One restore timer per button: a second click restarts it, so an earlier
    // click's timer can't cut the latest "Copied" short.
    let restore: number | undefined;
    button.hidden = false;
    button.addEventListener('click', async () => {
      const status = button.closest('[data-copy-scope]')?.querySelector('[data-copy-status]');
      let message = button.dataset.copiedLabel ?? '';
      try {
        await writeText(button.dataset.copy ?? '');
      } catch {
        // Refused (permissions, or the page lost focus): say so instead.
        message = button.dataset.copyFailedLabel ?? '';
      }
      if (!message) return;
      button.textContent = message;
      if (status) status.textContent = message;
      win.clearTimeout(restore);
      restore = win.setTimeout(() => {
        button.textContent = label;
        if (status) status.textContent = '';
      }, COPIED_MS);
    });
  }
  return buttons.length;
}
