// Browser side of /troubleshooting/. The page is complete without this: every
// step is in the HTML and the answers are links to the next step's anchor.
// This narrows it to one step at a time and lists the answers given so far.
//
// The address stays in charge. An answer is still a plain link, so this only
// reacts to the fragment changing, which keeps the back button, reload and a
// copied link all working.
import { nextTrail, parseAnchor, previousStep, rememberPath, stepAnchor, stepPageTitle } from './troubleshooting.mjs';

/** @param {HTMLElement} flow @returns {HTMLElement[]} */
const stepsOf = (flow) => [...flow.querySelectorAll('[data-ts-step]')];
/** @param {HTMLElement} flow @param {string} id */
const stepIn = (flow, id) => stepsOf(flow).find((step) => step.dataset.tsStep === id) ?? null;
/** The links that lead on from a step. @param {HTMLElement} step @returns {HTMLAnchorElement[]} */
const onwardLinks = (step) => [...step.querySelectorAll('.ts-answers a[href^="#"]')];
/** @param {HTMLAnchorElement} link */
const linkedStep = (link) => parseAnchor(link.getAttribute('href') ?? '')?.stepId ?? null;
/** @param {HTMLElement | null | undefined} step */
const stepTitle = (step) => step?.querySelector('[data-ts-title]')?.textContent;

/**
 * The path last taken through each flow, kept for the tab's lifetime so the
 * answers survive a reload, "Start over" followed by Back, and a detour into
 * another flow. Storage can be unavailable (private windows, blocked site
 * data); the page then simply forgets on reload.
 *
 * @param {Window} win
 */
function pathMemory(win) {
  const storageKey = (/** @type {string} */ flowId) => `troubleshooter:${flowId}`;
  /** @type {Map<string, string[]>} */
  const paths = new Map();

  /** @param {HTMLElement} flow @returns {string[]} */
  function stored(flow) {
    try {
      const parsed = JSON.parse(win.sessionStorage.getItem(storageKey(flow.id)) ?? '[]');
      // Written before the tree was last edited? Then it may name steps that
      // are gone; drop it rather than show a broken list.
      if (Array.isArray(parsed) && parsed.every((id) => typeof id === 'string' && stepIn(flow, id))) return parsed;
    } catch {
      // Unreadable or unavailable: start with nothing remembered.
    }
    return [];
  }

  /** @param {HTMLElement} flow @returns {string[]} */
  function known(flow) {
    const path = paths.get(flow.id) ?? stored(flow);
    paths.set(flow.id, path);
    return path;
  }

  /** @param {HTMLElement} flow @param {string[]} trail */
  function remember(flow, trail) {
    const path = rememberPath(known(flow), trail);
    paths.set(flow.id, path);
    try {
      win.sessionStorage.setItem(storageKey(flow.id), JSON.stringify(path));
    } catch {
      // See stored().
    }
  }

  return { known, remember };
}

/**
 * One earlier step in the trail: its title, linking back to it, and the
 * answer given there when it has one.
 *
 * @param {Document} doc
 * @param {HTMLElement} flow
 * @param {string} id
 * @param {string | undefined} nextId the step the trail went on to
 * @param {string} triedLabel prefix for a step left without an answer
 */
function trailItem(doc, flow, id, nextId, triedLabel) {
  const step = stepIn(flow, id);
  const title = stepTitle(step) ?? id;
  // The answer given is the link that leads to the next step on the trail.
  const answer = step ? onwardLinks(step).find((link) => linkedStep(link) === nextId)?.dataset.tsAnswer : undefined;

  const item = doc.createElement('li');
  const link = doc.createElement('a');
  link.href = `#${stepAnchor(flow.id, id)}`;
  link.textContent = answer ? title : `${triedLabel} ${title}`.trim();
  item.append(link);
  if (answer) {
    const label = doc.createElement('span');
    label.className = 'ts-trail-answer';
    label.textContent = answer;
    item.append(' ', label);
  }
  return item;
}

/** List the answers given so far. @param {Document} doc @param {HTMLElement} flow @param {string[]} trail */
function renderTrail(doc, flow, trail) {
  /** @type {HTMLElement | null} */
  const box = flow.querySelector('[data-ts-trail]');
  const list = box?.querySelector('ol');
  if (!box || !list) return;
  const triedLabel = box.dataset.triedLabel ?? '';
  const items = trail.slice(0, -1).map((id, index) => trailItem(doc, flow, id, trail[index + 1], triedLabel));
  list.replaceChildren(...items);
  box.hidden = items.length === 0;
}

