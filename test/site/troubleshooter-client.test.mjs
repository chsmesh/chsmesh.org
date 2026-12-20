// The browser side of /troubleshooting/ (src/client/troubleshooter.ts),
// run against a small fake DOM shaped like the page's markup: a problem list,
// and per flow its steps, the list of answers so far and nothing else.
// troubleshooting.test.mjs covers the trail logic the script builds on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setUpTroubleshooter } from '../../src/client/troubleshooter.ts';
import { stepAnchor } from '../../src/utils/troubleshooting.ts';
import { FakeDocument, FakeEventTarget, h } from './support/fake-dom.mjs';

// radio: power? -yes-> region? -yes-> ask
//                 \no-> charge (fix) -> region      \no-> set-region (fix)
const FLOWS = {
  radio: {
    start: 'power',
    steps: [
      { id: 'power', title: 'Does it turn on?', answers: { Yes: 'region', No: 'charge' } },
      { id: 'charge', title: 'Charge it', answers: { '': 'region' } },
      { id: 'region', title: 'Is the region set?', answers: { Yes: 'ask', No: 'set-region' } },
      { id: 'set-region', title: 'Set the region', answers: {} },
      { id: 'ask', title: 'Ask on Discord', answers: {} },
    ],
  },
  app: { start: 'pair', steps: [{ id: 'pair', title: 'Is it paired?', answers: {} }] },
};

function page({ hash = '', stored = {}, storage = 'working' } = {}) {
  const document = new FakeDocument();
  const problems = h(document, 'div', { id: 'ts_problems', 'data-ts-problems': true }, h(document, 'h2', { tabindex: '-1' }, 'What is wrong?'));
  const flows = Object.entries(FLOWS).map(([flowId, flow]) =>
    h(
      document,
      'section',
      { id: flowId, 'data-ts-flow': true, 'data-start': flow.start },
      h(document, 'h2', {}, flowId),
      h(
        document,
        'ol',
        { class: 'ts-steps' },
        ...flow.steps.map((step) =>
          h(
            document,
            'li',
            { id: stepAnchor(flowId, step.id), 'data-ts-step': step.id },
            h(document, 'h3', { 'data-ts-title': true, tabindex: '-1' }, step.title),
            h(
              document,
              'p',
              { class: 'ts-answers' },
              ...Object.entries(step.answers).map(([label, target]) => h(document, 'a', { href: `#${stepAnchor(flowId, target)}`, 'data-ts-answer': label || undefined }, label || 'Still stuck')),
              // A link that leaves the page is not an answer.
              h(document, 'a', { href: 'https://discord.example/' }, 'Discord')
            )
          )
        )
      ),
      h(document, 'div', { 'data-ts-trail': true, 'data-tried-label': 'Tried:', hidden: true }, h(document, 'h3', {}, 'So far'), h(document, 'ol'))
    )
  );
  const root = h(document, 'div', { 'data-troubleshooter': true }, problems, ...flows);
  document.body.append(root);

  const saved = new Map(Object.entries(stored).map(([flowId, path]) => [`troubleshooter:${flowId}`, JSON.stringify(path)]));
  const blocked = () => {
    throw new Error('storage is blocked');
  };
  const win = new FakeEventTarget();
  Object.assign(win, {
    document,
    location: { hash },
    history: { scrollRestoration: 'auto' },
    sessionStorage: storage === 'blocked' ? { getItem: blocked, setItem: blocked } : { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) },
  });

  const flow = (id) => flows.find((candidate) => candidate.id === id);
  return {
    win,
    root,
    problems,
    document,
    saved,
    flow,
    /** Follow a link: change the fragment, then tell the script, as a browser does. */
    go: (to) => {
      win.location.hash = to;
      return win.dispatch('hashchange');
    },
    /** What is on screen: the problem list, or "flow/step". */
    showing: () => {
      const open = flows.filter((candidate) => !candidate.hidden);
      if (!problems.hidden) return open.length ? 'problems and flows' : 'problems';
      return open.map((candidate) => `${candidate.id}/${candidate.querySelectorAll('[data-ts-step]').filter((step) => !step.hidden).map((step) => step.dataset.tsStep)}`).join(' ');
    },
    /** The answers listed so far in a flow, as "title → answer". */
    trail: (id) => {
      const box = flow(id).querySelector('[data-ts-trail]');
      return box.hidden ? null : box.querySelector('ol').children.map((item) => item.textContent);
    },
  };
}

