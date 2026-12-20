// The header's menu button below the `lg` breakpoint (src/layouts/Layout.astro):
// `#mobile-menu-btn` opens and closes `#mobile-menu`. The menu closes on
// Escape, on a click outside the header or on one of its links, and when focus
// moves out of the header.

const DESKTOP_QUERY = '(min-width: 1024px)'; // Tailwind `lg`, where the menu button disappears

/** @param {Window} [win] */
export function setUpMobileMenu(win = window) {
  const doc = win.document;

  const getMenu = () => {
    const button = doc.getElementById('mobile-menu-btn');
    const menu = doc.getElementById('mobile-menu');
    return button && menu ? { button, menu } : null;
  };

  const isOpen = () => getMenu()?.button.getAttribute('aria-expanded') === 'true';

  /** @param {boolean} open @param {{ returnFocus?: boolean }} [options] */
  function setOpen(open, { returnFocus = false } = {}) {
    const parts = getMenu();
    if (!parts) return;
    const { button, menu } = parts;
    menu.classList.toggle('hidden', !open);
    button.setAttribute('aria-expanded', String(open));
    button.querySelector('[data-menu-icon="open"]')?.classList.toggle('hidden', open);
    button.querySelector('[data-menu-icon="close"]')?.classList.toggle('hidden', !open);
    if (returnFocus) button.focus();
  }

  /** @param {EventTarget | null} node */
  const inHeader = (node) => node instanceof win.Node && Boolean(getMenu()?.button.closest('header')?.contains(node));

  doc.addEventListener('click', (event) => {
    const target = event.target instanceof win.Element ? event.target : null;
    if (target?.closest('#mobile-menu-btn')) {
      setOpen(!isOpen());
    } else if (isOpen() && (!inHeader(target) || target?.closest('#mobile-menu a'))) {
      // Outside the header, or a menu link (which matters for a same-page
      // link, where no new page load closes the menu).
      setOpen(false);
    }
  });

  doc.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !isOpen()) return;
    // Only pull focus back to the button if it was in the menu or on the
    // button: Escape pressed elsewhere should not move the user.
    setOpen(false, { returnFocus: inHeader(doc.activeElement) });
  });

  doc.addEventListener('focusout', (event) => {
    if (!isOpen() || !inHeader(event.target)) return;
    // relatedTarget is null when focus leaves the document (another window or
    // tab); the menu stays open for that.
    if (event.relatedTarget && !inHeader(event.relatedTarget)) setOpen(false);
  });

  // Past the `lg` breakpoint the button is gone, so an open menu would be left
  // with aria-expanded="true" on a control nobody can reach.
  win.matchMedia(DESKTOP_QUERY).addEventListener('change', (event) => {
    if (event.matches) setOpen(false);
  });
}
