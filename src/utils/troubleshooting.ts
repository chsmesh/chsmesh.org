/**
 * Helpers for the troubleshooter at /troubleshooting/, shared by the content
 * schema, the page, its browser script and the tests. Nothing here touches
 * the DOM or the file system.
 *
 * A flow is one starting problem ("I can't see any other nodes"): a JSON file
 * in src/content/troubleshooting/ holding a list of steps that point at each
 * other by id.
 */

import { decodeFragment } from './href.ts';

interface FlowLink {
  label: string;
  href: string;
}

interface QuestionStep {
  type: 'question';
  id: string;
  question: string;
  help?: string | undefined;
  yes: string;
  no: string;
}

interface FixStep {
  type: 'fix';
  id: string;
  title: string;
  body: string;
  steps?: string[] | undefined;
  links?: FlowLink[] | undefined;
  next?: string | undefined;
}

interface AskStep {
  type: 'ask';
  id: string;
  title: string;
  body: string;
  include: string[];
}

export type FlowStep = QuestionStep | FixStep | AskStep;

export interface Flow {
  start: string;
  steps: FlowStep[];
}

/** Where the troubleshooter lives on the site. */
export const TROUBLESHOOTING_PATH = '/troubleshooting/';

const SEPARATOR = '--';

/**
 * The shape of a step id and of a flow's file name: lower-case letters and
 * numbers in single-hyphenated words. So neither can contain the "--" that
 * joins them in a step's anchor, or an underscore, which the troubleshooting
 * page's own ids carry. The content schema checks step ids with it.
 */
