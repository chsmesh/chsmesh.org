#!/usr/bin/env node
// @ts-check
/**
 * Stop early when node_modules does not match package-lock.json.
 *
 * After a pull that changes dependencies, an old node_modules fails in
 * confusing ways deep inside the build or the tests (a missing export, a
 * module that cannot be found). This runs before `npm run dev`, `build`,
 * `check` and `test` (the `pre*` scripts in package.json) and says what to do
 * instead: run `npm ci`.
 *
 * It only reads two JSON files: package-lock.json and the copy npm keeps of
 * what it installed, node_modules/.package-lock.json. Set
 * SKIP_INSTALL_CHECK=1 to skip it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Read a JSON file. A missing file is null: there is no lockfile to check
 * against, or nothing was installed. A file that is there but does not parse
 * throws, because lockfileMismatches would read null as "nothing to compare"
 * and let a corrupt package-lock.json pass.
 *
 * @param {string} file
 * @returns {unknown}
 */
export function readJson(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return null;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} is not valid JSON (${/** @type {Error} */ (error).message}). Restore it from git or rerun \`npm install\`.`);
  }
}

/**
 * The problems with the install in a checkout at `root`: lockfileMismatches
 * on the two lockfiles read from disk.
 *
 * @param {string} root
 * @returns {string[]}
 */
export function installProblems(root) {
  return lockfileMismatches(
    /** @type {Parameters<typeof lockfileMismatches>[0]} */ (readJson(path.join(root, 'package-lock.json'))),
    /** @type {Parameters<typeof lockfileMismatches>[1]} */ (readJson(path.join(root, 'node_modules', '.package-lock.json'))),
  );
}

/**
 * Compare the lockfile with what npm recorded as installed.
 *
 * A package counts as stale when it is installed at a version other than the
 * locked one, or when a direct dependency of the project is not installed at
 * all. Other missing packages are ignored: npm leaves out optional packages
 * built for another platform.
 *
 * @param {{ packages?: Record<string, { version?: string, dependencies?: Record<string, string>, devDependencies?: Record<string, string> }> } | null} locked
 *   package-lock.json
 * @param {{ packages?: Record<string, { version?: string }> } | null} installed
 *   node_modules/.package-lock.json, or null when there is none
 * @returns {string[]} one line per problem; empty when the install is current
 */
export function lockfileMismatches(locked, installed) {
  if (!locked?.packages) return [];
  if (!installed?.packages) return ['node_modules is missing or was not installed by npm'];

  const root = locked.packages[''] ?? {};
  const direct = new Set(
    Object.keys({ ...root.dependencies, ...root.devDependencies }).map((name) => `node_modules/${name}`),
  );

  const problems = [];
  for (const [key, want] of Object.entries(locked.packages)) {
    if (!key.startsWith('node_modules/')) continue;
    const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const have = installed.packages[key];
    if (!have) {
      if (direct.has(key)) problems.push(`${name}: not installed, the lockfile has ${want.version}`);
    } else if (have.version !== want.version) {
      problems.push(`${name}: installed ${have.version}, the lockfile has ${want.version}`);
    }
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.SKIP_INSTALL_CHECK !== '1') {
    let problems;
    try {
      problems = installProblems(fileURLToPath(new URL('..', import.meta.url)));
    } catch (error) {
      console.error(/** @type {Error} */ (error).message);
      process.exit(1);
    }
    if (problems.length > 0) {
      const shown = problems.slice(0, 5);
      const more = problems.length - shown.length;
      console.error(
        [
          'The installed packages do not match package-lock.json:',
          ...shown.map((line) => `  ${line}`),
          ...(more > 0 ? [`  and ${more} more`] : []),
          'Run `npm ci` and try again. (SKIP_INSTALL_CHECK=1 skips this check.)',
        ].join('\n'),
      );
      process.exit(1);
    }
  }
}
