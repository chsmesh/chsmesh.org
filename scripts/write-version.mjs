#!/usr/bin/env node
// @ts-check
/**
 * Write dist/version.json: `{"commit":"<sha>"}`, the commit the site was
 * built from. The image build runs it after `astro build` (see Dockerfile),
 * and the Deploy workflow reads https://chsmesh.org/version.json afterwards
 * to check which commit is live.
 *
 * The commit comes from, in order:
 *   1. the SOURCE_COMMIT environment variable (the Dockerfile build arg),
 *   2. the checkout's .git directory. Only HEAD, refs/heads/ and packed-refs
 *      are needed, which is all .dockerignore lets into the build context,
 *   3. otherwise "unknown".
 *
 * It never fails for want of a commit: a build with no .git and no build arg
 * still succeeds and is stamped "unknown".
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const UNKNOWN = 'unknown';

/** A full SHA-1 or SHA-256 object name, lower case. */
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** @param {string} file */
const readOrNull = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

/**
 * The commit HEAD points at, read from the files of a .git directory without
 * running git (the build image has none).
 *
 * @param {string} gitDir
 * @returns {string | null}
 */
export function commitFromGitDir(gitDir) {
  const head = readOrNull(path.join(gitDir, 'HEAD'))?.trim();
  if (!head) return null;
  if (COMMIT.test(head)) return head; // detached HEAD

  const ref = head.match(/^ref: (refs\/heads\/[^\s]+)$/)?.[1];
  // No "..": the ref name becomes a path under gitDir.
  if (!ref || ref.split('/').includes('..')) return null;

  // A loose ref is newer than the same name in packed-refs.
  const loose = readOrNull(path.join(gitDir, ref))?.trim();
  if (loose && COMMIT.test(loose)) return loose;

  for (const line of (readOrNull(path.join(gitDir, 'packed-refs')) ?? '').split('\n')) {
    const [sha, name] = line.trim().split(' ');
    if (sha && name === ref && COMMIT.test(sha)) return sha;
  }
  return null;
}

/**
 * @param {{ env?: Record<string, string | undefined>, gitDir?: string }} [options]
 * @returns {string} a full commit SHA, or "unknown"
 */
export function resolveCommit({ env = process.env, gitDir } = {}) {
  const fromEnv = (env.SOURCE_COMMIT ?? '').trim().toLowerCase();
  if (COMMIT.test(fromEnv)) return fromEnv;
  return (gitDir && commitFromGitDir(gitDir)) || UNKNOWN;
}

/**
 * The text of version.json.
 *
 * @param {string} commit
 */
export const versionJson = (commit) => `${JSON.stringify({ commit })}\n`;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const dist = path.join(root, 'dist');
  if (!fs.existsSync(dist)) {
    console.error('No dist/ directory: run `npm run build` first.');
    process.exit(1);
  }
  const commit = resolveCommit({ gitDir: path.join(root, '.git') });
  fs.writeFileSync(path.join(dist, 'version.json'), versionJson(commit));
  console.log(`dist/version.json: commit ${commit}`);
}
