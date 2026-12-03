import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UNKNOWN, commitFromGitDir, resolveCommit, versionJson } from '../../scripts/write-version.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

/** A throwaway .git directory holding just the given files. */
function gitDir(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chsmesh-git-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

test('should read the commit of a branch checkout from its loose ref', (t) => {
  const dir = gitDir(t, { HEAD: 'ref: refs/heads/main\n', 'refs/heads/main': `${A}\n` });
  assert.equal(commitFromGitDir(dir), A);
});

test('should read a detached HEAD', (t) => {
  assert.equal(commitFromGitDir(gitDir(t, { HEAD: `${A}\n` })), A);
});

test('should fall back to packed-refs, and prefer the loose ref over it', (t) => {
  const packed = `# pack-refs with: peeled fully-peeled sorted\n${B} refs/heads/main\n${A} refs/heads/other\n`;
  const packedOnly = gitDir(t, { HEAD: 'ref: refs/heads/main\n', 'packed-refs': packed });
  assert.equal(commitFromGitDir(packedOnly), B);

  const both = gitDir(t, { HEAD: 'ref: refs/heads/main\n', 'packed-refs': packed, 'refs/heads/main': `${A}\n` });
  assert.equal(commitFromGitDir(both), A);
});

test('should give no commit rather than throw when .git is missing, a file, or unreadable', (t) => {
  assert.equal(commitFromGitDir(path.join(os.tmpdir(), 'chsmesh-no-such-dir')), null);
  // A git worktree's .git is a file, not a directory.
  const dir = gitDir(t, { '.git': 'gitdir: /somewhere/else\n' });
  assert.equal(commitFromGitDir(path.join(dir, '.git')), null);
  assert.equal(commitFromGitDir(gitDir(t, { HEAD: 'ref: refs/heads/main\n' })), null);
  assert.equal(commitFromGitDir(gitDir(t, { HEAD: 'ref: refs/heads/../../HEAD\n' })), null);
  assert.equal(commitFromGitDir(gitDir(t, { HEAD: 'not a commit\n' })), null);
});

test('should prefer a valid SOURCE_COMMIT build arg and ignore an empty or malformed one', (t) => {
  const dir = gitDir(t, { HEAD: `${A}\n` });
  assert.equal(resolveCommit({ env: { SOURCE_COMMIT: B.toUpperCase() }, gitDir: dir }), B);
  for (const value of ['', 'unknown', 'main', 'abc123', `${B}"}`]) {
    assert.equal(resolveCommit({ env: { SOURCE_COMMIT: value }, gitDir: dir }), A, `SOURCE_COMMIT=${value}`);
  }
});

test('should stamp "unknown" when there is neither a build arg nor a .git directory', () => {
  assert.equal(resolveCommit({ env: {}, gitDir: path.join(os.tmpdir(), 'chsmesh-no-such-dir') }), UNKNOWN);
  assert.equal(resolveCommit({ env: {} }), UNKNOWN);
  assert.deepEqual(JSON.parse(versionJson(UNKNOWN)), { commit: 'unknown' });
});

test('should let only the files the stamp reads from .git into the build context', () => {
  const ignore = fs.readFileSync(new URL('../../.dockerignore', import.meta.url), 'utf8').split('\n');
  const exceptions = ignore.filter((line) => line.startsWith('!.git'));
  assert.deepEqual(exceptions.sort(), ['!.git/HEAD', '!.git/packed-refs', '!.git/refs/heads']);
  // An exception only applies after the rule it overrides.
  assert.ok(ignore.indexOf('.git') !== -1 && ignore.indexOf('.git') < ignore.indexOf('!.git/HEAD'));
});

test('should stamp the image after the build, with a build arg that defaults to unknown', () => {
  const dockerfile = fs.readFileSync(new URL('../../Dockerfile', import.meta.url), 'utf8');
  assert.match(dockerfile, /^ARG SOURCE_COMMIT=unknown$/m);
  assert.match(dockerfile, /^ENV SOURCE_COMMIT=\$SOURCE_COMMIT$/m);
  assert.match(dockerfile, /npm run build && npm run build:pdf && node scripts\/write-version\.mjs/);
});
