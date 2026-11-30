import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const composePath = path.resolve(__dirname, '../../docker-compose.server.yml');
const localComposePath = path.resolve(__dirname, '../../docker-compose.yml');
const komodoComposePath = path.resolve(__dirname, '../../docker-compose.komodo.yml');
const submissionsServerPath = path.resolve(__dirname, '../../services/submissions/server.mjs');
const statusServerPath = path.resolve(__dirname, '../../services/status/server.mjs');
const envExamplePath = path.resolve(__dirname, '../../.env.example');
const dockerfilePath = path.resolve(__dirname, '../../Dockerfile');
const submissionsDockerfilePath = path.resolve(__dirname, '../../services/submissions/Dockerfile');
const nginxConfigPath = path.resolve(__dirname, '../../nginx.conf');
const securityHeadersPath = path.resolve(__dirname, '../../security-headers.conf');
const serverUpdateScriptPath = path.resolve(__dirname, '../../scripts/server-update.sh');

function readFile(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

/** The text of one top-level service in a compose file, comments removed. */
function serviceBlock(compose, name) {
  const start = compose.indexOf(`\n  ${name}:\n`);
  assert.notEqual(start, -1, `compose file must define the ${name} service`);
  const rest = compose.slice(start + 1);
  const end = rest.slice(1).search(/\n(  \S|\S)/);
  return (end === -1 ? rest : rest.slice(0, end + 1)).replace(/^[ \t]*#.*\n/gm, '');
}

/** `NAME: value` pairs under a service's `environment:` mapping. */
function serviceEnvironment(service) {
  const block = service.match(/\n    environment:\n((?:      \S.*\n)+)/);
  assert.ok(block, 'service must declare an environment mapping');
  return Object.fromEntries(
    block[1]
      .trimEnd()
      .split('\n')
      .map((line) => line.trim().match(/^([A-Z0-9_]+): (.*)$/).slice(1))
  );
}

/**
 * Every variable a service reads through its `env()` / `envInt()` helpers,
 * with the string default where the call gives one.
 */
function variablesRead(serverPath) {
  const read = new Map();
  for (const match of readFile(serverPath).matchAll(/\benv(?:Int)?\('([A-Z0-9_]+)'(?:,\s*'([^']*)')?/g)) {
    read.set(match[1], match[2]);
  }
  return read;
}

test('should reject docker.sock exposure in server compose services', () => {
  const compose = readFile(composePath);

  // Regression guard against host socket mount reintroduction.
  assert.equal(
    /\/var\/run\/docker\.sock\s*:\s*\/var\/run\/docker\.sock/.test(compose),
    false,
    'docker.sock must never be mounted by application-side containers'
  );
});

test('should enforce non-root and hardened runtime controls in compose files', () => {
  for (const filePath of [composePath, localComposePath]) {
    const compose = readFile(filePath);

    assert.match(compose, /user:\s*"101:101"/, `${filePath} must run as non-root UID/GID`);
    assert.match(compose, /read_only:\s*true/, `${filePath} must use a read-only root filesystem`);
    assert.match(compose, /cap_drop:\s*[\s\S]*-\s*ALL/, `${filePath} must drop all Linux capabilities`);
    assert.match(
      compose,
      /security_opt:\s*[\s\S]*-\s*no-new-privileges:true/,
      `${filePath} must set no-new-privileges`
    );

    for (const writablePath of ['/var/cache/nginx', '/var/run', '/tmp']) {
      assert.match(compose, new RegExp(`-\\s*${writablePath.replaceAll('/', '\\/')}`), `${filePath} must include tmpfs ${writablePath}`);
    }
  }
});

test('should build production images from the checkout on digest-pinned bases', () => {
  const compose = readFile(composePath);

  // Images come from this repository, not a registry, so a fork can host the
  // site; reproducibility comes from pinning every FROM by digest instead.
  assert.doesNotMatch(compose, /^\s*image:/m, 'server compose must build its images, not pull them');
  assert.match(compose, /^  submissions:\n\s+build:\n\s+context: \.\/services\/submissions$/m, 'server compose must build the submissions service');
  assert.match(compose, /^  chsmesh:[\s\S]*?build:\n\s+context: \.$/m, 'server compose must build the site image');

  for (const filePath of [dockerfilePath, submissionsDockerfilePath]) {
    for (const line of readFile(filePath).split('\n').filter((l) => /^FROM\s/.test(l))) {
      assert.match(line, /@sha256:[a-f0-9]{64}/, `base image must be digest pinned: ${line}`);
    }
  }
});

test('should run the hardened submissions service in production', () => {
  const compose = readFile(composePath);
  const service = compose.slice(compose.indexOf('\n  submissions:'), compose.indexOf('\n  chsmesh:'));

  assert.match(service, /user:\s*"1000:1000"/);
  assert.match(service, /read_only:\s*true/);
  assert.match(service, /cap_drop:\s*\n\s*-\s*ALL/);
  assert.match(service, /no-new-privileges:true/);
  assert.doesNotMatch(service, /^\s*ports:/m, 'the service must only be reachable through nginx');
});

test('should configure a production healthcheck for the server compose service', () => {
  const compose = readFile(composePath);

  assert.match(
    compose,
    /healthcheck:\s*[\s\S]*test:\s*\["CMD-SHELL",\s*"wget -qO- http:\/\/127\.0\.0\.1:8080\/ \|\| exit 1"\]/,
    'server compose must define the production healthcheck command'
  );
  // nginx listens on IPv4 only; `localhost` resolves to ::1 first in the
  // container and busybox wget does not fall back, so the check never passes.
  assert.doesNotMatch(compose, /localhost:8080/, 'the healthcheck must target 127.0.0.1, not localhost');
  assert.match(compose, /start_period:\s*10s/, 'server compose must allow the healthcheck a startup period');
});

test('should reject root nginx runtime in Dockerfile', () => {
  const dockerfile = readFile(dockerfilePath);

  assert.match(dockerfile, /^USER\s+nginx$/m, 'Dockerfile runtime stage must drop to nginx user');
  assert.match(dockerfile, /^EXPOSE\s+8080$/m, 'Dockerfile runtime stage should expose unprivileged port 8080');
});

test('should rebuild from the checkout and stop on failure before restarting', () => {
  const serverUpdateScript = readFile(serverUpdateScriptPath);

  assert.match(serverUpdateScript, /\[\[ ! -f \.env \]\]/, 'server update script must refuse to run without .env');
  assert.match(serverUpdateScript, /git pull --ff-only/, 'server update script must only fast-forward the checkout');
  assert.match(
    serverUpdateScript,
    /if ! docker compose -f "\$COMPOSE_FILE" build; then/,
    'server update script must stop when the build fails'
  );
  assert.match(serverUpdateScript, /up -d --remove-orphans/);
});

test('should reject unsafe-inline scripts, allow current inline styles, and require HSTS preload policy in nginx', () => {
  // The security headers now live in the shared include that nginx.conf pulls
  // into the server block and every add_header location, so assert across both.
  const nginxConfig = `${readFile(nginxConfigPath)}\n${readFile(securityHeadersPath)}`;

  assert.equal(
    /script-src[^;]*'unsafe-inline'/.test(nginxConfig),
    false,
    'CSP must not allow unsafe-inline scripts'
  );
  assert.match(
    nginxConfig,
    /style-src[^;]*'unsafe-inline'/,
    'CSP must allow unsafe-inline styles while inline style attributes remain in the site'
  );

  assert.match(
    nginxConfig,
    /add_header\s+Strict-Transport-Security\s+\$hsts_header\s+always;/,
    'nginx must emit Strict-Transport-Security header'
  );
  assert.match(
    nginxConfig,
    /https\s+"max-age=63072000; includeSubDomains; preload";/,
    'HSTS policy must be at least 2 years with includeSubDomains and preload'
  );
});

test('should publish the site port on loopback unless SITE_BIND says otherwise', () => {
  // Docker publishes ports ahead of the host firewall, so a port bound to all
  // interfaces is reachable over plain HTTP around the TLS proxy.
  for (const filePath of [composePath, localComposePath]) {
    const ports = [...readFile(filePath).matchAll(/^\s+-\s*"?([^"\n]*:8080)"?\s*$/gm)].map((m) => m[1]);
    assert.deepEqual(ports, ['${SITE_BIND:-127.0.0.1}:8081:8080'], `${filePath} must default the published port to loopback`);
  }
  // Traefik reaches the Komodo stack over the proxy network; nothing is published.
  assert.doesNotMatch(readFile(komodoComposePath), /^\s*ports:/m, 'the Komodo stack must not publish a host port');
  assert.match(readFile(envExamplePath), /^# SITE_BIND=127\.0\.0\.1$/m, '.env.example must document SITE_BIND');
});

test('should pass each service only the variables it reads', () => {
  const submissionsReads = variablesRead(submissionsServerPath);
  const statusReads = variablesRead(statusServerPath);
  // PORT is fixed by nginx.conf and the healthchecks, and the data directory
  // by the volume mount, so neither is configurable through compose.
  submissionsReads.delete('PORT');
  statusReads.delete('PORT');
  statusReads.delete('STATUS_DATA_DIR');
  assert.ok(submissionsReads.size >= 9 && statusReads.size >= 5, 'the services must still read their settings through env()');

  for (const filePath of [composePath, localComposePath, komodoComposePath]) {
    const compose = readFile(filePath);
    // `env_file: .env` hands a container every secret in the file, including
    // the other service's.
    assert.doesNotMatch(compose.replace(/^\s*#.*$/gm, ''), /env_file/, `${filePath} must not pass the whole .env to a service`);
    assert.doesNotMatch(serviceBlock(compose, 'chsmesh'), /\n    environment:/, 'the nginx container needs no runtime variables');

    const submissions = serviceEnvironment(serviceBlock(compose, 'submissions'));
    assert.deepEqual(Object.keys(submissions).sort(), [...submissionsReads.keys()].sort(), `${filePath}: submissions variables`);

    const status = serviceEnvironment(serviceBlock(compose, 'status'));
    const expectedStatus = new Set(statusReads.keys());
    // Sends the MQTT password unencrypted: local test brokers only.
    if (filePath !== localComposePath) expectedStatus.delete('STATUS_MQTT_ALLOW_PLAINTEXT');
    assert.deepEqual(Object.keys(status).sort(), [...expectedStatus].sort(), `${filePath}: status variables`);

    // Each value is that variable interpolated, and nothing else. An empty
    // value does not fall back inside the service, so a default the service
    // has must be repeated here, unchanged.
    for (const [reads, environment] of [[submissionsReads, submissions], [statusReads, status]]) {
      for (const [name, value] of Object.entries(environment)) {
        const fallback = reads.get(name) ?? '';
        const expected = name === 'SITE_ORIGIN' && filePath === localComposePath ? 'http://localhost:8081' : fallback;
        assert.equal(value, `\${${name}:-${expected}}`, `${filePath}: ${name}`);
      }
    }
  }
});

test('should document every passed variable in .env.example', () => {
  const example = readFile(envExamplePath);
  for (const serverPath of [submissionsServerPath, statusServerPath]) {
    for (const name of variablesRead(serverPath).keys()) {
      if (name === 'PORT' || name === 'STATUS_DATA_DIR') continue;
      assert.match(example, new RegExp(`^(# )?${name}=`, 'm'), `.env.example must mention ${name}`);
    }
  }
});

test('should cap memory and processes for the Node services and the nginx /tmp tmpfs', () => {
  for (const filePath of [composePath, localComposePath, komodoComposePath]) {
    const compose = readFile(filePath);

    // 512m leaves room for the four concurrent 13 MB build uploads nginx
    // allows (limit_conn uploads_total), each held several times over.
    const submissions = serviceBlock(compose, 'submissions');
    assert.match(submissions, /^    mem_limit: 512m$/m, `${filePath}: submissions memory limit`);
    assert.match(submissions, /^    pids_limit: \d+$/m, `${filePath}: submissions pids limit`);

    const status = serviceBlock(compose, 'status');
    assert.match(status, /^    mem_limit: \d+m$/m, `${filePath}: status memory limit`);
    assert.match(status, /^    pids_limit: \d+$/m, `${filePath}: status pids limit`);

    // An unsized tmpfs may grow to half the host's memory.
    assert.match(serviceBlock(compose, 'chsmesh'), /^      - \/tmp:size=\d+m$/m, `${filePath}: nginx /tmp must be sized`);
  }

  // The tmpfs must hold every upload nginx can be spooling at once.
  const nginxConfig = readFile(nginxConfigPath);
  const total = Number(nginxConfig.match(/limit_conn\s+uploads_total\s+(\d+);/)[1]);
  const bodyMb = Number(nginxConfig.match(/client_max_body_size\s+(\d+)m;/)[1]);
  const tmpMb = Number(readFile(composePath).match(/- \/tmp:size=(\d+)m/)[1]);
  assert.ok(total * bodyMb < tmpMb, `${total} uploads of ${bodyMb} MB must fit the ${tmpMb} MB /tmp`);
});
