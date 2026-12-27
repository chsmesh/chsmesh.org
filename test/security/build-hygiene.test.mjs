// Guards for the build and repository set-up: the image build must notice a
// stale lockfile, the ignore files must keep local tool state out of git and
// out of the build context, Dependabot must cover every place a version is
// pinned, and the copies of a setting that live in two files must agree.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { lockfileChanges } from '../../scripts/check-lockfile.mjs';

const read = (file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
const lines = (file) => read(file).split('\n').map((line) => line.trim());

const dockerfiles = ['Dockerfile', 'services/submissions/Dockerfile', 'services/status/Dockerfile'];
const composeFiles = ['docker-compose.yml', 'docker-compose.server.yml', 'docker-compose.komodo.yml'];

/** The `healthcheck:` mapping of one top-level compose service. */
function healthcheck(compose, name) {
  const start = compose.indexOf(`\n  ${name}:\n`);
  assert.notEqual(start, -1, `compose file must define the ${name} service`);
  const block = compose.slice(start).match(/\n    healthcheck:\n((?:      \S.*\n)+)/);
  assert.ok(block, `${name} must have a healthcheck`);
  return block[1];
}

/** One RUN instruction, with its continuation lines, that contains `text`. */
function runStep(dockerfile, text) {
  const steps = dockerfile.match(/^RUN (?:.*\\\n)*.*$/gm) ?? [];
  const step = steps.find((candidate) => candidate.includes(text));
  assert.ok(step, `the Dockerfile must have a RUN step with: ${text}`);
  return step;
}

test('should fail the image build when npm install changes the lockfile', () => {
  const dockerfile = read('Dockerfile');
  const step = runStep(dockerfile, 'npm install --prefer-offline');
  const copy = step.indexOf('cp package-lock.json /tmp/package-lock.json && ');
  const install = step.indexOf('npm install --prefer-offline && ');
  const compare = step.indexOf('node scripts/check-lockfile.mjs /tmp/package-lock.json package-lock.json && ');
  assert.ok(copy !== -1 && copy < install, 'the lockfile must be copied before the install');
  assert.ok(compare > install, 'the lockfile must be compared with the copy after the install');
  // The script has to be in the image before the step that runs it.
  const copied = dockerfile.indexOf('\nCOPY scripts/check-lockfile.mjs scripts/\n');
  assert.ok(copied !== -1 && copied < dockerfile.indexOf(step));
});

test('should tell a lockfile npm rewrote from one whose packages changed', () => {
  const entry = (version) => ({
    version,
    resolved: `https://registry.npmjs.org/astro/-/astro-${version}.tgz`,
    integrity: `sha512-${version}`,
  });
  const before = { packages: { '': { version: '0.0.1' }, 'node_modules/astro': { ...entry('7.4.13'), libc: ['glibc'] } } };

  // npm 10 drops the `libc` field npm 11 writes: not a change.
  assert.deepEqual(lockfileChanges(before, { packages: { '': {}, 'node_modules/astro': entry('7.4.13') } }), []);
  assert.deepEqual(lockfileChanges(before, { packages: { 'node_modules/astro': entry('7.4.14') } }), [
    'astro: 7.4.13 became 7.4.14',
  ]);
  assert.deepEqual(
    lockfileChanges(before, { packages: { 'node_modules/astro': { ...entry('7.4.13'), integrity: 'sha512-other' } } }),
    ['astro: 7.4.13 became 7.4.13']
  );
  assert.deepEqual(
    lockfileChanges(before, { packages: { 'node_modules/astro': entry('7.4.13'), 'node_modules/a/node_modules/left-pad': entry('1.3.0') } }),
    ['left-pad: 1.3.0 was added']
  );
  assert.deepEqual(lockfileChanges(before, { packages: {} }), ['astro: 7.4.13 was removed']);
});

test('should exit non-zero from the lockfile check only when the packages changed', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chsmesh-lock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('../../scripts/check-lockfile.mjs', import.meta.url));
  const committed = fileURLToPath(new URL('../../package-lock.json', import.meta.url));
  const run = (after) => spawnSync(process.execPath, [script, committed, after], { encoding: 'utf8' });

  assert.equal(run(committed).status, 0);

  const lock = JSON.parse(read('package-lock.json'));
  lock.packages['node_modules/astro'].version = '0.0.0';
  const changed = path.join(dir, 'package-lock.json');
  fs.writeFileSync(changed, JSON.stringify(lock));
  const result = run(changed);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /astro: \S+ became 0\.0\.0/);
});

