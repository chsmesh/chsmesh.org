import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const workflow = fs.readFileSync(new URL('../../.github/workflows/deploy.yml', import.meta.url), 'utf8');
const komodoCompose = fs.readFileSync(new URL('../../docker-compose.komodo.yml', import.meta.url), 'utf8');

/** The text of one step, from its `- name:` line to the next step. */
function step(name) {
  const start = workflow.indexOf(`      - name: ${name}\n`);
  assert.notEqual(start, -1, `deploy.yml must have the step "${name}"`);
  const end = workflow.indexOf('\n      - name: ', start + 1);
  return workflow.slice(start, end === -1 ? undefined : end);
}

test('should give the deploy workflow no token permissions and no third-party actions', () => {
  assert.match(workflow, /^permissions: \{\}$/m);
  assert.doesNotMatch(workflow, /^\s*permissions:\s*\n/m, 'no job may widen the permissions');
  assert.doesNotMatch(workflow, /^\s*(?:- )?uses:/m);
});

test('should choose the commit before calling the webhook, and not release a re-run of an old one', () => {
  const guard = workflow.indexOf('      - name: Choose the commit to release\n');
  const release = workflow.indexOf('      - name: Run the Komodo release through n8n\n');
  assert.ok(guard !== -1 && guard < release, 'the commit must be chosen first');

  const text = step('Choose the commit to release');
  assert.match(text, /TESTED_SHA: \$\{\{ github\.event\.workflow_run\.head_sha \}\}/);
  assert.match(text, /RUN_ATTEMPT: \$\{\{ github\.run_attempt \}\}/);
  assert.match(text, /git ls-remote "\$REPO_URL" refs\/heads\/main/);
  // An old run that is re-run after main has moved on must not put its
  // commit back into production; a first attempt releases the commit CI passed.
  assert.match(text, /\[ "\$TESTED_SHA" != "\$tip" \] && \[ "\$\{RUN_ATTEMPT:-1\}" -gt 1 \]/);
  // Untrusted event fields reach the shell through env, never by interpolation.
  assert.doesNotMatch(text.slice(text.indexOf('run: |')), /\$\{\{/);
});

test('should run the release and the live check only when a commit was chosen', () => {
  for (const name of ['Run the Komodo release through n8n', 'Check the live site']) {
    assert.match(step(name), /\n        if: steps\.target\.outputs\.release == 'true'\n/, name);
  }
});

test('should send the commit as a signed JWT claim and leave the request otherwise as it was', () => {
  const text = step('Run the Komodo release through n8n');
  assert.match(text, /"iss":"github-actions","sub":"%s","iat":%d,"exp":%d,"sha":"%s"/);
  assert.match(text, /-X POST -H "Authorization: Bearer \$header\.\$payload\.\$signature" \\\n\s+https:\/\/n8n\.sendtrl\.com\/webhook\/deploy\/chsmesh\)/);
  // No body and no query string: nothing for the receiver to trip over.
  assert.doesNotMatch(text, /curl[^\n]*(?:--data|-d |-F )/);
  // The secret only ever signs; it is never echoed or sent.
  assert.equal(text.match(/\$DEPLOY_HOOK_TOKEN/g).length, 2);
  assert.doesNotMatch(text.slice(text.indexOf('run: |')), /\$\{\{/);
});

test('should request the three live paths and the build stamp with plain GETs', () => {
  const text = step('Check the live site');
  for (const path of ["check / '</html>'", "check /sw.js 'const VERSION'", `check /api/status/summary '"infrastructure"'`]) {
    assert.ok(text.includes(path), `live check must include: ${path}`);
  }
  assert.match(text, /get \/version\.json/);
  assert.match(workflow, /^      SITE_URL: https:\/\/chsmesh\.org$/m);
  assert.doesNotMatch(text, /-X |--data|--request/);
});

test('should deploy all three images at the one tag the release sets', () => {
  // The chsmesh-release Action sets CHSMESH_IMAGE_TAG to the commit it built.
  // A service left on a fixed tag could run code from a different commit.
  const images = [...komodoCompose.matchAll(/^\s+image: (\S+)$/gm)].map((match) => match[1]);
  assert.equal(images.length, 3);
  for (const image of images) assert.match(image, /^ghcr\.io\/chsmesh\/[a-z-]+:\$\{CHSMESH_IMAGE_TAG:-latest\}$/);
});
