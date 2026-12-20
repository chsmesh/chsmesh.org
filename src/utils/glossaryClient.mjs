// Browser side of the glossary: the definition tooltips on auto-linked terms
// in guides, and the search box on /glossary/. Both pages work without it. A
// term's tooltip still opens on hover and focus (src/styles/glossary.css),
// and /glossary/ simply lists every entry.

/**
 * Whether an entry matches what was typed. Every word of the query has to
 * appear somewhere in the entry's search text; an empty query matches all.
 *
 * @param {string} searchText Lower-cased, from glossarySearchText().
 * @param {string} query As typed.
 * @returns {boolean}
 */
export function glossaryMatches(searchText, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return words.every((word) => searchText.includes(word));
}

/**
 * Tooltip behaviour the stylesheet cannot provide:
 *
 * - The tooltip is moved under its term. The stylesheet can only pin it to
 *   the left edge of the paragraph, which leaves plain text between a term
 *   further along the line and its tooltip; crossing that would close it.
 * - Escape hides the tooltip that is showing (WCAG 1.4.13) without moving
 *   focus. It comes back the next time the term is hovered or focused.
 * - On a touch screen the first tap on a term shows its definition instead of
 *   leaving the guide; a second tap follows the link. A tap anywhere else
 *   closes it.
 *
 * The state lives in `data-tip` on the link ("open" or "closed"), which
 * src/styles/glossary.css reads. Listeners are delegated, so links added or changed later
 * (the handbook rewrites their hrefs) need nothing extra.
 *
 * @param {Document} [doc]
 */
export function enhanceGlossaryTooltips(doc = document) {
  doc.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') dismissShowing(doc);
  });

  // A dismissed tooltip stays away until the term is pointed at or focused
  // afresh. Neither event bubbles, hence the capture phase.
  for (const type of ['pointerenter', 'focus', 'blur']) {
    doc.addEventListener(type, (event) => rearm(event.target, type !== 'blur'), true);
  }

  // `click` does not say what kind of pointer made it in every browser, so
  // remember the last one that went down.
  let lastPointer = 'mouse';
  doc.addEventListener('pointerdown', (event) => (lastPointer = event.pointerType), true);
  doc.addEventListener('click', (event) => onClick(doc, event, lastPointer));
}

const TERM = 'a.glossary-term[aria-describedby]';

/** @param {EventTarget | null} target @returns {HTMLAnchorElement | null} */
const termAt = (target) => (target instanceof Element ? /** @type {HTMLAnchorElement | null} */ (target.closest(TERM)) : null);

/** @param {Element} term */
function tipOf(term) {
  const tip = term.nextElementSibling;
  return tip?.classList.contains('glossary-tip') ? tip : null;
}

/** @param {Element} term */
const isShowing = (term) =>
  term.getAttribute('data-tip') !== 'closed' &&
  (term.matches(':hover, :focus-visible, [data-tip="open"]') || Boolean(tipOf(term)?.matches(':hover')));

/**
 * Line the tooltip up under the end of its term, kept inside the box it is
 * positioned in. Only works while it is showing: it has no size before.
 *
 * @param {Element} term
 */
function place(term) {
  const tip = /** @type {HTMLElement | null} */ (tipOf(term));
  const frame = tip?.offsetParent;
  if (!tip || !frame || tip.offsetWidth === 0) return;
  // The tooltip sits on the line the term ends on, so measure that part of
  // a term that wraps onto two lines.
  const end = [...term.getClientRects()].at(-1);
  if (!end) return;
  const wanted = end.left - frame.getBoundingClientRect().left - frame.clientLeft;
  const room = frame.clientWidth - tip.offsetWidth;
  tip.style.left = `${Math.max(0, Math.min(wanted, room))}px`;
}

/** Close tooltips opened by a tap. @param {Document} doc @param {Element | null} [except] */
function closeTapped(doc, except = null) {
  for (const term of doc.querySelectorAll(`${TERM}[data-tip="open"]`)) {
    if (term !== except) term.removeAttribute('data-tip');
  }
}

