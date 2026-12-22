// Browser side of the glossary: the definition tooltips on auto-linked terms
// in guides, and the search box on /glossary/. Both pages work without it. A
// term's tooltip still opens on hover and focus (src/styles/glossary.css),
// and /glossary/ simply lists every entry.
import { decodeFragment } from '../utils/href.ts';
import type { PageWindow } from './dom.ts';

/**
 * Whether an entry matches what was typed. Every word of the query has to
 * appear somewhere in the entry's search text; an empty query matches all.
 * `searchText` is lower-cased, from glossarySearchText(); `query` is as typed.
 */
export function glossaryMatches(searchText: string, query: string): boolean {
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
 */
export function setUpGlossaryTooltips({ win = window }: { win?: PageWindow } = {}) {
  const doc = win.document;
  doc.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') dismissShowing(doc);
  });

  // A dismissed tooltip stays away until the term is pointed at or focused
  // afresh, and the tooltip that shows is lined up under its term. Neither
  // event bubbles, hence the capture phase.
  for (const type of ['pointerenter', 'focus', 'blur']) {
    doc.addEventListener(
      type,
      (event) => {
        const term = forgetDismissal(win, event.target);
        if (term && type !== 'blur') positionTooltip(term);
      },
      true
    );
  }

  // `click` does not say what kind of pointer made it in every browser, so
  // remember the last one that went down.
  let lastPointer = 'mouse';
  doc.addEventListener('pointerdown', (event) => (lastPointer = event.pointerType), true);
  doc.addEventListener('click', (event) => toggleTappedTooltip(win, event, lastPointer));
}

const TERM = 'a.glossary-term[aria-describedby]';

const termAt = (win: PageWindow, target: EventTarget | null) =>
  target instanceof win.Element ? target.closest<HTMLAnchorElement>(TERM) : null;

function tipOf(term: Element): HTMLElement | null {
  const tip = term.nextElementSibling;
  // The tooltip is the <span> rehypeGlossaryLinks.ts puts after the term.
  return tip?.classList.contains('glossary-tip') ? (tip as HTMLElement) : null;
}

const isShowing = (term: Element) =>
  term.getAttribute('data-tip') !== 'closed' &&
  (term.matches(':hover, :focus-visible, [data-tip="open"]') || Boolean(tipOf(term)?.matches(':hover')));

/**
 * Line the tooltip up under the end of its term, kept inside the box it is
 * positioned in. Only works while it is showing: it has no size before.
 */
function positionTooltip(term: Element) {
  const tip = tipOf(term);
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

/** Close tooltips opened by a tap. */
function closeTapped(doc: Document, except: Element | null = null) {
  for (const term of doc.querySelectorAll(`${TERM}[data-tip="open"]`)) {
    if (term !== except) term.removeAttribute('data-tip');
  }
}

/** Escape: hide whichever tooltip is showing. */
function dismissShowing(doc: Document) {
  for (const term of doc.querySelectorAll(TERM)) {
    if (isShowing(term)) term.setAttribute('data-tip', 'closed');
  }
}

/**
 * A term pointed at, focused or left: forget an Escape that hid its tooltip.
 * Returns the term, or null when `target` is not one.
 */
function forgetDismissal(win: PageWindow, target: EventTarget | null): Element | null {
  if (!(target instanceof win.Element) || !target.matches(TERM)) return null;
  if (target.getAttribute('data-tip') === 'closed') target.removeAttribute('data-tip');
  return target;
}

/**
 * A click: close the tooltips a tap opened, and on a first touch tap of a term
 * open its tooltip instead of following the link.
 */
function toggleTappedTooltip(win: PageWindow, event: MouseEvent, pointerType: string) {
  const doc = win.document;
  const term = termAt(win, event.target);
  if (!term) {
    const inTip = event.target instanceof win.Element && event.target.closest('.glossary-tip');
    if (!inTip) closeTapped(doc);
    return;
  }
  closeTapped(doc, term);
  const touch = pointerType === 'touch' || pointerType === 'pen';
  if (!touch || term.getAttribute('data-tip') === 'open' || !tipOf(term)) return;
  // First tap: show the definition and stay on the page.
  event.preventDefault();
  term.setAttribute('data-tip', 'open');
  positionTooltip(term);
}

/**
 * The search box on /glossary/. Hides the entries that do not match, the
 * letter headings left with nothing under them, and dims those letters in the
 * A-Z bar. A link to an entry that the search has hidden clears the search
 * first, so "Related" links and links from guides always arrive. `root` is
 * the element holding the search box and the list. Does nothing when there
 * are no entries: the page renders its empty note, and no search box, instead.
 */
export function setUpGlossarySearch({ root, win = window }: { root: HTMLElement; win?: PageWindow }) {
  const doc = win.document;
  const box = root.querySelector<HTMLElement>('[data-glossary-search]');
  const input = root.querySelector<HTMLInputElement>('[data-glossary-input]');
  const status = root.querySelector<HTMLElement>('[data-glossary-status]');
  const entries = [...root.querySelectorAll<HTMLElement>('[data-glossary-entry]')];
  const sections = [...root.querySelectorAll<HTMLElement>('[data-glossary-section]')];
  if (!box || !input || entries.length === 0) return;

  const countText = box.dataset.count ?? '';
  const emptyText = box.dataset.empty ?? '';

  const filterEntries = () => {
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
    const raw = win.location.hash.slice(1);
    // A malformed escape: use the fragment as written.
    const id = decodeFragment(raw) ?? raw;
    const target = id ? doc.getElementById(id) : null;
    if (!target || !root.contains(target) || !target.closest('[hidden]')) return;
    input.value = '';
    filterEntries();
    target.scrollIntoView();
  };

  input.addEventListener('input', filterEntries);
  root.addEventListener('click', (event) => {
    const link = event.target instanceof win.Element ? event.target.closest('.glossary-index a[aria-disabled="true"]') : null;
    if (link) event.preventDefault();
  });
  win.addEventListener('hashchange', revealTarget);

  box.hidden = false;
  // A browser may restore the box's text on reload or Back.
  filterEntries();
  revealTarget();
}