export const STEP_ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * The ids on the troubleshooting page that have no underscore: Layout.astro's.
 * A flow named like one would put a second element with that id on the page
 * (and `#main` is the skip link's target), so validateFlows refuses them.
 * test/site/troubleshooting.test.mjs keeps this list in step with the markup.
 */
export const RESERVED_PAGE_IDS: readonly string[] = ['main', 'mobile-menu', 'mobile-menu-btn'];

/**
 * The id a step has on the page. Flow and step ids are single-hyphenated
 * slugs, so the double hyphen cannot appear inside either.
 */
export const stepAnchor = (flowId: string, stepId: string): string => `${flowId}${SEPARATOR}${stepId}`;

/**
 * Split a URL fragment into the flow and step it names. A bare flow id means
 * "that flow, from its first question". `hash` may have the leading `#` or not.
 */
export function parseAnchor(hash: string): { flowId: string; stepId: string | null } | null {
  const anchor = decodeFragment(hash.startsWith('#') ? hash.slice(1) : hash);
  if (!anchor) return null;
  const at = anchor.indexOf(SEPARATOR);
  if (at === -1) return { flowId: anchor, stepId: null };
  const flowId = anchor.slice(0, at);
  const stepId = anchor.slice(at + SEPARATOR.length);
  return flowId && stepId ? { flowId, stepId } : null;
}

/** The ids a step can lead to. */
export function stepTargets(step: FlowStep): string[] {
  if (step.type === 'question') return [step.yes, step.no];
  if (step.type === 'fix' && step.next) return [step.next];
  return [];
}

/**
 * Check that a flow's steps join up: the problems a schema cannot see field by
 * field. Returns one message per problem, in plain language, because whoever
 * reads them is probably editing the tree in the CMS.
 *
 * A flow has to be a tree that only ever moves forward. A loop would leave a
 * visitor going round in circles, and a step nothing leads to is content
 * nobody can reach.
 */
export function validateFlow(flow: Flow): string[] {
  const errors: string[] = [];
  const byId = new Map<string, FlowStep>();

  for (const step of flow.steps) {
    if (byId.has(step.id)) errors.push(`Two steps share the id "${step.id}". Every step needs its own.`);
    else byId.set(step.id, step);
  }

  const start = byId.get(flow.start);
  if (!start) errors.push(`The first step "${flow.start}" does not exist.`);
  else if (start.type !== 'question') errors.push(`The first step "${flow.start}" must be a question.`);

  for (const step of byId.values()) {
    for (const target of stepTargets(step)) {
      if (!byId.has(target)) errors.push(`Step "${step.id}" leads to "${target}", which does not exist.`);
    }
    if (step.type === 'question' && step.yes === step.no) {
      errors.push(`Both answers to "${step.id}" lead to "${step.yes}", so the question decides nothing.`);
    }
  }

  // One depth-first pass from the first step. `open` holds the chain of steps
  // that led here, so meeting one of them again is a loop. Each step is walked
  // once however many paths join at it.
  const reached = new Set<string>();
  const open = new Set<string>();
  const looping = new Set<string>();
  const walk = (id: string) => {
    if (open.has(id)) {
      looping.add(id);
      return;
    }
    const step = byId.get(id);
    if (!step || reached.has(id)) return;
    reached.add(id);
    open.add(id);
    for (const target of stepTargets(step)) walk(target);
    open.delete(id);
  };
  if (start) walk(flow.start);

  for (const id of looping) errors.push(`Step "${id}" leads back to itself, so that path never ends.`);
  if (start) {
    for (const id of byId.keys()) {
      if (!reached.has(id)) errors.push(`Nothing leads to step "${id}".`);
    }
  }

  return errors;
}

/**
 * Check what no single flow can see on its own: each flow's file name is a
 * usable anchor, and every "#<flow>" link in a fix names another flow on the
 * page. `flows` is every flow, `id` being its file name without `.json`.
 * Returns one message per problem, each naming the file to change.
 */
export function validateFlows(flows: { id: string; data: Flow }[]): string[] {
  const errors: string[] = [];
  const flowIds = new Set(flows.map((flow) => flow.id));
  for (const flow of flows) {
    const file = `src/content/troubleshooting/${flow.id}.json`;
    if (!STEP_ID_PATTERN.test(flow.id)) {
      errors.push(`${file}: rename the file using lower-case letters, numbers and single hyphens, e.g. "no-nodes.json".`);
    } else if (RESERVED_PAGE_IDS.includes(flow.id)) {
      errors.push(`${file}: rename the file; "${flow.id}" is already an id on the page.`);
    }
    for (const step of flow.data.steps) {
      if (step.type !== 'fix') continue;
      for (const link of step.links ?? []) {
        if (!link.href.startsWith('#')) continue;
        const target = parseAnchor(link.href);
        if (!target || target.stepId || !flowIds.has(target.flowId)) {
          errors.push(
            `${file}: step "${step.id}" links to "${link.href}", which is not a problem on the page. ` +
              `Use "#" and a file name from that folder, e.g. "#${flow.id}".`
          );
        }
      }
    }
  }
  return errors;
}

/**
 * The steps taken so far, after moving to `target`.
 *
 * Going back to a step already on the trail drops everything after it. A step
 * the current one leads to is added. A step on `known`, the path this visitor
 * took earlier, brings that path back up to it: that is the back button after
 * "Start over", or a reload. Anything else - a link someone was sent - starts a
 * new trail, because the answers that would have led there are unknown.
 *
 * `trail` is step ids, oldest first; `reachable` the ids the last step on the
 * trail leads to; `known` the path last taken through this flow.
 */
export function nextTrail(trail: string[], target: string, reachable: string[], known: string[] = []): string[] {
  const at = trail.indexOf(target);
  if (at !== -1) return trail.slice(0, at + 1);
  if (trail.length > 0 && reachable.includes(target)) return [...trail, target];
  const before = known.indexOf(target);
  if (before !== -1) return known.slice(0, before + 1);
  return [target];
}

/**
 * The step the "Back" control leads to: the one before the current step, or
 * null on the first step of a trail, where there is nothing to go back to.
 * `trail` is step ids, oldest first.
 */
export const previousStep = (trail: string[]): string | null => trail.at(-2) ?? null;

/**
 * The page title while a step is on screen, so each step has its own name in
 * the tab, the history list and a screen reader's announcement. `pageTitle` is
 * the page's own title, e.g. "Troubleshooting | CHS Mesh".
 */
export const stepPageTitle = (pageTitle: string, stepTitle: string | null | undefined): string => {
  const step = stepTitle?.trim();
  return step ? `${step} - ${pageTitle}` : pageTitle;
};

/**
 * The path to remember after the trail changed: the new trail, unless it is
 * just the start of `known`, the remembered one (the visitor went back and may
 * yet go forward again). Trail first, as in nextTrail.
 */
export function pathToRemember(trail: string[], known: string[]): string[] {
  const isPrefix = trail.length <= known.length && trail.every((id, index) => known[index] === id);
  return isPrefix ? known : trail;
}