/** Escape: hide whichever tooltip is showing. @param {Document} doc */
function dismissShowing(doc) {
  for (const term of doc.querySelectorAll(TERM)) {
    if (isShowing(term)) term.setAttribute('data-tip', 'closed');
  }
}

/** A term pointed at, focused or left: forget a dismissal. @param {EventTarget | null} target @param {boolean} showing */
function rearm(target, showing) {
  if (!(target instanceof Element) || !target.matches(TERM)) return;
  if (target.getAttribute('data-tip') === 'closed') target.removeAttribute('data-tip');
  if (showing) place(target);
}

/** @param {Document} doc @param {MouseEvent} event @param {string} pointerType */
function onClick(doc, event, pointerType) {
  const term = termAt(event.target);
  if (!term) {
    const inTip = event.target instanceof Element && event.target.closest('.glossary-tip');
    if (!inTip) closeTapped(doc);
    return;
  }
  closeTapped(doc, term);
  const touch = pointerType === 'touch' || pointerType === 'pen';
  if (!touch || term.getAttribute('data-tip') === 'open' || !tipOf(term)) return;
  // First tap: show the definition and stay on the page.
  event.preventDefault();
  term.setAttribute('data-tip', 'open');
  place(term);
}

/**
 * The search box on /glossary/. Hides the entries that do not match, the
 * letter headings left with nothing under them, and dims those letters in the
 * A-Z bar. A link to an entry that the search has hidden clears the search
 * first, so "Related" links and links from guides always arrive.
 *
 * @param {HTMLElement} root The element holding the search box and the list.
 * @param {Window} [win]
 */
export function enhanceGlossarySearch(root, win = window) {
  const doc = win.document;
  /** @type {HTMLElement | null} */
  const box = root.querySelector('[data-glossary-search]');
  /** @type {HTMLInputElement | null} */
  const input = root.querySelector('[data-glossary-input]');
  /** @type {HTMLElement | null} */
  const status = root.querySelector('[data-glossary-status]');
  /** @type {HTMLElement[]} */
  const entries = [...root.querySelectorAll('[data-glossary-entry]')];
  /** @type {HTMLElement[]} */
  const sections = [...root.querySelectorAll('[data-glossary-section]')];
  if (!box || !input || entries.length === 0) return;

  const countText = box.dataset.count ?? '';
  const emptyText = box.dataset.empty ?? '';

  const apply = () => {
    const query = input.value.trim();
    let shown = 0;
    for (const entry of entries) {
      const match = glossaryMatches(entry.dataset.glossaryEntry ?? '', query);
      entry.hidden = !match;
      if (match) shown += 1;
    }
    for (const section of sections) {
      const empty = !section.querySelector('[data-glossary-entry]:not([hidden])');
      section.hidden = empty;
      const heading = section.querySelector('h2[id]');
      const link = heading && root.querySelector(`.glossary-index a[href="#${heading.id}"]`);
      if (!link) continue;
      // Still focusable, so the bar does not change shape under a keyboard
      // user; the click handler below ignores it while it is dimmed.
      if (empty) link.setAttribute('aria-disabled', 'true');
      else link.removeAttribute('aria-disabled');
    }
    if (status) {
      if (!query) status.textContent = '';
      else if (shown === 0) status.textContent = emptyText;
      else status.textContent = countText.replace('{count}', String(shown)).replace('{total}', String(entries.length));
    }
  };

  /** Clear the search if it is hiding the element the address points at. */
  const revealTarget = () => {
    let id = win.location.hash.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {
      // A malformed escape: use the fragment as written.
    }
    const target = id ? doc.getElementById(id) : null;
    if (!target || !root.contains(target) || !target.closest('[hidden]')) return;
    input.value = '';
    apply();
    target.scrollIntoView();
  };

  input.addEventListener('input', apply);
  root.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('.glossary-index a[aria-disabled="true"]') : null;
    if (link) event.preventDefault();
  });
  win.addEventListener('hashchange', revealTarget);

  box.hidden = false;
  // A browser may restore the box's text on reload or Back.
  apply();
  revealTarget();
}