test('should show only the problem list until a problem is chosen', () => {
  const ts = page();
  setUpTroubleshooter({ root: ts.root, win: ts.win });
  assert.equal(ts.showing(), 'problems');
  assert.ok('enhanced' in ts.root.dataset, 'the stylesheet is told the script is running');
  assert.equal(ts.win.history.scrollRestoration, 'manual');
  assert.equal(ts.document.activeElement, null, 'loading the page does not move the focus');
});

test('should open a flow at its first question, one step at a time', async () => {
  const ts = page();
  setUpTroubleshooter({ root: ts.root, win: ts.win });
  await ts.go('#radio');
  assert.equal(ts.showing(), 'radio/power');
  assert.equal(ts.trail('radio'), null, 'nothing has been answered yet');
  assert.equal(ts.document.activeElement.textContent, 'Does it turn on?', 'a screen reader is taken to the new step');
  assert.ok(ts.flow('radio').scrolledIntoView > 0);

  await ts.go(`#${stepAnchor('radio', 'region')}`);
  assert.equal(ts.showing(), 'radio/region');
  assert.deepEqual(ts.trail('radio'), ['Does it turn on? Yes']);
  assert.equal(ts.document.activeElement.textContent, 'Is the region set?');
});

test('should list each answer given, and a fix that was tried, with links back', async () => {
  const ts = page();
  setUpTroubleshooter({ root: ts.root, win: ts.win });
  for (const step of ['power', 'charge', 'region', 'set-region']) await ts.go(`#${stepAnchor('radio', step)}`);
  assert.equal(ts.showing(), 'radio/set-region');
  assert.deepEqual(ts.trail('radio'), ['Does it turn on? No', 'Tried: Charge it', 'Is the region set? No']);
  const links = ts.flow('radio').querySelector('[data-ts-trail]').querySelectorAll('a');
  assert.deepEqual(links.map((link) => link.href), ['power', 'charge', 'region'].map((step) => `#${stepAnchor('radio', step)}`));
});

test('should drop the later answers when the visitor goes back to an earlier step', async () => {
  const ts = page();
  setUpTroubleshooter({ root: ts.root, win: ts.win });
  for (const step of ['power', 'region', 'ask']) await ts.go(`#${stepAnchor('radio', step)}`);
  assert.deepEqual(ts.trail('radio'), ['Does it turn on? Yes', 'Is the region set? Yes']);
  await ts.go(`#${stepAnchor('radio', 'region')}`);
  assert.equal(ts.showing(), 'radio/region');
  assert.deepEqual(ts.trail('radio'), ['Does it turn on? Yes']);
});

test('should start a new trail for a step reached from a link someone was sent', () => {
  const ts = page({ hash: `#${stepAnchor('radio', 'set-region')}` });
  setUpTroubleshooter({ root: ts.root, win: ts.win });
  assert.equal(ts.showing(), 'radio/set-region');
  assert.equal(ts.trail('radio'), null, 'the answers that would have led here are unknown');
});

test('should fall back to the first question for a step that does not exist', () => {
  const ts = page({ hash: `#${stepAnchor('radio', 'gone')}` });
  setUpTroubleshooter({ root: ts.root, win: ts.win });
  assert.equal(ts.showing(), 'radio/power');
});

test('should show the problem list for a fragment that names no flow', async () => {
  const ts = page({ hash: '#radio' });
  setUpTroubleshooter({ root: ts.root, win: ts.win });
  assert.equal(ts.showing(), 'radio/power');

  await ts.go('#somewhere-else');
  assert.equal(ts.showing(), 'problems');
  assert.notEqual(ts.document.activeElement, ts.problems.querySelector('h2'), 'an unrelated fragment does not take the focus');

  await ts.go('#radio');
  await ts.go('#ts_problems');
  assert.equal(ts.showing(), 'problems');
  assert.equal(ts.document.activeElement, ts.problems.querySelector('h2'), '"Other problem" moves the focus to the list');

  await ts.go('#%E0%A4%A');
  assert.equal(ts.showing(), 'problems', 'a fragment that does not decode is not a flow');
});