test('should take the Chromium system libraries from the snapshot the base image was built from', () => {
  const step = runStep(read('Dockerfile'), 'playwright-core install --with-deps');
  const sources = '/etc/apt/sources.list.d/debian.sources';
  // No snapshot named by the base image means no pinned packages: stop.
  assert.ok(step.startsWith(`RUN grep -q '^# http://snapshot\\.debian\\.org/' ${sources} && \\\n`));
  const rewrite = step.indexOf(String.raw`sed -i -e '/^URIs: /d' -e 's|^# \(http://snapshot\.debian\.org/\)|URIs: \1|'`);
  assert.ok(rewrite !== -1, 'apt must be pointed at the snapshot');
  assert.ok(rewrite < step.indexOf('playwright-core install'), 'apt must be pointed at the snapshot before the install');
});

test('should pin every base image by digest and give every image a HEALTHCHECK', () => {
  for (const file of dockerfiles) {
    const dockerfile = read(file);
    const from = dockerfile.split('\n').filter((line) => /^FROM\s/.test(line));
    assert.ok(from.length > 0);
    for (const line of from) assert.match(line, /@sha256:[a-f0-9]{64}/, `${file}: ${line}`);
    // nginx and both services listen on IPv4 only; busybox wget does not fall
    // back from ::1, so `localhost` would never pass.
    assert.match(
      dockerfile,
      /^HEALTHCHECK [^\n]*\\\n\s+CMD wget -qO- http:\/\/127\.0\.0\.1:\d+\/\S* /m,
      `${file} must have a HEALTHCHECK`
    );
  }
});

test('should run the same health checks in all three compose files', () => {
  const [local, ...others] = composeFiles.map(read);
  for (const service of ['chsmesh', 'submissions', 'status']) {
    const expected = healthcheck(local, service);
    for (const [index, compose] of others.entries()) {
      assert.equal(healthcheck(compose, service), expected, `${composeFiles[index + 1]}: ${service} healthcheck`);
    }
  }
  assert.match(healthcheck(local, 'chsmesh'), /start_period: 10s/);
});

test('should keep local tool state out of git', () => {
  const ignored = lines('.gitignore');
  for (const entry of ['.claude/worktrees/', '.playwright-mcp/', 'node_modules', '/dist/', '.astro/', '.env']) {
    assert.ok(ignored.includes(entry), `.gitignore must list ${entry}`);
  }
});

test('should keep everything the build does not read out of the build context', () => {
  const ignored = lines('.dockerignore');
  for (const entry of ['node_modules', 'dist', 'docs', 'test', '.github', '.vscode', '.claude', '.playwright-mcp', '.astro', '.git', '.env', '.env.*']) {
    assert.ok(ignored.includes(entry), `.dockerignore must list ${entry}`);
  }
  // scripts/write-version.mjs reads the commit from these; without them the
  // image is stamped "unknown" and the Deploy workflow's live check fails.
  const git = ignored.indexOf('.git');
  for (const entry of ['!.git/HEAD', '!.git/refs/heads', '!.git/packed-refs']) {
    assert.ok(ignored.indexOf(entry) > git, `.dockerignore must let ${entry.slice(1)} through, after the .git line`);
  }
  // Nothing the Dockerfile copies or the build reads may be ignored.
  for (const entry of ['src', 'public', 'scripts', 'nginx.conf', 'security-headers.conf', 'package.json', 'package-lock.json', 'astro.config.mjs', 'tsconfig.json']) {
    assert.ok(!ignored.includes(entry), `.dockerignore must not list ${entry}`);
  }
});

