// nginx is not installed in this environment, so these are config-text checks
// rather than live request assertions. They guard the header-inheritance trap
// that silently stripped every security header from HTML responses: nginx drops
// all inherited add_header directives inside any location that declares one of
// its own, so every such location must re-include security-headers.conf.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../..');

const nginxConfigPath = path.join(repoRoot, 'nginx.conf');
const securityHeadersPath = path.join(repoRoot, 'security-headers.conf');
const dockerfilePath = path.join(repoRoot, 'Dockerfile');
const composePath = path.join(repoRoot, 'docker-compose.yml');

const INCLUDE_DIRECTIVE = 'include /etc/nginx/security-headers.conf;';

function readFile(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

/**
 * Split an nginx config into its top-level `server { ... }` bodies and, within
 * each, the body of every `location ... { ... }` block. Brace counting is
 * sufficient here: the config has no braces inside quoted strings.
 */
function parseBlocks(config) {
  const servers = [];

  const blockAt = (openIndex) => {
    let depth = 0;
    for (let i = openIndex; i < config.length; i += 1) {
      if (config[i] === '{') depth += 1;
      else if (config[i] === '}') {
        depth -= 1;
        if (depth === 0) return { body: config.slice(openIndex + 1, i), end: i };
      }
    }
    throw new Error('unbalanced braces in nginx config');
  };

  const serverRe = /\bserver\s*\{/g;
  let match;
  while ((match = serverRe.exec(config)) !== null) {
    const openIndex = config.indexOf('{', match.index);
    const { body, end } = blockAt(openIndex);
    servers.push(body);
    serverRe.lastIndex = end;
  }

  return servers;
}

function parseLocations(serverBody) {
  const locations = [];
  const locationRe = /\blocation\s+([^\n{]*?)\s*\{/g;
  let match;
  while ((match = locationRe.exec(serverBody)) !== null) {
    const openIndex = serverBody.indexOf('{', match.index);
    let depth = 0;
    for (let i = openIndex; i < serverBody.length; i += 1) {
      if (serverBody[i] === '{') depth += 1;
      else if (serverBody[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          locations.push({ matcher: match[1].trim(), body: serverBody.slice(openIndex + 1, i) });
          locationRe.lastIndex = i;
          break;
        }
      }
    }
  }
  return locations;
}

/**
 * Evaluate an nginx `map` block the way nginx does for the forms this config
 * uses: regex entries (`~pattern`, optionally quoted) are tried in file order
 * and the first match wins, otherwise `default` applies. The patterns are
 * plain PCRE that JavaScript's RegExp reads the same way.
 */
function parseMap(config, source, variable) {
  const header = `map ${source} ${variable} {`;
  const start = config.indexOf(header);
  assert.notEqual(start, -1, `nginx.conf must define \`${header.slice(0, -2)}\``);
  const body = config.slice(start + header.length, config.indexOf('}', start));

  const entries = [];
  let fallback = '';
  for (const line of body.split('\n')) {
    const match = line.trim().match(/^("[^"]*"|\S+)\s+("[^"]*"|[^\s;]+);$/);
    if (!match) continue;
    const unquote = (text) => text.replace(/^"|"$/g, '');
    const [key, value] = [unquote(match[1]), unquote(match[2])];
    if (key === 'default') fallback = value;
    else if (key.startsWith('~')) entries.push({ regex: new RegExp(key.slice(1)), value });
    else throw new Error(`unsupported map key ${key}`);
  }
  return (input) => entries.find((entry) => entry.regex.test(input))?.value ?? fallback;
}

function serverLocations() {
  const [serverBody] = parseBlocks(readFile(nginxConfigPath));
  return parseLocations(serverBody);
}

const isApiLocation = (loc) => /\/api\//.test(loc.matcher);

test('should keep every security header in the shared include file', () => {
  const headers = readFile(securityHeadersPath);

  for (const header of [
    'X-Frame-Options',
    'X-Content-Type-Options',
    'X-XSS-Protection',
    'Referrer-Policy',
    'Permissions-Policy',
    'Cross-Origin-Opener-Policy',
    'Strict-Transport-Security',
    'Content-Security-Policy',
  ]) {
    assert.match(
      headers,
      new RegExp(`add_header\\s+${header}\\b[^\n]*always;`),
      `security-headers.conf must set ${header} with the always flag`
    );
  }

  const nginxConfig = readFile(nginxConfigPath);
  for (const header of ['Content-Security-Policy', 'Strict-Transport-Security', 'X-Frame-Options']) {
    assert.equal(
      new RegExp(`add_header\\s+${header}\\b`).test(nginxConfig),
      false,
      `${header} must be declared only in security-headers.conf, not duplicated in nginx.conf`
    );
  }
});

test('should include security headers in the server block and in every add_header location', () => {
  const nginxConfig = readFile(nginxConfigPath);
  const servers = parseBlocks(nginxConfig);

  assert.ok(servers.length > 0, 'nginx.conf must define at least one server block');

  for (const serverBody of servers) {
    const locations = parseLocations(serverBody);
    const serverLevel = locations.reduce((body, loc) => body.replace(loc.body, ''), serverBody);

    assert.ok(
      serverLevel.includes(INCLUDE_DIRECTIVE),
      'server block must include security-headers.conf'
    );

    for (const location of locations) {
      if (!/\badd_header\b/.test(location.body)) continue;
      assert.ok(
        location.body.includes(INCLUDE_DIRECTIVE),
        `location ${location.matcher} declares add_header, so it must re-include security-headers.conf ` +
          '(nginx does not inherit add_header into such a location)'
      );
    }
  }
});

test('should serve a real 404 instead of an SPA index.html fallback', () => {
  const nginxConfig = readFile(nginxConfigPath);

  assert.equal(
    /try_files[^;]*\/index\.html\s*;/.test(nginxConfig),
    false,
    'try_files must not fall back to /index.html on a static site'
  );
  assert.match(
    nginxConfig,
    /try_files\s+\$uri\s+\$uri\/\s+=404\s*;/,
    'try_files must end with =404'
  );
  assert.match(nginxConfig, /error_page\s+404\s+\/404\.html\s*;/, 'nginx must map 404 to /404.html');
});

test('should hide the nginx version banner', () => {
  assert.match(readFile(nginxConfigPath), /^\s*server_tokens\s+off\s*;/m, 'server_tokens must be off');
});

test('should redirect the legacy .md content URLs permanently', () => {
  const nginxConfig = readFile(nginxConfigPath);

  for (const section of ['guides', 'meetups']) {
    assert.match(
      nginxConfig,
      new RegExp(`rewrite\\s+"?\\^/${section}/\\(\\.\\+\\)\\\\\\.md/\\?\\$"?\\s+/${section}/\\$1/\\s+permanent\\s*;`),
      `nginx must permanently redirect legacy /${section}/<name>.md/ URLs to the clean URL`
    );
  }
});

test('should redirect the retired /map page to /status permanently', () => {
  assert.match(
    readFile(nginxConfigPath),
    /rewrite\s+\^\/map\/\?\$\s+\/status\/\s+permanent\s*;/,
    'nginx must permanently redirect /map and /map/ to /status/'
  );
});

test('should emit relative redirects so the container port never leaks', () => {
  const nginxConfig = readFile(nginxConfigPath);
  const servers = parseBlocks(nginxConfig);

  assert.equal(servers.length, 1, 'this assertion assumes the single server block');

  // nginx builds absolute redirects from its own scheme and `listen` port, so
  // behind Traefik every directory redirect ("/about" -> "/about/") and every
  // `permanent` rewrite above pointed at http://<host>:8080/, an unreachable
  // URL. The nav links are slashless, so that broke every page but the home
  // page. A relative Location keeps the edge's scheme, host and port.
  assert.match(
    servers[0],
    /^\s*absolute_redirect\s+off\s*;/m,
    'the server block must set `absolute_redirect off` so Location headers stay relative'
  );
});

test('should scope the immutable one-year cache to hashed /_astro/ output', () => {
  const nginxConfig = readFile(nginxConfigPath);
  const locations = parseBlocks(nginxConfig).flatMap(parseLocations);

  const immutable = locations.filter((loc) => /immutable/.test(loc.body));
  assert.equal(immutable.length, 1, 'exactly one location may serve immutable cache headers');
  assert.equal(
    immutable[0].matcher,
    '^~ /_astro/',
    'the immutable one-year cache must be scoped to /_astro/ so unhashed files like favicon.svg are not pinned'
  );
  assert.match(immutable[0].body, /expires\s+1y\s*;/, '/_astro/ must use a one-year expiry');
});

test('should deny hidden files in every location, except /.well-known/', () => {
  const nginxConfig = readFile(nginxConfigPath);
  const [serverBody] = parseBlocks(nginxConfig);
  const locations = parseLocations(serverBody);

  // A regex location is skipped under the `^~` prefix locations (/admin/,
  // /_astro/, /downloads/, /api/), so the deny must not be one.
  assert.equal(
    locations.some((loc) => /^~\*?\s+\S*\\\.(\s|$)/.test(loc.matcher)),
    false,
    'the hidden-file deny must not be a regex location, which `^~` locations suppress'
  );
  const serverLevel = locations.reduce((body, loc) => body.replace(loc.body, ''), serverBody);
  assert.match(
    serverLevel,
    /if\s+\(\$hidden_path\)\s*\{\s*return\s+403;\s*\}/,
    'the server block must refuse hidden paths before any location is chosen'
  );

  const hidden = parseMap(nginxConfig, '$uri', '$hidden_path');
  for (const uri of [
    '/.env',
    '/.git/config',
    '/admin/.secret',
    '/_astro/.hidden',
    '/downloads/.htpasswd',
    '/api/.env',
    '/guides/.DS_Store',
    '/.well-known',
    '/.well-knownx/a',
    '/.well-known/.hidden',
    '/.well-known/acme/.hidden',
  ]) {
    assert.equal(hidden(uri), '1', `${uri} must be refused`);
  }
  for (const uri of [
    '/',
    '/about/',
    '/favicon.svg',
    '/_astro/index.abc123.js',
    '/api/auth/callback.js',
    '/guides/what-is-meshtastic/',
    '/.well-known/security.txt',
    '/.well-known/acme-challenge/token',
  ]) {
    assert.equal(hidden(uri), '0', `${uri} must be served`);
  }
});

test('should rate limit every submit location on the client address', () => {
  const nginxConfig = readFile(nginxConfigPath);
  const locations = serverLocations();

  // The key is the address itself. A key derived from the request path
  // (a map on $request_uri) let /api/./submit/guide through uncounted: the
  // location, and the service, resolve the dot segment, the map did not.
  assert.match(
    nginxConfig,
    /^\s*limit_req_zone\s+\$client_limit_key\s+zone=submissions:\S+\s+rate=10r\/m;/m,
    'the submissions zone must be keyed on the client address (a /64 for IPv6)'
  );
  assert.doesNotMatch(nginxConfig, /\$submissions_limit_key/, 'no path-derived rate-limit key');

  const submit = locations.filter((loc) => /\/api\/submit\//.test(loc.matcher));
  assert.deepEqual(
    submit.map((loc) => loc.matcher).sort(),
    ['= /api/submit/build', '^~ /api/submit/'],
    'the submit endpoints must be the exact build location and the /api/submit/ prefix'
  );
  for (const loc of submit) {
    assert.match(
      loc.body,
      /^\s*limit_req\s+zone=submissions\s+burst=5\s+nodelay;/m,
      `location ${loc.matcher} must apply the submissions rate limit itself`
    );
  }

});

test('should proxy only the CMS sign-in handshake besides submit and status, under a limit of its own', () => {
  const nginxConfig = readFile(nginxConfigPath);
  const api = serverLocations().filter(isApiLocation);

  // The service answers /api/auth, /api/auth/callback(.js) and /api/submit/*
  // only. A catch-all /api/ proxy sent every other path to it unthrottled.
  assert.deepEqual(
    api.map((loc) => loc.matcher).sort(),
    ['= /api/submit/build', '^~ /api/auth', '^~ /api/status/', '^~ /api/submit/'],
    'no catch-all /api/ location'
  );

  // Its own zone, keyed like the submissions one: form spam must not lock
  // editors out, and the handshake must not be open to hammering either.
  assert.match(nginxConfig, /^\s*limit_req_zone\s+\$client_limit_key\s+zone=auth:\S+\s+rate=\d+r\/m;/m);
  const auth = api.find((loc) => loc.matcher === '^~ /api/auth');
  assert.match(auth.body, /^\s*limit_req\s+zone=auth\s+burst=\d+\s+nodelay;/m, 'the sign-in handshake must be rate limited');
  assert.doesNotMatch(auth.body, /zone=submissions/, 'the sign-in handshake must stay outside the submissions rate limit');
});

test('should answer 400 to any /api/ request whose raw path is not already normalised', () => {
  const nginxConfig = readFile(nginxConfigPath);
  const api = serverLocations().filter(isApiLocation);

  // proxy_pass through a variable forwards the raw request path, so each
  // proxying location must refuse a path that differs from the normalised
  // one it was matched on.
  assert.equal(api.length, 4, 'expected the status, build, submit and sign-in /api/ locations');
  for (const loc of api) {
    assert.match(loc.body, /proxy_pass\s+\$\w+_upstream;/, `location ${loc.matcher} proxies through a variable`);
    assert.match(
      loc.body,
      /if\s+\(\$api_path_not_normal\)\s*\{\s*return\s+400;\s*\}/,
      `location ${loc.matcher} must reject a raw path that is not in normal form`
    );
  }
  const proxying = serverLocations().filter((loc) => /\bproxy_pass\b/.test(loc.body));
  assert.equal(proxying.every(isApiLocation), true, 'only the /api/ locations may proxy');

  const notNormal = parseMap(nginxConfig, '$request_uri', '$api_path_not_normal');
  for (const requestUri of [
    '/api/./submit/guide',
    '/api/../api/submit/guide',
    '/api//submit/guide',
    '//api/submit/guide',
    '//[/../api/submit/guide',
    '/api/submit/guide/..',
    '/api/submit/guide/.',
    '/api/submit/.guide',
    '/api/%2e/submit/guide',
    '/api/%2E%2E/api/submit/guide',
    '/api/submit%2fguide',
    '/api/submit/guide%3Fx',
    '/api\\submit/guide',
    '/api/submit/guide;x',
    '/api/submit/guide#x',
    '/api/submit/gu ide',
    '/api/auth/../submit/guide?x=1',
    '/api/status/./summary',
    '',
  ]) {
    assert.equal(notNormal(requestUri), '1', `${JSON.stringify(requestUri)} must get a 400`);
  }
  // Only the path is judged: OAuth query strings carry encoded and
  // slash-laden values and must pass untouched.
  for (const requestUri of [
    '/api/submit/guide',
    '/api/submit/build',
    '/api/submit/guide/',
    '/api/auth',
    '/api/auth?provider=github&site_id=chsmesh.org&scope=public_repo',
    '/api/auth?provider=github&site_id=cms.netlify.com&scope=repo%2Cuser',
    '/api/auth/callback?code=0a1b2c3d4e5f&state=00112233445566778899aabbccddeeff',
    '/api/auth/callback?code=a%2Fb//c/../d/./e&state=%2e%2e',
    '/api/auth/callback?error=access_denied&error_description=The+user+denied%20access&error_uri=https://docs.github.com/a//b',
    '/api/auth/callback.js',
    '/api/status/summary',
    '/api/status/summary?',
  ]) {
    assert.equal(notNormal(requestUri), '0', `${requestUri} must be proxied`);
  }
});

test('should give the 13 MB body allowance to the exact build endpoint only', () => {
  const locations = serverLocations();

  const large = locations.filter((loc) => /client_max_body_size\s+13m;/.test(loc.body));
  assert.deepEqual(
    large.map((loc) => loc.matcher),
    ['= /api/submit/build'],
    'only an exact-match location may take the large body, or /api/submit/buildX would too'
  );
  for (const loc of locations.filter(isApiLocation)) {
    if (loc === large[0] || loc.matcher === '^~ /api/status/') continue;
    assert.match(loc.body, /client_max_body_size\s+64k;/, `location ${loc.matcher} must keep the small body cap`);
  }

  // Large uploads are also bounded in number: nginx spools each to /tmp and
  // the service holds it in memory.
  const nginxConfig = readFile(nginxConfigPath);
  assert.match(nginxConfig, /^\s*limit_conn_zone\s+\$client_limit_key\s+zone=uploads_per_ip:\S+;/m);
  assert.match(large[0].body, /^\s*client_body_timeout\s+\d+s;/m, 'a stalled upload must give its slot back');
  assert.match(nginxConfig, /^\s*limit_conn_zone\s+\$server_name\s+zone=uploads_total:\S+;/m);
  assert.match(large[0].body, /^\s*limit_conn\s+uploads_per_ip\s+\d+;/m, 'build uploads must be limited per client');
  assert.match(large[0].body, /^\s*limit_conn\s+uploads_total\s+\d+;/m, 'build uploads must be limited in total');
});

test('should rate limit the status endpoint per client, generously', () => {
  const nginxConfig = readFile(nginxConfigPath);
  const status = serverLocations().find((loc) => loc.matcher === '^~ /api/status/');
  assert.ok(status, 'nginx must proxy /api/status/');

  const zone = nginxConfig.match(/^\s*limit_req_zone\s+\$binary_remote_addr\s+zone=status:\S+\s+rate=(\d+)r\/s;/m);
  assert.ok(zone, 'nginx must define a per-address status zone');
  // The page polls once a minute; many visitors can share one NAT address.
  assert.ok(Number(zone[1]) >= 1, 'the status limit must leave room for many polling visitors behind one address');
  assert.match(status.body, /^\s*limit_req\s+zone=status\s+burst=\d+\s+nodelay;/m);
  assert.doesNotMatch(status.body, /zone=submissions/, 'status polling must not draw on the submissions limit');
  assert.match(nginxConfig, /^\s*limit_req_status\s+429;/m);
  assert.match(nginxConfig, /^\s*limit_conn_status\s+429;/m);
});

test('should set a Cross-Origin-Opener-Policy that keeps the CMS sign-in popup working', () => {
  const nginxConfig = readFile(nginxConfigPath);
  const headers = readFile(securityHeadersPath);

  assert.match(headers, /^add_header Cross-Origin-Opener-Policy \$coop_policy always;$/m);
  const coop = parseMap(nginxConfig, '$uri', '$coop_policy');
  assert.equal(coop('/'), 'same-origin');
  assert.equal(coop('/guides/what-is-meshtastic/'), 'same-origin');
  // /admin/ opens the GitHub sign-in popup and needs its window.opener link.
  assert.equal(coop('/admin/'), 'same-origin-allow-popups');
  assert.equal(coop('/admin/index.html'), 'same-origin-allow-popups');
  // The popup comes back from github.com to /api/auth/callback; any policy
  // there would detach it from the opener. Empty means no header.
  assert.equal(coop('/api/auth'), '');
  assert.equal(coop('/api/auth/callback'), '');
});

test('should switch the legacy XSS auditor off rather than on', () => {
  const headers = readFile(securityHeadersPath);

  assert.match(headers, /^add_header X-XSS-Protection "0" always;$/m);
  assert.doesNotMatch(headers.replace(/^\s*#.*$/gm, ''), /mode=block/);
});

test('should keep the CSP connect-src to self, the analytics origin and the admin map', () => {
  const headers = readFile(securityHeadersPath);
  const dockerfile = readFile(dockerfilePath);

  assert.match(
    headers,
    /connect-src\s+'self'\s+https:\/\/stats\.sendtrl\.com\s+\$csp_admin_connect;/,
    "connect-src must be 'self', the Umami analytics origin and the /admin/-only map variable"
  );
  assert.doesNotMatch(headers, /__[A-Z0-9_]+__/, 'security-headers.conf must not contain build-time placeholders');
  assert.doesNotMatch(dockerfile, /sed\s+-i[^\n]*security-headers\.conf/, 'the build must not rewrite security-headers.conf');
  assert.match(dockerfile, /^RUN nginx -t\b/m, 'the runtime stage must validate the nginx config at build time');
  // `nginx -t` runs as root and creates the pid file and temp dirs named in
  // nginx.conf; left behind, the unprivileged runtime user cannot open the
  // pid file and nginx exits at startup (only visible without a tmpfs on
  // /tmp, i.e. in a plain `docker run`).
  assert.match(
    dockerfile,
    /^RUN nginx -t && rm -rf \/tmp\/nginx\.pid \/tmp\/nginx-\*$/m,
    'the config test must remove the root-owned pid file and temp dirs it creates'
  );
});

test('should ship the security header include into the runtime image', () => {
  const dockerfile = readFile(dockerfilePath);

  assert.match(
    dockerfile,
    /^COPY\s+security-headers\.conf\s+\/etc\/nginx\/security-headers\.conf$/m,
    'the runtime stage must COPY security-headers.conf to /etc/nginx/'
  );
  assert.match(
    dockerfile,
    /^COPY\s+nginx\.conf\s+\/etc\/nginx\/nginx\.conf$/m,
    'the runtime stage must COPY nginx.conf'
  );
});

test('should pin both Dockerfile base images by digest', () => {
  const dockerfile = readFile(dockerfilePath);
  const fromLines = dockerfile.split('\n').filter((line) => /^FROM\s/.test(line));

  assert.equal(fromLines.length, 2, 'Dockerfile should have exactly two build stages');
  for (const line of fromLines) {
    assert.match(line, /@sha256:[a-f0-9]{64}/, `base image must be digest pinned: ${line}`);
  }
});

test('should forward every PUBLIC_ build arg from the local compose build', () => {
  const compose = readFile(composePath);

  assert.match(compose, /build:\s*[\s\S]*?\bargs:/, 'docker-compose.yml build must declare args');

  for (const key of ['PUBLIC_SUBMIT_BASE', 'PUBLIC_TURNSTILE_SITE_KEY']) {
    assert.match(
      compose,
      new RegExp(`^\\s*${key}:\\s*\\$\\{${key}(:-)?[^}]*\\}`, 'm'),
      `docker-compose.yml must forward ${key} as a build arg`
    );
  }
});

test('should not ship an inline define:vars script in the submission form', () => {
  const form = readFile(path.join(repoRoot, 'src/components/SubmissionForm.astro'));

  assert.equal(
    /<script[^>]*\bdefine:vars\b/.test(form),
    false,
    "a define:vars script is forced inline, which script-src 'self' blocks"
  );
  assert.match(
    form,
    /<script\s+type="application\/json"[\s\S]*?data-form-config/,
    'the form config must reach the client through an inert JSON data block'
  );
  assert.match(
    form,
    /\.replace\(\/<\/g, '\\\\u003c'\)/,
    'the JSON data block must escape "<" so no value can close the tag early'
  );
});

test('should allow workers from the site itself only, plus blob: for the CMS', () => {
  const headers = readFile(securityHeadersPath);
  const nginxConfig = readFile(nginxConfigPath);

  assert.match(
    headers,
    /worker-src\s+'self'\s+\$csp_admin_worker;/,
    "worker-src must be 'self' (the offline service worker) and the /admin/-only map variable"
  );
  // A browser uses the first copy of a repeated directive and ignores the
  // rest, so a second worker-src anywhere would silently do nothing.
  const directives = (headers + nginxConfig).replace(/^\s*#.*$/gm, '');
  assert.equal(directives.match(/worker-src/g)?.length, 1, 'worker-src must be declared exactly once');
  assert.match(
    nginxConfig,
    /map\s+\$uri\s+\$csp_admin_worker\s*\{[^}]*~\^\/admin\/\s+"blob:";/,
    'the CMS needs blob: workers on /admin/'
  );
});

test('should make browsers revalidate the service worker on every check', () => {
  const [serverBody] = parseBlocks(readFile(nginxConfigPath));
  const locations = parseLocations(serverBody);

  const worker = locations.find((loc) => loc.matcher === '= /sw.js');
  assert.ok(worker, 'nginx must declare an exact-match location for /sw.js, ahead of the one-day asset cache');
  assert.match(worker.body, /add_header\s+Cache-Control\s+"no-cache"\s+always;/);

  const manifest = locations.find((loc) => loc.matcher === '= /manifest.webmanifest');
  assert.ok(manifest, 'nginx must declare a location for the web app manifest');
  assert.match(manifest.body, /default_type\s+application\/manifest\+json;/);
});

test('should limit an IPv6 client by its /64 and every other client by its address', () => {
  const nginxConfig = readFile(nginxConfigPath);
  const block = nginxConfig.match(/map \$remote_addr \$client_limit_key \{([\s\S]*?)\n    \}/);
  assert.ok(block, 'nginx.conf must define $client_limit_key from $remote_addr');
  assert.match(block[1], /default\s+\$binary_remote_addr;/);
  const pattern = block[1].match(/"~\*(\^[^"]+)"\s+\$v6_prefix;/);
  assert.ok(pattern, 'the IPv6 entry must capture the prefix as $v6_prefix');
  // nginx named groups are (?<name>…), which JavaScript shares.
  const prefix = (address) => address.match(new RegExp(pattern[1], 'i'))?.groups.v6_prefix;
  assert.equal(prefix('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2:');
  assert.equal(prefix('2001:db8:1:2::1'), prefix('2001:db8:1:2:ffff:ffff:ffff:ffff'));
  assert.notEqual(prefix('2001:db8:1:2::1'), prefix('2001:db8:1:3::1'));
  // Falls back to the whole address: IPv4, and IPv6 with a compressed prefix.
  for (const address of ['203.0.113.7', '2001:db8::1', '::1']) assert.equal(prefix(address), undefined, address);
});