test('should switch flows and keep each flow\'s own answers', async () => {
  const ts = page();
  setUpTroubleshooter({ root: ts.root, win: ts.win });
  await ts.go('#radio');
  await ts.go(`#${stepAnchor('radio', 'region')}`);
  await ts.go('#app');
  assert.equal(ts.showing(), 'app/pair');
  // Back in the first flow, at the step that was open: the answer is remembered.
  await ts.go(`#${stepAnchor('radio', 'region')}`);
  assert.deepEqual(ts.trail('radio'), ['Does it turn on? Yes']);
});

test('should bring the answers back after a reload, from the tab\'s storage', async () => {
  const first = page();
  setUpTroubleshooter({ root: first.root, win: first.win });
  for (const step of ['power', 'region', 'ask']) await first.go(`#${stepAnchor('radio', step)}`);
  assert.deepEqual(JSON.parse(first.saved.get('troubleshooter:radio')), ['power', 'region', 'ask']);

  const reloaded = page({ hash: `#${stepAnchor('radio', 'ask')}`, stored: { radio: ['power', 'region', 'ask'] } });
  setUpTroubleshooter({ root: reloaded.root, win: reloaded.win });
  assert.equal(reloaded.showing(), 'radio/ask');
  assert.deepEqual(reloaded.trail('radio'), ['Does it turn on? Yes', 'Is the region set? Yes']);
});

test('should ignore a stored path that names a step the flow no longer has', () => {
  for (const stored of [['power', 'removed-step', 'ask'], 'not a list', [1, 2]]) {
    const ts = page({ hash: `#${stepAnchor('radio', 'ask')}`, stored: { radio: stored } });
    setUpTroubleshooter({ root: ts.root, win: ts.win });
    assert.equal(ts.showing(), 'radio/ask');
    assert.equal(ts.trail('radio'), null, JSON.stringify(stored));
  }
});

test('should work without storage, as in a private window', async () => {
  const ts = page({ storage: 'blocked' });
  setUpTroubleshooter({ root: ts.root, win: ts.win });
  await ts.go('#radio');
  await ts.go(`#${stepAnchor('radio', 'region')}`);
  assert.equal(ts.showing(), 'radio/region');
  assert.deepEqual(ts.trail('radio'), ['Does it turn on? Yes']);
});

test('should show every step of every problem for printing, then narrow again', async () => {
  const ts = page();
  setUpTroubleshooter({ root: ts.root, win: ts.win });
  await ts.go('#radio');
  await ts.go(`#${stepAnchor('radio', 'region')}`);

  await ts.win.dispatch('beforeprint');
  assert.ok(!('enhanced' in ts.root.dataset));
  assert.equal(ts.problems.hidden, false);
  for (const id of Object.keys(FLOWS)) {
    assert.equal(ts.flow(id).hidden, false);
    assert.deepEqual(ts.flow(id).querySelectorAll('[data-ts-step]').filter((step) => step.hidden), []);
    assert.equal(ts.flow(id).querySelector('[data-ts-trail]').hidden, true, 'the answers so far are not part of the printed list');
  }

  const focused = ts.document.activeElement;
  await ts.win.dispatch('afterprint');
  assert.ok('enhanced' in ts.root.dataset);
  assert.equal(ts.showing(), 'radio/region');
  assert.deepEqual(ts.trail('radio'), ['Does it turn on? Yes']);
  assert.equal(ts.document.activeElement, focused, 'printing does not move the focus');
});

test('should leave a page without the troubleshooter markup alone', () => {
  const document = new FakeDocument();
  const win = Object.assign(new FakeEventTarget(), { document, location: { hash: '' }, history: {}, sessionStorage: {} });
  const empty = h(document, 'div', {}, h(document, 'h2', {}, 'Nothing here yet'));
  setUpTroubleshooter({ root: empty, win: win });
  assert.ok(!('enhanced' in empty.dataset));
  assert.equal(win.listeners.size, 0);

  const noFlows = h(document, 'div', {}, h(document, 'div', { 'data-ts-problems': true }));
  setUpTroubleshooter({ root: noFlows, win: win });
  assert.ok(!('enhanced' in noFlows.dataset));
});
