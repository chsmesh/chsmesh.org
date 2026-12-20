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
 * Whether a meetup whose `data-ends-at` is `endsAt` is over at `now`.
 * A value that is not a date never counts as over: the page stays as built.
 *
 * @param {string | null | undefined} endsAt ISO 8601 instant.
 * @param {number} now Epoch milliseconds.
 */
export function meetupHasEnded(endsAt, now) {
  const end = Date.parse(endsAt ?? '');
  return Number.isFinite(end) && end <= now;
}

/**
 * Milliseconds from `now` until the next of `endTimes` passes, or null if
 * none is still to come.
 *
 * @param {(string | null | undefined)[]} endTimes ISO 8601 instants.
 * @param {number} now Epoch milliseconds.
 */
export function nextMeetupEnd(endTimes, now) {
  const waits = endTimes.map((value) => Date.parse(value ?? '') - now).filter((wait) => Number.isFinite(wait) && wait > 0);
  return waits.length > 0 ? Math.min(...waits) : null;
}

const FEATURED_CLASSES = ['border-primary-300', 'border-2'];

/** @param {ParentNode} list @returns {HTMLElement[]} */
const cardsIn = (list) => [...list.querySelectorAll('[data-meetup]')];

/** @param {HTMLElement} card */
const startOf = (card) => Date.parse(card.dataset.startsAt ?? '') || 0;

/** @param {HTMLElement} card @param {boolean} featured */
function setFeatured(card, featured) {
  for (const name of FEATURED_CLASSES) card.classList.toggle(name, featured);
  /** @type {HTMLElement | null} */
  const banner = card.querySelector('[data-meetup-featured]');
  if (banner) banner.hidden = !featured;
}

/** Show only the parts of a card that belong to "past". @param {HTMLElement} meetup */
function markPast(meetup) {
  meetup.dataset.meetupState = 'past';
  /** @type {NodeListOf<HTMLElement>} */
  const parts = meetup.querySelectorAll('[data-meetup-when]');
  for (const part of parts) part.hidden = part.dataset.meetupWhen !== 'past';
}

/**
 * Move the ended cards out of an upcoming list into the scope's past list,
 * newest first, or hide them when there is no past list.
 *
 * @param {HTMLElement} list @param {HTMLElement | null} pastList
 */
function moveEnded(list, pastList) {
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
 *
 * @param {HTMLElement} list
 * @returns {number} how many upcoming cards the list holds
 */
function layOutUpcoming(list) {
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
 *
 * @param {ParentNode} scope @param {HTMLElement | null} pastList @param {number} upcomingCount
 */
function updateSections(scope, pastList, upcomingCount) {
  const pastCount = pastList ? cardsIn(pastList).length : 0;
  // The scope can be the section itself (the home page).
  /** @type {HTMLElement[]} */
  const sections = [...scope.querySelectorAll('[data-meetup-section]')];
  if (scope instanceof HTMLElement && scope.dataset.meetupSection) sections.push(scope);
  for (const section of sections) {
    section.hidden = (section.dataset.meetupSection === 'past' ? pastCount : upcomingCount) === 0;
  }
  /** @type {NodeListOf<HTMLElement>} */
  const empties = scope.querySelectorAll('[data-meetup-empty]');
  for (const empty of empties) empty.hidden = upcomingCount > 0;
}

/**
 * Bring every meetup under `root` in line with `now`.
 *
 * @param {ParentNode} root
 * @param {number} now Epoch milliseconds.
 */
export function reclassifyMeetups(root, now) {
  /** @type {HTMLElement[]} */
  const meetups = [...root.querySelectorAll('[data-meetup][data-ends-at]')];
  for (const meetup of meetups) {
    if (meetup.dataset.meetupState === 'past' || meetupHasEnded(meetup.dataset.endsAt, now)) markPast(meetup);
  }

  /** @type {NodeListOf<HTMLElement>} */
  const upcomingLists = root.querySelectorAll('[data-meetup-list="upcoming"]');
  for (const list of upcomingLists) {
    const scope = list.closest('[data-meetup-scope]') ?? root;
    /** @type {HTMLElement | null} */
    const pastList = scope.querySelector('[data-meetup-list="past"]');
    moveEnded(list, pastList);
    updateSections(scope, pastList, layOutUpcoming(list));
  }
}

// setTimeout takes a 32-bit delay; a meetup further off than this is checked
// again when the timer fires.
const MAX_WAIT_MS = 24 * 60 * 60 * 1000;

/**
 * Reclassify now, again as each meetup on the page ends, and whenever the
 * page comes back from the background or the back/forward cache.
 *
 * @param {Window} [win]
 */
export function watchMeetups(win = window) {
  const doc = win.document;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const update = () => {
    const now = Date.now();
    reclassifyMeetups(doc, now);
    /** @type {HTMLElement[]} */
    const meetups = [...doc.querySelectorAll('[data-meetup][data-ends-at]')];
    const wait = nextMeetupEnd(meetups.map((meetup) => meetup.dataset.endsAt), now);
    win.clearTimeout(timer);
    if (wait !== null) timer = win.setTimeout(update, Math.min(wait, MAX_WAIT_MS));
  };
  update();
  win.addEventListener('pageshow', update);
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'visible') update();
  });
}