// "Back" is a link to the step before this one, so it works the same way as
// an answer does. It is hidden on the first step of a trail.
/** @param {HTMLElement} flow @param {string[]} trail */
function renderBack(flow, trail) {
  /** @type {HTMLAnchorElement | null} */
  const back = flow.querySelector('[data-ts-back]');
  if (!back) return;
  const previous = previousStep(trail);
  back.hidden = previous === null;
  if (previous !== null) back.href = `#${stepAnchor(flow.id, previous)}`;
}

// Paper cannot follow one step at a time: print the whole list.
/** @param {HTMLElement} root @param {HTMLElement} problems @param {HTMLElement[]} flows */
function showEverything(root, problems, flows) {
  delete root.dataset.enhanced;
  problems.hidden = false;
  for (const flow of flows) {
    flow.hidden = false;
    for (const step of stepsOf(flow)) step.hidden = false;
    /** @type {HTMLElement | null} */
    const trail = flow.querySelector('[data-ts-trail]');
    if (trail) trail.hidden = true;
  }
}

/**
 * @param {HTMLElement} root The element holding the problem list and the flows.
 * @param {Window} [win]
 */
export function enhanceTroubleshooter(root, win = window) {
  const doc = win.document;
  /** @type {HTMLElement | null} */
  const problems = root.querySelector('[data-ts-problems]');
  /** @type {HTMLElement[]} */
  const flows = [...root.querySelectorAll('[data-ts-flow]')];
  if (!problems || flows.length === 0) return;

  // The title the page was built with; a step puts its own in front of it.
  const pageTitle = doc.title;
  const memory = pathMemory(win);

  /** The flow on screen and the steps taken in it, oldest first. */
  let current = { flowId: '', trail: /** @type {string[]} */ ([]) };

  /** @param {{ focus: boolean }} options */
  function showProblems({ focus }) {
    current = { flowId: '', trail: [] };
    doc.title = pageTitle;
    problems.hidden = false;
    for (const other of flows) other.hidden = true;
    // Only take the focus when the visitor asked to come back here.
    if (focus && win.location.hash === `#${problems.id}`) {
      problems.querySelector('h2')?.focus({ preventScroll: true });
      problems.scrollIntoView({ block: 'start' });
    }
  }

  /** @param {HTMLElement} flow @param {HTMLElement} step @param {{ focus: boolean }} options */
  function showStep(flow, step, { focus }) {
    const trail = current.flowId === flow.id ? current.trail : [];
    const last = stepIn(flow, trail.at(-1) ?? '');
    const reachable = last ? onwardLinks(last).map(linkedStep).filter((id) => id !== null) : [];
    current = { flowId: flow.id, trail: nextTrail(trail, step.dataset.tsStep ?? '', reachable, memory.known(flow)) };
    memory.remember(flow, current.trail);

    problems.hidden = true;
    for (const other of flows) other.hidden = other !== flow;
    for (const other of stepsOf(flow)) other.hidden = other !== step;
    renderTrail(doc, flow, current.trail);
    renderBack(flow, current.trail);
    doc.title = stepPageTitle(pageTitle, stepTitle(step));

    // The flow's heading, the step and its answers fit a phone screen from
    // here; the answers so far sit below them.
    flow.scrollIntoView({ block: 'start' });
    // Move the focus to the new step, so a screen reader announces it and the
    // next Tab lands on its answers.
    if (focus) step.querySelector('[data-ts-title]')?.focus({ preventScroll: true });
  }

  /** @param {{ focus: boolean }} options */
  function render(options) {
    const target = parseAnchor(win.location.hash);
    const flow = target ? flows.find((candidate) => candidate.id === target.flowId) : undefined;
    if (!target || !flow) {
      showProblems(options);
      return;
    }
    const start = flow.dataset.start ?? '';
    const step = stepIn(flow, target.stepId ?? start) ?? stepIn(flow, start);
    if (step) showStep(flow, step, options);
  }

  win.addEventListener('beforeprint', () => showEverything(root, problems, flows));
  win.addEventListener('afterprint', () => {
    root.dataset.enhanced = '';
    render({ focus: false });
  });

  // Each step is scrolled into place by render(). Left on, the browser would
  // then restore the scroll position it recorded for a history entry, measured
  // against a page that was showing a different step.
  if ('scrollRestoration' in win.history) win.history.scrollRestoration = 'manual';

  win.addEventListener('hashchange', () => render({ focus: true }));
  root.dataset.enhanced = '';
  render({ focus: false });
}
