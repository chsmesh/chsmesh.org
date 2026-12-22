// How SubmissionForm.astro turns typed values into what it sends
// (src/client/form/submissionPayload.ts), using the real form configs.
import test from 'node:test';
import assert from 'node:assert/strict';

const { applyFieldRules, applyPayloadRules, formValues, rejectionMessage, OFFLINE_MESSAGE } = await import(
  '../../src/client/form/submissionPayload.ts'
);
const { meetupFormConfig, resourceFormConfig, guideFormConfig } = await import('../../src/utils/form/formConfigs.ts');
const { readConfig } = await import('../../services/submissions/server.mjs');

/** What one form sends for the given typed values, before the Turnstile token. */
function payloadFor(config, entries) {
  const data = applyFieldRules(formValues(Object.entries(entries), config.fields), config.fields);
  return applyPayloadRules(data, config.payloadRules);
}

test('formValues drops empty optional fields and keeps empty required ones', () => {
  const fields = [
    { name: 'title', label: 'Title', type: 'text', required: true },
    { name: 'note', label: 'Note', type: 'text' },
  ];
  assert.deepEqual(formValues([['title', ''], ['note', ''], ['extra', '']], fields), { title: '' });
  assert.deepEqual(formValues([['title', 'Hi'], ['note', 'x']], fields), { title: 'Hi', note: 'x' });
});

test('the meetup form nests coordinates only when both are given', () => {
  const both = payloadFor(meetupFormConfig, { title: 'Meet', lat: '32.78', lng: '-79.93', maxAttendees: '' });
  assert.deepEqual(both.coordinates, { lat: 32.78, lng: -79.93 });
  assert.equal('lat' in both || 'lng' in both || 'maxAttendees' in both, false);

  const half = payloadFor(meetupFormConfig, { title: 'Meet', lat: '32.78' });
  assert.equal('coordinates' in half || 'lat' in half, false, 'half a location is dropped, not sent');
});

test('the resource form splits lines and keeps only complete links', () => {
  const data = formValues(Object.entries({ title: 'Radio', pros: ' cheap \n\n small ' }), resourceFormConfig.fields);
  data.links = [
    { label: 'Shop', url: 'https://example.com', type: '' },
    { label: 'No URL', url: ' ', type: 'docs' },
    { label: '', url: '', type: 'shop' },
  ];
  const payload = applyPayloadRules(applyFieldRules(data, resourceFormConfig.fields), resourceFormConfig.payloadRules);
  assert.deepEqual(payload.pros, ['cheap', 'small']);
  assert.deepEqual(payload.links, [{ label: 'Shop', url: 'https://example.com', type: '' }], 'an entry needs its required label and URL');
  assert.equal('order' in payload || 'featured' in payload, false, 'the service sets those itself');
});

test('the guide form splits prerequisites on commas', () => {
  const payload = payloadFor(guideFormConfig, { title: 'G', prerequisites: 'a radio, , a phone ' });
  assert.deepEqual(payload.prerequisites, ['a radio', 'a phone']);
});

const field = (name, extra) => ({ name, label: name, type: 'text', ...extra });

test('field rules leave non-strings alone, keep an empty required field and drop empty optional ones', () => {
  const data = { a: ['x'], b: '3', c: '', d: '' };
  const fields = [field('a', { type: 'number' }), field('b', { type: 'number' }), field('c', { split: 'lines' }), field('d', { type: 'number', required: true })];
  assert.deepEqual(applyFieldRules(data, fields), { a: ['x'], b: 3, d: '' });
});

test('a dynamic-array field with no required subfield keeps any entry with one value', () => {
  const tags = field('tags', { type: 'dynamic-array', subFields: [field('name'), field('note')] });
  const data = { tags: [{ name: '', note: 'x' }, { name: ' ', note: '' }] };
  assert.deepEqual(applyFieldRules(data, [tags]).tags, [{ name: '', note: 'x' }]);
});

test('applyFieldRules does not change the data it is given', () => {
  const data = { b: '3', c: '' };
  applyFieldRules(data, [field('b', { type: 'number' }), field('c', { type: 'number' })]);
  assert.deepEqual(data, { b: '3', c: '' });
});

test('applyPayloadRules does not change the data it is given', () => {
  const data = { lat: 1, lng: 2 };
  applyPayloadRules(data, { nest: [{ sourceFields: ['lat', 'lng'], targetField: 'c' }] });
  assert.deepEqual(data, { lat: 1, lng: 2 });
});

const reply = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status });

test('rejectionMessage explains each refusal, linking Discord only for unknown ones', async () => {
  const fields = reply(400, { ok: false, error: 'some fields need fixing', errors: ['a', 'b', 'c', 'd'] });
  assert.deepEqual(await rejectionMessage(fields), { message: 'Please check: a; b; c.', discord: false });
  const verification = await rejectionMessage(reply(400, { ok: false, error: 'verification failed, please retry', errors: [] }));
  assert.deepEqual(verification, { message: 'The verification check failed. Please try again.', discord: false });
  // A 400 the visitor cannot fix (the service could not read the request) is
  // not blamed on the verification check.
  for (const unreadable of [reply(400, { ok: false, error: 'body is not valid JSON', errors: [] }), reply(400)]) {
    const { message, discord } = await rejectionMessage(unreadable);
    assert.doesNotMatch(message, /verification/);
    assert.match(message, /error 400/);
    assert.equal(discord, true);
  }
  assert.equal((await rejectionMessage(reply(413))).discord, false);
  assert.equal((await rejectionMessage(reply(429))).discord, false);
  const unknown = await rejectionMessage(reply(502));
  assert.equal(unknown.discord, true);
  assert.match(unknown.message, /error 502/);
  assert.match(OFFLINE_MESSAGE, /still here/);
});

// The real service's 400s, read by the real client: the two sides must agree
// on the body's shape and on which refusals the visitor can fix.
test('rejectionMessage reads every 400 the submissions service sends', async (t) => {
  const { createServer } = await import('../../services/submissions/server.mjs');
  const origin = 'https://example.test';
  const config = readConfig({ SITE_ORIGIN: origin, GITHUB_TOKEN: 'token', TURNSTILE_SECRET: 'secret' });
  // Cloudflare accepts the token 'good' and refuses any other; nothing else is called.
  const fetch = async (url, init) => {
    assert.match(String(url), /challenges\.cloudflare\.com/);
    const verdict = JSON.parse(init.body).response === 'good' ? { success: true, hostname: 'example.test', action: 'submit-guide' } : { success: false };
    return new Response(JSON.stringify(verdict), { headers: { 'content-type': 'application/json' } });
  };
  const server = createServer(config, { fetch, log: { log() {}, warn() {}, error() {} } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const submit = (body) =>
    globalThis.fetch(`http://127.0.0.1:${port}/api/submit/guide`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body });

  const fields = await rejectionMessage(await submit(JSON.stringify({ title: '', turnstileToken: 'good' })));
  assert.match(fields.message, /^Please check: /);
  assert.equal(fields.discord, false);

  const verification = await rejectionMessage(await submit(JSON.stringify({ title: 'T', turnstileToken: 'bad' })));
  assert.deepEqual(verification, { message: 'The verification check failed. Please try again.', discord: false });

  for (const body of ['{"title":', '[]']) {
    const unreadable = await rejectionMessage(await submit(body));
    assert.match(unreadable.message, /error 400/, body);
    assert.equal(unreadable.discord, true, body);
  }
});
