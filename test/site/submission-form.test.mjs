// Submitting a form (src/client/form/submissionForm.ts) against a fake
// DOM and a fake submissions service: what is sent, and what the person sees
// when it works, when they are offline and when the service says no.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FakeDocument, FakeElement, FakeEventTarget, h, setGlobals } from './support/fake-dom.mjs';

const { setUpSubmissionForms, SUBMIT_TIMEOUT_MS } = await import('../../src/client/form/submissionForm.ts');
const { FORM_UNAVAILABLE_MESSAGE, OFFLINE_MESSAGE, UNREACHABLE_MESSAGE, VERIFICATION_BLOCKED_MESSAGE } = await import('../../src/client/form/submissionPayload.ts');
const { TURNSTILE_SRC } = await import('../../src/client/form/turnstileLoader.ts');

const CONFIG = {
  id: 'guide-form',
  successMessage: 'Thanks!',
  fields: [
    { name: 'title', label: 'Title', type: 'text', required: true },
    { name: 'note', label: 'Note', type: 'text' },
  ],
};

/** Reads the named controls of a fake form, as FormData reads a real one. */
class FakeFormData {
  constructor(form) {
    this.values = new Map(form.querySelectorAll('[name]').map((control) => [control.getAttribute('name'), control.value ?? '']));
  }
  get(name) {
    return this.values.get(name) ?? null;
  }
  delete(name) {
    this.values.delete(name);
  }
  entries() {
    return this.values.entries();
  }
}

/**
 * One form on a page, set up from its JSON data block. `reply` answers each
 * fetch: a Response, or an Error to reject with.
 */
