// Checks that the build in dist/ - the one that is deployed - holds none of
// the test entries in test/fixtures/content/. They are named fixture-* and
// only load when CONTENT_FIXTURES=1 (src/content.config.ts), which only
// `npm run test:fixtures` sets, building into dist-fixtures/. Run after
// `npm run build` (`npm run test:build`, as CI does).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = join(root, 'dist');
const skip = process.env.REQUIRE_DIST ? false : 'checks dist/ - run `npm run build && npm run test:build`';

test('should keep the test fixtures out of dist/', { skip }, () => {
  const files = readdirSync(dist, { recursive: true }).map(String);
  assert.ok(files.length > 0, 'dist/ is empty');
  assert.deepEqual(files.filter((file) => /fixture/i.test(file)), [], 'fixture files in dist/');
  for (const file of files.filter((name) => /\.(?:html|xml|js)$/.test(name) && !name.startsWith('admin'))) {
    assert.doesNotMatch(readFileSync(join(dist, file), 'utf8'), /fixture-/, `dist/${file} mentions a fixture`);
  }
});