test('should have Dependabot watch npm, every Dockerfile and the workflows, weekly and grouped', () => {
  const config = read('.github/dependabot.yml');
  const updates = config.split(/\n  - package-ecosystem: /).slice(1);
  const byEcosystem = Object.fromEntries(updates.map((text) => [text.slice(0, text.indexOf('\n')), text]));
  assert.deepEqual(Object.keys(byEcosystem).sort(), ['docker', 'github-actions', 'npm']);

  for (const [name, text] of Object.entries(byEcosystem)) {
    assert.match(text, /\n    schedule:\n      interval: weekly\n/, `${name} must run weekly`);
    assert.match(text, /\n    groups:\n/, `${name} updates must be grouped`);
  }
  for (const file of dockerfiles) {
    const directory = `/${file.replace(/\/?Dockerfile$/, '')}`;
    assert.ok(byEcosystem.docker.includes(`\n      - ${directory}\n`), `Dependabot must watch ${file}`);
  }
  assert.ok(byEcosystem.npm.includes('\n      - /\n'));
});

test('should ignore only the updates that cannot be taken, each with its reason', () => {
  const config = read('.github/dependabot.yml');
  const explained = [...config.matchAll(/\n(?:      #.*\n)+      - dependency-name: (\S+)\n/g)].map((match) => match[1]);
  // Every ignore entry has a comment above it saying why.
  assert.equal(explained.length, [...config.matchAll(/- dependency-name: /g)].length);
  assert.deepEqual(explained.sort(), ["'@types/node'", 'node', 'typescript']);

  // The Node types stay on the Node line the site and services run on.
  const manifest = JSON.parse(read('package.json'));
  assert.equal(manifest.devDependencies['@types/node'].match(/\d+/)?.[0], read('.nvmrc').trim());

  // The TypeScript entry is only right while @astrojs/check refuses 7.
  const lock = JSON.parse(read('package-lock.json'));
  const peer = lock.packages['node_modules/@astrojs/check'].peerDependencies.typescript;
  assert.doesNotMatch(peer, /\^7|>=\s*7/, '@astrojs/check now allows TypeScript 7: drop the ignore entry in dependabot.yml');
});

test('should not carry an fflate override now that satori depends on the fixed version', () => {
  const manifest = JSON.parse(read('package.json'));
  assert.equal(manifest.overrides, undefined);
  const lock = JSON.parse(read('package-lock.json'));
  const fflate = Object.entries(lock.packages).filter(([key]) => key.endsWith('node_modules/fflate'));
  assert.ok(fflate.length > 0);
  for (const [key, entry] of fflate) {
    const [major, minor, patch] = entry.version.split('.').map(Number);
    assert.ok(major > 0 || minor > 7 || (minor === 7 && patch >= 5), `${key} is ${entry.version}, older than 0.7.5`);
  }
});

test('should pin the same lychee release in both workflows', () => {
  const pins = ['ci.yml', 'links.yml'].map((name) => {
    const workflow = read(`.github/workflows/${name}`);
    return {
      version: workflow.match(/^  LYCHEE_VERSION: (\S+)$/m)?.[1],
      sha256: workflow.match(/^  LYCHEE_SHA256: ([a-f0-9]{64})$/m)?.[1],
    };
  });
  assert.ok(pins[0].version && pins[0].sha256, 'ci.yml must pin lychee by version and checksum');
  assert.deepEqual(pins[1], pins[0], 'links.yml must pin the same lychee version and checksum as ci.yml');
});

test('should pin every action by commit hash with its version in a comment', () => {
  for (const name of fs.readdirSync(new URL('../../.github/workflows/', import.meta.url))) {
    for (const line of read(`.github/workflows/${name}`).split('\n').filter((l) => /^\s*(?:- )?uses:/.test(l))) {
      assert.match(line, /uses: [\w.-]+\/[\w./-]+@[a-f0-9]{40} # v\d+(\.\d+)*$/, `${name}: ${line.trim()}`);
    }
  }
});