function page(t, { online = true, turnstile = false, config = CONFIG, configText, reply = () => new Response('{}', { status: 201 }) } = {}) {
  const document = new FakeDocument();
  const title = h(document, 'input', { name: 'title' });
  title.value = 'My guide';
  const note = h(document, 'input', { name: 'note' });
  note.value = '';
  const offlineNote = h(document, 'p', { id: 'guide-form-offline', 'data-offline-note': true, hidden: true });
  const button = h(document, 'button', { id: 'guide-form-submit' });
  const form = h(
    document,
    'form',
    { id: 'guide-form' },
    title,
    note,
    ...(turnstile ? [h(document, 'div', { 'data-turnstile': true })] : []),
    offlineNote,
    button,
    h(document, 'span', { id: 'guide-form-text' }),
    h(document, 'span', { id: 'guide-form-loading', class: 'hidden' })
  );
  let resets = 0;
  form.reset = () => resets++;
  const error = h(document, 'div', { id: 'guide-form-error', class: 'hidden' });
  const success = h(document, 'div', { id: 'guide-form-success', class: 'hidden' }, h(document, 'p', { 'data-success-text': true }));
  const data = { config, submitUrl: '/api/submit/guide', turnstileSiteKey: turnstile ? 'test-site-key' : '', turnstileAction: 'submit-guide', discordUrl: 'https://discord.gg/example' };
  document.body.append(h(document, 'script', { type: 'application/json', 'data-form-config': true, 'data-form-id': config.id }, configText ?? JSON.stringify(data)), form, error, success);

  const requests = [];
  const navigator = { onLine: online };
  // The form code reaches the page only through `win`. The globals it could
  // reach for instead are taken away, so using one fails the test.
  setGlobals(t, {
    document: undefined,
    window: undefined,
    FormData: undefined,
    fetch: () => {
      throw new Error('the form used the global fetch, not win.fetch');
    },
  });
  const win = Object.assign(new FakeEventTarget(), {
    document,
    navigator,
    matchMedia: () => ({ matches: false }),
    FormData: FakeFormData,
    HTMLFormElement: FakeElement,
    HTMLButtonElement: FakeElement,
    AbortController,
    // Looked up on each call, so a test's mocked timers are the ones used.
    setTimeout: (...args) => setTimeout(...args),
    clearTimeout: (...args) => clearTimeout(...args),
    fetch: async (url, init) => {
      requests.push({ url, init, body: JSON.parse(init.body) });
      const answer = reply(requests.length);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  const errors = [];
  t.mock.method(console, 'error', (...args) => errors.push(args));
  setUpSubmissionForms({ win });
  const submit = () => form.dispatch('submit', { preventDefault() {} });
  return { document, form, button, error, success, offlineNote, requests, navigator, win, submit, errors, resets: () => resets };
}

test('a submission sends the reshaped values and shows the thanks', async (t) => {
  const { requests, success, error, button, submit, resets } = page(t);
  await submit();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/submit/guide');
  assert.equal(requests[0].init.method, 'POST');
  assert.deepEqual(requests[0].body, { title: 'My guide' }, 'the empty optional note is left out');
  assert.equal(success.classList.contains('hidden'), false);
  assert.equal(success.querySelector('[data-success-text]').textContent, 'Thanks!');
  assert.equal(error.classList.contains('hidden'), true);
  assert.equal(resets(), 1);
  assert.equal(button.getAttribute('aria-disabled'), null, 'the button is available again');
});

test('a form whose photo picker is missing is shut, and says why', async (t) => {
  // A required photos field with no picker would otherwise drop out of the
  // checks and send the form without its photos.
  const config = { ...CONFIG, fields: [...CONFIG.fields, { name: 'photos', label: 'Photos', type: 'photos', required: true }] };
  const { form, button, error, errors, requests, document } = page(t, { config, turnstile: true });
  assert.equal(errors.length, 1);
  assert.equal(errors[0][0], 'Submission form not set up');
  assert.match(errors[0][2].message, /Photo field markup incomplete: guide-form photos/);

  // Shut, not left to post every field to the static page.
  await form.dispatch('focusin');
  assert.equal(document.head.querySelectorAll('script').length, 0, 'no Turnstile widget for a shut form');
  let prevented = false;
  await form.dispatch('submit', { preventDefault: () => (prevented = true) });
  assert.equal(prevented, true, 'the browser does not post the form');
  assert.equal(requests.length, 0);
  assert.equal(button.disabled, true);
  assert.equal(error.classList.contains('hidden'), false);
  assert.equal(error.textContent, FORM_UNAVAILABLE_MESSAGE);
});

test('a form whose config block does not parse is shut, and says why', async (t) => {
  const { form, button, error, errors, requests } = page(t, { configText: '{"config": ' });
  assert.equal(errors.length, 1);
  assert.equal(errors[0][0], 'Invalid submission form config');
  assert.equal(errors[0][1], 'guide-form');

  let prevented = false;
  await form.dispatch('submit', { preventDefault: () => (prevented = true) });
  assert.equal(prevented, true, 'the browser does not post the form');
  assert.equal(requests.length, 0);
  assert.equal(button.disabled, true);
  assert.equal(error.classList.contains('hidden'), false);
  assert.equal(error.textContent, FORM_UNAVAILABLE_MESSAGE);
});

test('offline, nothing is sent and the button says why it is unavailable', async (t) => {
  const { requests, error, button, offlineNote, submit } = page(t, { online: false });
  assert.equal(button.getAttribute('aria-disabled'), 'true');
  assert.equal(button.getAttribute('aria-describedby'), offlineNote.id);
  assert.equal(offlineNote.hidden, false);
  await submit();
  assert.equal(requests.length, 0);
  assert.equal(error.textContent, OFFLINE_MESSAGE);
});

test('coming back online clears the offline message', async (t) => {
  const { document, error, button, navigator, win, submit } = page(t, { online: false });
  await submit();
  error.focus();
  navigator.onLine = true;
  await win.dispatch('online');
  assert.equal(error.classList.contains('hidden'), true);
  assert.equal(document.activeElement, button, 'focus moves on from the message that went away');
  assert.equal(button.getAttribute('aria-disabled'), null);
});

test('a service that cannot be reached gets a retry message and a Discord link', async (t) => {
  const { error, submit, resets } = page(t, { reply: () => new TypeError('Failed to fetch') });
  await submit();
  assert.match(error.textContent, new RegExp(`^${UNREACHABLE_MESSAGE.replace(/[.?]/g, '\\$&')}`));
  assert.equal(error.querySelector('a').getAttribute('href'), 'https://discord.gg/example');
  assert.equal(resets(), 0, 'what was typed is kept');
});

test('field errors from the service are listed, without a Discord link', async (t) => {
  const { error, submit } = page(t, { reply: () => new Response(JSON.stringify({ errors: ['title is too long'] }), { status: 400 }) });
  await submit();
  assert.equal(error.textContent, 'Please check: title is too long.');
  assert.equal(error.querySelector('a'), null);
});

test('a form with a Turnstile check loads the script once it is used, not before', async (t) => {
  const { document, form } = page(t, { turnstile: true });
  assert.equal(document.head.querySelectorAll('script').length, 0, 'a page view alone never contacts Cloudflare');
  await form.dispatch('focusin');
  const scripts = document.head.querySelectorAll('script');
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].src, TURNSTILE_SRC);
});

test('a form without a Turnstile check never loads the script', async (t) => {
  const { document, form, submit } = page(t);
  await form.dispatch('focusin');
  await submit();
  assert.equal(document.head.querySelectorAll('script').length, 0);
});

test('a form with a Turnstile check waits for its token', async (t) => {
  const { requests, error, submit } = page(t, { turnstile: true });
  await submit();
  assert.equal(requests.length, 0);
  assert.match(error.textContent, /wait for the verification check/);
});

test('a Turnstile check that cannot load says so, offers Discord, and is tried again', async (t) => {
  const { document, form, requests, error, submit } = page(t, { turnstile: true });
  await form.dispatch('focusin');
  // The browser (or an extension) blocks challenges.cloudflare.com.
  for (const script of document.head.querySelectorAll('script')) await script.dispatch('error');
  await new Promise((resolve) => setImmediate(resolve));
  await submit();
  assert.equal(requests.length, 0);
  assert.match(error.textContent, new RegExp(`^${VERIFICATION_BLOCKED_MESSAGE.replace(/[.?:]/g, '\\$&')}`));
  assert.equal(error.querySelector('a').getAttribute('href'), 'https://discord.gg/example');
  assert.equal(document.head.querySelectorAll('script').length, 1, 'submitting tried to load it again');
});

test('a second press while sending is ignored', async (t) => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const { requests, submit } = page(t, { reply: () => held });
  const first = submit();
  await submit();
  assert.equal(requests.length, 1);
  release(new Response('{}', { status: 201 }));
  await first;
});

