// Checks the <head> of the built pages in dist/: titles and descriptions come
// from content, and the schema.org blocks are there and parse. Run after
// `npm run build` (`npm run test:build`, as CI does).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = join(root, 'dist');
const skip = process.env.REQUIRE_DIST ? false : 'checks dist/ - run `npm run build && npm run test:build`';

const page = (path) => readFileSync(join(dist, path, 'index.html'), 'utf8');
/** A top-level frontmatter value of a file in src/content/global/. */
const globalField = (name, key) => {
  const line = new RegExp(`^${key}:[ \\t]+(.*)$`, 'm').exec(readFileSync(join(root, 'src/content/global', `${name}.md`), 'utf8'));
  assert.ok(line, `${name}.md has no ${key}`);
  return line[1].trim().replace(/^(["'])(.*)\1$/, '$2');
};
/** HTML attribute and text escaping, undone. */
const unescape = (text) => text.replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const meta = (html, name) => {
  const match = new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)"`).exec(html);
  assert.ok(match, `no ${name} meta tag`);
  return unescape(match[1]);
};
const title = (html) => unescape(/<title>([^<]*)<\/title>/.exec(html)[1]);
const structuredData = (html) =>
  [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].flatMap(([, text]) => JSON.parse(text));

test('should take the home page title from home.md, as written', { skip }, () => {
  const html = page('');
  const pageTitle = globalField('home', 'pageTitle');
  assert.equal(title(html), pageTitle);
  assert.equal(meta(html, 'og:title'), pageTitle);
  assert.ok(pageTitle.includes(globalField('site', 'title')), 'the home page title should name the site');
});

test('should add the site name to every other page title', { skip }, () => {
  const siteTitle = globalField('site', 'title');
  assert.equal(title(page('about')), `${globalField('about', 'pageTitle')} | ${siteTitle}`);
  assert.equal(meta(page('about'), 'og:site_name'), siteTitle);
});

test('should give every page a description', { skip }, () => {
  // Layout requires a description, so there is no site-wide fallback: every
  // built page must carry its own, and the social cards must repeat it. The
  // CMS admin page is Sveltia's own shell, not a Layout page.
  const pages = readdirSync(dist, { recursive: true }).filter((path) => path.endsWith('index.html') && !path.startsWith('admin'));
  assert.ok(pages.length > 10, 'expected the built site in dist/');
  for (const path of pages) {
    const html = readFileSync(join(dist, path), 'utf8');
    assert.ok(meta(html, 'description').length > 20, `/${path}`);
    assert.equal(meta(html, 'og:description'), meta(html, 'description'), `/${path}`);
  }
});

test('should describe the organization on the home page', { skip }, () => {
  const data = structuredData(page(''));
  const organization = data.find((item) => item['@type'] === 'Organization');
  assert.ok(organization, 'no Organization block on the home page');
  assert.equal(organization.name, globalField('site', 'title'));
  assert.equal(organization.url, 'https://chsmesh.org/');
  assert.ok(existsSync(join(dist, new URL(organization.logo).pathname)), 'the logo is not in the build');
  assert.ok(data.some((item) => item['@type'] === 'WebSite'));
});

test('should describe every guide as an Article', { skip }, () => {
  const guides = readdirSync(join(root, 'src/content/guides')).filter((name) => /^[^_].*\.md$/.test(name));
  assert.ok(guides.length > 0);
  for (const name of guides) {
    const slug = name.replace(/\.md$/, '');
    const [article] = structuredData(page(`guides/${slug}`));
    assert.equal(article?.['@type'], 'Article', `${slug} has no Article block`);
    assert.equal(article.mainEntityOfPage, `https://chsmesh.org/guides/${slug}/`);
    assert.ok(title(page(`guides/${slug}`)).startsWith(article.headline), slug);
    assert.ok(existsSync(join(dist, new URL(article.image).pathname)), `${slug}: the image is not in the build`);
  }
});

test('should describe every meetup as an Event', { skip }, () => {
  const meetups = readdirSync(join(root, 'src/content/meetups')).filter((name) => /^[^_].*\.md$/.test(name));
  // There may be none between events; the shape is covered in test/site/structured-data.test.mjs.
  for (const name of meetups) {
    const html = readFileSync(join(dist, 'meetups', name.replace(/\.md$/, ''), 'index.html'), 'utf8');
    const [event] = structuredData(html);
    assert.equal(event?.['@type'], 'Event', `${name} has no Event block`);
    assert.match(event.startDate, /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2})?$/);
    assert.ok(event.location?.name);
  }
});

test('should not put structured data on pages that have none to give', { skip }, () => {
  assert.deepEqual(structuredData(page('about')), []);
});
