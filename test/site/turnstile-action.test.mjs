// Each submission form renders its Turnstile widget with
// turnstileAction(kind) (src/utils/form/formContract.ts), and the submissions
// service refuses a token whose action is not the one it expects for the
// route (services/submissions/turnstile.mjs). The two are written on either
// side of the network, so renaming one would pass every other test and then
// refuse every real submission. This runs each form's action through the
// service's own check.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTurnstileVerifier } from '../../services/submissions/turnstile.mjs';
import { turnstileAction } from '../../src/utils/form/formContract.ts';

const configs = await import('../../src/utils/form/formConfigs.ts');
const kinds = Object.values(configs)
  .filter((value) => value && typeof value === 'object' && 'kind' in value && Array.isArray(value.fields))
  .map((config) => config.kind);

/** The service's verify, with siteverify answering a valid token minted for `action`. */
const verifierFor = (action) =>
  createTurnstileVerifier({
    secret: 'test-secret',
    siteOrigin: 'https://chsmesh.org',
    fetch: async () => Response.json({ success: true, hostname: 'chsmesh.org', action }),
    log: { log: () => {}, error: () => {} },
  });

test('found the submission forms', () => {
  assert.ok(kinds.length >= 4, `forms: ${kinds.join(', ')}`);
});

for (const kind of kinds) {
  test(`the service accepts the ${kind} form's Turnstile action, and only on its own route`, async () => {
    const verify = verifierFor(turnstileAction(kind));
    assert.equal(await verify('token', '203.0.113.1', kind), 'ok');
    const other = kinds.find((candidate) => candidate !== kind);
    assert.equal(await verify('token', '203.0.113.1', other), 'rejected', `a ${kind} token on the ${other} route`);
  });
}
