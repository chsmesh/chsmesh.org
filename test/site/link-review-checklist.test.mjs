// scripts/link-review-checklist.mjs: the external links lychee skipped, as a
// checklist for `scripts/check-links.sh manual`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { reviewChecklist } from '../../scripts/link-review-checklist.mjs';

const report = {
  excluded_map: {
    'dist/resources/index.html': [
      { url: 'https://example.com/b' },
      { url: 'mailto:hello@example.com' },
      { url: 'https://chsmesh.org/guides/' },
    ],
    'dist/index.html': [{ url: 'https://example.com/b' }, { url: 'http://example.org/a' }],
  },
};

test('should list each unverified external link once, with the pages that link to it', () => {
  assert.deepEqual(reviewChecklist(report), [
    '- [ ] http://example.org/a (on `/`)',
    '- [ ] https://example.com/b (on `/`, `/resources/`)',
  ]);
  assert.deepEqual(reviewChecklist({}), []);
});

test('should not run on import, and should print the checklist when run', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'link-review-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'report.json');
  fs.writeFileSync(file, JSON.stringify(report));
  const script = fileURLToPath(new URL('../../scripts/link-review-checklist.mjs', import.meta.url));

  const run = spawnSync(process.execPath, [script, file], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, reviewChecklist(report).join('\n') + '\n');

  const missing = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Usage/);
});
