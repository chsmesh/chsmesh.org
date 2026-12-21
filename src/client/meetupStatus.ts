// Browser side of the meetup listings. The pages are static, so "Upcoming",
// the RSVP button and the home page slot are decided when the site is built,
// and the site is only rebuilt when something is merged. This re-decides them
// against the visitor's clock from each meetup's `data-ends-at`.
//
// Markup it works on (MeetupCard.astro, pages/meetups/, pages/index.astro):
// - `[data-meetup]` with `data-ends-at` and `data-starts-at` (ISO instants)
//   and `data-meetup-state` ("upcoming" or "past", as built);
// - inside it, `[data-meetup-when="upcoming"|"past"]` on anything that
//   belongs to one state only: both status badges, the RSVP button;
// - `[data-meetup-list="upcoming"|"past"]` around the cards of a listing,
//   inside a `[data-meetup-scope]`. A card that has ended moves to the
//   scope's past list, or is hidden if the scope has none (the home page).
//   `data-meetup-limit` caps how many cards a list shows, and
//   `data-meetup-feature-first` gives its first card the featured look;
// - `[data-meetup-section="upcoming"|"past"]` wraps a list and its heading
//   and is hidden while the list is empty; `[data-meetup-empty]` shows while
//   the upcoming list is.
//
// It only ever moves a meetup from upcoming to past. A visitor whose clock is
// behind the build's sees the page as built.

/**
 * Whether a meetup whose `data-ends-at` (an ISO 8601 instant) is `endsAt` is
 * over at `nowMs`. A value that is not a date never counts as over: the page
 * stays as built.
 */
export function meetupHasEnded(endsAt: string | null | undefined, nowMs: number): boolean {
  const end = Date.parse(endsAt ?? '');
  return Number.isFinite(end) && end <= nowMs;
}

/**
 * Milliseconds from `nowMs` until the next of `endTimes` (ISO 8601 instants)
 * passes, or null if none is still to come.
 */
export function nextMeetupEnd(endTimes: (string | null | undefined)[], nowMs: number): number | null {
  const waits = endTimes.map((value) => Date.parse(value ?? '') - nowMs).filter((wait) => Number.isFinite(wait) && wait > 0);
  return waits.length > 0 ? Math.min(...waits) : null;
}

const FEATURED_CLASSES = ['border-primary-300', 'border-2'];

const cardsIn = (list: ParentNode) => [...list.querySelectorAll<HTMLElement>('[data-meetup]')];

const startOf = (card: HTMLElement) => Date.parse(card.dataset.startsAt ?? '') || 0;

function setFeatured(card: HTMLElement, featured: boolean) {
  for (const name of FEATURED_CLASSES) card.classList.toggle(name, featured);
  const banner = card.querySelector<HTMLElement>('[data-meetup-featured]');
  if (banner) banner.hidden = !featured;
}

/** Show only the parts of a card that belong to "past". */
function markPast(meetup: HTMLElement) {
  meetup.dataset.meetupState = 'past';
  for (const part of meetup.querySelectorAll<HTMLElement>('[data-meetup-when]')) part.hidden = part.dataset.meetupWhen !== 'past';
}

/**
 * Move the ended cards out of an upcoming list into the scope's past list,
 * newest first, or hide them when there is no past list.
 */
function moveEnded(list: HTMLElement, pastList: HTMLElement | null) {
  for (const card of cardsIn(list).filter((card) => card.dataset.meetupState === 'past')) {
    setFeatured(card, false);
    card.hidden = !pastList;
    if (!pastList) continue;
    const older = cardsIn(pastList).find((other) => startOf(other) < startOf(card));
    pastList.insertBefore(card, older ?? null);
  }
}

/**
 * Apply the list's limit and featured-first look to the cards still to come.
 * Returns how many upcoming cards the list holds.
 */
function layOutUpcoming(list: HTMLElement): number {
  const limit = Number(list.dataset.meetupLimit) || Infinity;
  const featureFirst = list.dataset.meetupFeatureFirst !== undefined;
  const upcoming = cardsIn(list).filter((card) => card.dataset.meetupState !== 'past');
  upcoming.forEach((card, index) => {
    card.hidden = index >= limit;
    if (featureFirst) setFeatured(card, index === 0);
  });
  return upcoming.length;
}

/**
 * Hide the sections left empty, and show the "nothing coming up" notes when
 * no upcoming meetup is left.
 */
function updateSections(win: MeetupWindow, scope: ParentNode, pastList: HTMLElement | null, upcomingCount: number) {
  const pastCount = pastList ? cardsIn(pastList).length : 0;
  // The scope can be the section itself (the home page).
  const sections = [...scope.querySelectorAll<HTMLElement>('[data-meetup-section]')];
  if (scope instanceof win.HTMLElement && scope.dataset.meetupSection) sections.push(scope);
  for (const section of sections) {
    section.hidden = (section.dataset.meetupSection === 'past' ? pastCount : upcomingCount) === 0;
  }
  for (const empty of scope.querySelectorAll<HTMLElement>('[data-meetup-empty]')) empty.hidden = upcomingCount > 0;
}

/** Bring every meetup under `root` in line with `nowMs`. */
function reclassifyMeetups(win: MeetupWindow, root: ParentNode, nowMs: number) {
  for (const meetup of root.querySelectorAll<HTMLElement>('[data-meetup][data-ends-at]')) {
    if (meetup.dataset.meetupState === 'past' || meetupHasEnded(meetup.dataset.endsAt, nowMs)) markPast(meetup);
  }

  for (const list of root.querySelectorAll<HTMLElement>('[data-meetup-list="upcoming"]')) {
    const scope = list.closest('[data-meetup-scope]') ?? root;
    const pastList = scope.querySelector<HTMLElement>('[data-meetup-list="past"]');
    moveEnded(list, pastList);
    updateSections(win, scope, pastList, layOutUpcoming(list));
  }
}

/** The page the meetups are in; its own clock, timers and HTMLElement are used. */
type MeetupWindow = Window & typeof globalThis;

// setTimeout takes a 32-bit delay; a meetup further off than this is checked
// again when the timer fires.
const MAX_WAIT_MS = 24 * 60 * 60 * 1000;

/**
 * Reclassify now, again as each meetup on the page ends, and whenever the
 * page comes back from the background or the back/forward cache.
 */
export function setUpMeetupStatus({ win = window }: { win?: MeetupWindow } = {}) {
  const doc = win.document;
  // window.setTimeout returns a number in the browser, not Node's Timeout.
  let timer: number | undefined;
  const update = () => {
    const nowMs = win.Date.now();
    reclassifyMeetups(win, doc, nowMs);
    const meetups = [...doc.querySelectorAll<HTMLElement>('[data-meetup][data-ends-at]')];
    const wait = nextMeetupEnd(meetups.map((meetup) => meetup.dataset.endsAt), nowMs);
    win.clearTimeout(timer);
    if (wait !== null) timer = win.setTimeout(update, Math.min(wait, MAX_WAIT_MS));
  };
  update();
  win.addEventListener('pageshow', update);
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'visible') update();
  });
}
