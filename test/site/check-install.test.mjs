import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { installProblems, readJson, lockfileMismatches } from '../../scripts/check-install.mjs';

const locked = {
  packages: {
    '': { dependencies: { astro: '^7.4.13' }, devDependencies: { typescript: '^6.0.3' } },
    'node_modules/astro': { version: '7.4.13' },
    'node_modules/typescript': { version: '6.0.3' },
    'node_modules/unified': { version: '11.0.5' },
    'node_modules/astro/node_modules/vite': { version: '7.1.0' },
    'node_modules/@esbuild/darwin-arm64': { version: '0.25.0', optional: true },
  },
};

const installed = (changes = {}) => {
  const packages = Object.fromEntries(
    Object.entries(locked.packages).filter(([key]) => key !== '' && !key.includes('darwin'))
  );
  for (const [key, version] of Object.entries(changes)) {
    if (version === null) delete packages[key];
    else packages[key] = { version };
  }
  return { packages };
};

test('should accept an install that matches the lockfile', () => {
  // The optional package for another platform is not installed, and that is fine.
  assert.deepEqual(lockfileMismatches(locked, installed()), []);
});

test('should name a package installed at another version', () => {
  assert.deepEqual(lockfileMismatches(locked, installed({ 'node_modules/astro': '6.1.0' })), [
    'astro: installed 6.1.0, the lockfile has 7.4.13',
  ]);
  assert.deepEqual(lockfileMismatches(locked, installed({ 'node_modules/unified': '10.1.2' })), [
    'unified: installed 10.1.2, the lockfile has 11.0.5',
  ]);
  assert.deepEqual(lockfileMismatches(locked, installed({ 'node_modules/astro/node_modules/vite': '6.0.0' })), [
    'vite: installed 6.0.0, the lockfile has 7.1.0',
  ]);
});

test('should name a direct dependency that is not installed', () => {
  assert.deepEqual(lockfileMismatches(locked, installed({ 'node_modules/typescript': null })), [
    'typescript: not installed, the lockfile has 6.0.3',
  ]);
});

test('should report a missing node_modules, and stay quiet without a lockfile', () => {
  assert.equal(lockfileMismatches(locked, null).length, 1);
  assert.deepEqual(lockfileMismatches(null, null), []);
});

test('should fail on a malformed lockfile instead of passing it', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'check-install-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'node_modules'));
  fs.writeFileSync(path.join(root, 'node_modules', '.package-lock.json'), JSON.stringify(installed()));

  // No lockfile at all: nothing to compare against.
  assert.equal(readJson(path.join(root, 'package-lock.json')), null);
  assert.deepEqual(installProblems(root), []);

  // A lockfile that does not parse (a botched merge) must stop the run.
  fs.writeFileSync(path.join(root, 'package-lock.json'), '{\n<<<<<<< HEAD\n');
  assert.throws(() => installProblems(root), /package-lock\.json is not valid JSON/);

  fs.writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify(locked));
  assert.deepEqual(installProblems(root), []);
});

test('should run before dev, build, check and the tests that need node_modules', () => {
  const { scripts } = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  for (const name of ['dev', 'build', 'check', 'test', 'test:site']) {
    assert.equal(scripts[`pre${name}`], 'node scripts/check-install.mjs', `pre${name}`);
  }
  // The service jobs in CI run these without `npm ci`.
  for (const name of ['test:submissions', 'test:status']) {
    assert.equal(scripts[`pre${name}`], undefined, `pre${name}`);
  }
});

test('should pass against this checkout, and be skippable', () => {
  const script = fileURLToPath(new URL('../../scripts/check-install.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const skipped = spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env: { ...process.env, SKIP_INSTALL_CHECK: '1' },
  });
  assert.equal(skipped.status, 0);
});
