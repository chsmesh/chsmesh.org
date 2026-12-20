#!/usr/bin/env node
// @ts-check
/**
 * Fail when an `npm install` changed what package-lock.json resolves to.
 *
 *   node scripts/check-lockfile.mjs <lockfile before> <lockfile after>
 *
 * The image build installs with `npm install`, not `npm ci` (see Dockerfile),
 * and `npm install` quietly picks new versions when package.json and the
 * lockfile disagree. The build keeps a copy of the committed lockfile, and
 * this compares it with the one npm left behind.
 *
 * It compares the packages, not the bytes: npm versions write the file a
 * little differently (npm 11 records a `libc` field that npm 10 drops), and
 * that is not a change in what gets installed.
 */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

/** The fields that decide which code a lockfile entry installs. */
const FIELDS = ['version', 'resolved', 'integrity'];

/**
 * @param {{ packages?: Record<string, Record<string, unknown>> }} before the committed lockfile
 * @param {{ packages?: Record<string, Record<string, unknown>> }} after the lockfile after `npm install`
 * @returns {string[]} one line per package that was added, removed or changed
 */
export function lockfileChanges(before, after) {
  const was = before.packages ?? {};
  const now = after.packages ?? {};
  const changes = [];
  for (const key of [...new Set([...Object.keys(was), ...Object.keys(now)])].sort()) {
    if (key === '') continue;
    const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const old = was[key];
    const current = now[key];
    if (!old) changes.push(`${name}: ${current?.version} was added`);
    else if (!current) changes.push(`${name}: ${old.version} was removed`);
    else if (FIELDS.some((field) => old[field] !== current[field])) {
      changes.push(`${name}: ${old.version} became ${current.version}`);
    }
  }
  return changes;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [before, after] = process.argv.slice(2).map((file) => JSON.parse(fs.readFileSync(file, 'utf8')));
  const changes = lockfileChanges(before, after);
  if (changes.length > 0) {
    const shown = changes.slice(0, 20);
    const more = changes.length - shown.length;
    console.error(
      [
        'ERROR: package-lock.json is out of step with package.json. `npm install` changed it:',
        ...shown.map((line) => `  ${line}`),
        ...(more > 0 ? [`  and ${more} more`] : []),
        'Run `npm install` locally and commit package-lock.json.',
      ].join('\n'),
    );
    process.exit(1);
  }
  console.log('package-lock.json is in step with package.json.');
}
