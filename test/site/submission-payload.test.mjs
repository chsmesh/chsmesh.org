// How SubmissionForm.astro turns typed values into what it sends
// (src/components/submissionPayload.ts), using the real form configs.
import test from 'node:test';
import assert from 'node:assert/strict';

const { applyPayloadRules, applyTransformRules, formValues, rejectionMessage, OFFLINE_MESSAGE } = await import(
  '../../src/components/submissionPayload.ts'
);
const { meetupFormConfig, resourceFormConfig, guideFormConfig } = await import('../../src/components/formConfigs.ts');

/** What one form sends for the given typed values, before the timestamp and token. */
function payloadFor(config, entries, now = new Date('2026-03-04T05:06:07Z')) {
  const data = applyTransformRules(formValues(Object.entries(entries), config.fields), config.transformRules);
  return applyPayloadRules(data, config.payloadRules, now);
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
  assert.equal(both.featured, false);

  const half = payloadFor(meetupFormConfig, { title: 'Meet', lat: '32.78' });
  assert.equal('coordinates' in half || 'lat' in half, false, 'half a location is dropped, not sent');
});

test('the resource form splits lines and keeps only complete links', () => {
  const data = formValues(Object.entries({ title: 'Radio', pros: ' cheap \n\n small ' }), resourceFormConfig.fields);
  data.links = [
    { label: 'Shop', url: 'https://example.com' },
    { label: 'No URL', url: ' ' },
    { label: '', url: '' },
  ];
  const payload = applyPayloadRules(applyTransformRules(data, resourceFormConfig.transformRules), resourceFormConfig.payloadRules);
  assert.deepEqual(payload.pros, ['cheap', 'small']);
  assert.deepEqual(payload.links, [{ label: 'Shop', url: 'https://example.com' }]);
  assert.equal(payload.order, 999);
});

test('the guide form splits prerequisites on commas', () => {
  const payload = payloadFor(guideFormConfig, { title: 'G', prerequisites: 'a radio, , a phone ' });
  assert.deepEqual(payload.prerequisites, ['a radio', 'a phone']);
});

test('transform rules leave non-strings alone and drop empty optional fields', () => {
  const data = { a: ['x'], b: '3', c: '' };
  const result = applyTransformRules(data, [{ field: 'a', type: 'number' }, { field: 'b', type: 'number' }, { field: 'c', type: 'splitLines', optional: true }]);
  assert.deepEqual(result, { a: ['x'], b: 3 });
});

test('applyTransformRules does not change the data it is given', () => {
  const data = { b: '3', c: '' };
  applyTransformRules(data, [{ field: 'b', type: 'number' }, { field: 'c', type: 'number', optional: true }]);
  assert.deepEqual(data, { b: '3', c: '' });
});

test('addDynamic fills dates from the given clock', () => {
  const now = new Date('2026-03-04T05:06:07Z');
  const payload = applyPayloadRules({}, { addDynamic: [{ field: 'd', value: 'currentDate' }, { field: 't', value: 'currentDateTime' }] }, now);
  assert.deepEqual(payload, { d: '2026-03-04', t: '2026-03-04T05:06:07.000Z' });
});

test('applyPayloadRules does not change the data it is given', () => {
  const data = { lat: 1, lng: 2 };
  applyPayloadRules(data, { nest: [{ sourceFields: ['lat', 'lng'], targetField: 'c' }] });
  assert.deepEqual(data, { lat: 1, lng: 2 });
});

const reply = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status });

test('rejectionMessage explains each refusal, linking Discord only for unknown ones', async () => {
  assert.deepEqual(await rejectionMessage(reply(400, { errors: ['a', 'b', 'c', 'd'] })), { message: 'Please check: a; b; c.', discord: false });
  const verification = await rejectionMessage(reply(400, { ok: false, error: 'verification failed, please retry' }));
  assert.deepEqual(verification, { message: 'The verification check failed. Please try again.', discord: false });
  // A 400 the visitor cannot fix (the service could not read the request) is
  // not blamed on the verification check.
  for (const unreadable of [reply(400, { ok: false, error: 'body is not valid JSON' }), reply(400)]) {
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