test('a service that never answers times out with the retry message, and the form can be sent again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // A stalled connection: no response ever arrives, and the abort is ignored.
  const { requests, error, button, submit, resets } = page(t, {
    reply: (count) => (count === 1 ? new Promise(() => {}) : new Response('{}', { status: 201 })),
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  submit();
  await settle();
  const { signal } = requests[0].init;
  assert.ok(signal, 'the request can be aborted');
  assert.equal(button.getAttribute('aria-disabled'), 'true', 'still sending');

  t.mock.timers.tick(SUBMIT_TIMEOUT_MS - 1);
  await settle();
  assert.equal(error.classList.contains('hidden'), true, 'not before the timeout');

  t.mock.timers.tick(1);
  await settle();
  assert.equal(signal.aborted, true, 'the request is aborted');
  assert.match(error.textContent, new RegExp(`^${UNREACHABLE_MESSAGE.replace(/[.?]/g, '\\$&')}`));
  assert.equal(button.getAttribute('aria-disabled'), null, 'the button is available again');
  assert.equal(resets(), 0, 'what was typed is kept');

  await submit();
  assert.equal(requests.length, 2, 'a retry is sent');
});

test('the form waits longer than nginx gives the submissions service', () => {
  // A shorter wait would report a failure for a submission that then goes
  // through, and a retry would open a duplicate pull request.
  const conf = readFileSync(new URL('../../nginx.conf', import.meta.url), 'utf8');
  // Each /api/submit/ location, up to the proxy_read_timeout it sets.
  const submitTimeouts = [...conf.matchAll(/^\s*location [^{\n]*\/api\/submit\/[^{\n]*\{[^]*?proxy_read_timeout (\d+)s;/gm)].map(([, seconds]) => Number(seconds));
  assert.ok(submitTimeouts.length >= 2, 'found the /api/submit/ locations');
  assert.ok(SUBMIT_TIMEOUT_MS >= 2 * Math.max(...submitTimeouts) * 1000, 'with room for the upload');
});
