// Checks a build made with the fixture entries in test/fixtures/content/.
// src/content/meetups/ and src/content/builds/ can be empty, and then nothing
// renders their detail pages, cards or share images: the first real entry
// would be the first render, on the live site. `npm run test:fixtures` builds
// with CONTENT_FIXTURES=1 into dist-fixtures/ (never dist/) and runs these.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { pngSize } from '../png.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = join(root, 'dist-fixtures');
const skip = process.env.REQUIRE_FIXTURES_DIST ? false : 'checks dist-fixtures/ - run `npm run test:fixtures`';

const read = (path) => readFileSync(join(dist, path), 'utf8');
const meta = (html, attribute, name) =>
  new RegExp(`<meta ${attribute}="${name}" content="([^"]*)"`).exec(html)?.[1];
/** The page's <main>, without the template's comments, so only what a visitor gets is matched. */
const main = (html) => html.slice(html.indexOf('<main'), html.indexOf('</main>')).replace(/<!--[\s\S]*?-->/g, '');
/** The first element with `marker` in its opening tag, up to its closing tag. */
const element = (html, tag, marker) => {
  const at = html.indexOf(marker);
  assert.notEqual(at, -1, `nothing matches ${marker}`);
  const start = html.lastIndexOf(`<${tag}`, at);
  return html.slice(start, html.indexOf(`</${tag}>`, start));
};
const headingLevels = (html) => [...html.matchAll(/<h([1-6])[\s>]/g)].map((match) => Number(match[1]));
/** The hashed file an image went out as, e.g. /_astro/name.AbC123.jpg. */
const hashed = (name, extension) => new RegExp(`/_astro/${name}\\.[\\w-]+\\.${extension}`);

const fixtureSlugs = (collection) =>
  readdirSync(join(root, 'test/fixtures/content', collection))
    .filter((name) => name.endsWith('.md'))
    .map((name) => name.slice(0, -'.md'.length))
    .sort();
const builtSlugs = (section) =>
  readdirSync(join(dist, section), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

test('should build a page for every fixture entry', { skip }, () => {
  assert.ok(existsSync(dist), 'no dist-fixtures/ - run `npm run test:fixtures`');
  for (const collection of ['meetups', 'builds']) {
    const slugs = fixtureSlugs(collection);
    assert.ok(slugs.length >= 2, `expected at least two ${collection} fixtures`);
    // test/build/no-fixtures.test.mjs looks for this prefix in dist/.
    for (const slug of slugs) assert.match(slug, /^fixture-/, `${collection} fixture ${slug} must be named fixture-*`);
    assert.deepEqual(builtSlugs(collection), slugs, `/${collection}/ pages`);
  }
});

test('should render an upcoming meetup with every optional field', { skip }, () => {
  const html = read('meetups/fixture-upcoming-meetup/index.html');
  const body = main(html);

  assert.match(html, /<title>Fixture: Antennas &amp; &quot;Coffee&quot; Night \| CHS Mesh<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/chsmesh\.org\/meetups\/fixture-upcoming-meetup\/"/);
  assert.match(body, /<h1[^>]*>Fixture: Antennas &amp; &quot;Coffee&quot; Night<\/h1>/);
  // Text from the frontmatter is escaped, never markup.
  assert.match(body, /filled in &lt;not markup&gt;\./);
  assert.doesNotMatch(body, /<not markup>/);

  // 18:00 with no offset is Charleston time: 22:00 UTC in May.
  assert.match(body, /data-meetup-state="upcoming"/);
  assert.match(body, /data-starts-at="2099-05-15T22:00:00\.000Z"/);
  assert.match(body, /data-ends-at="2099-05-16T00:30:00\.000Z"/);
  assert.match(body, />Friday, May 15, 2099</);
  assert.match(body, />6:00 PM</);
  assert.match(body, /Until 8:30 PM/);
  assert.match(body, /Recurring: monthly \(Third Friday\)/);

  assert.match(body, /<span[^>]*data-meetup-when="upcoming">Upcoming<\/span>/);
  assert.match(body, /<span[^>]*data-meetup-when="past" hidden>/);

  assert.match(body, />Fixture Coffee House</);
  assert.match(body, />123 Fixture St, Charleston, SC 29401</);
  assert.match(body, /href="https:\/\/www\.google\.com\/maps\/search\/\?api=1&amp;query=32\.7765,-79\.9311"/);
  assert.match(body, /href="https:\/\/example\.com\/rsvp\?event=fixture&amp;seats=12" target="_blank" rel="noopener noreferrer"/);
  assert.match(body, />Limited to 12 attendees</);

  // The markdown under the frontmatter.
  assert.match(body, /<h2 id="what-to-bring">What to bring<\/h2>/);
  assert.match(body, /<li>A charged node<\/li>/);
  assert.match(body, /<code>npm run test:fixtures<\/code>/);
});

test('should render a past, all-day meetup with only the required fields', { skip }, () => {
  const body = main(read('meetups/fixture-past-meetup/index.html'));

  assert.match(body, /data-meetup-state="past"/);
  // A date on its own is the whole Charleston day: midnight to midnight EST.
  assert.match(body, /data-starts-at="2020-03-07T05:00:00\.000Z"/);
  assert.match(body, /data-ends-at="2020-03-08T05:00:00\.000Z"/);
  assert.match(body, />Saturday, March 7, 2020</);
  assert.doesNotMatch(body, /\d{1,2}:\d{2} [AP]M/, 'an all-day meetup has no time to show');
  assert.match(body, /<span[^>]*data-meetup-when="past">Past Event<\/span>/);
  assert.match(body, /<span[^>]*data-meetup-when="upcoming" hidden>/);

  assert.doesNotMatch(body, /google\.com\/maps/, 'no address or coordinates, so no map link');
  assert.doesNotMatch(body, /RSVP|Recurring|Until|attendees/);
  assert.doesNotMatch(body, /class="[^"]*\bprose\b/, 'no notes section for an entry with no body');
});

test('should keep meetup page headings in order', { skip }, () => {
  for (const slug of fixtureSlugs('meetups')) {
    const levels = headingLevels(main(read(`meetups/${slug}/index.html`)));
    assert.equal(levels[0], 1, `${slug} starts with its h1`);
    levels.slice(1).forEach((level, index) => {
      assert.ok(level - levels[index] <= 1, `${slug}: h${levels[index]} is followed by h${level}`);
    });
  }
});

test('should give every meetup its own share image', { skip }, () => {
  for (const slug of fixtureSlugs('meetups')) {
    const html = read(`meetups/${slug}/index.html`);
    const image = meta(html, 'property', 'og:image');
    assert.ok(image, `${slug} has no og:image`);
    const { pathname, searchParams } = new URL(image);
    assert.equal(pathname, `/og/meetups/${slug}.png`);
    assert.match(searchParams.get('v') ?? '', /^[0-9a-f]{8}$/);

    const file = join(dist, pathname);
    assert.ok(existsSync(file), `${pathname} is not in dist-fixtures/`);
    const bytes = readFileSync(file);
    assert.deepEqual(pngSize(bytes), { width: 1200, height: 630 });
    assert.ok(bytes.length > 10_000, `${pathname} is only ${bytes.length} bytes`);
    assert.equal(meta(html, 'property', 'og:image:type'), 'image/png');
    assert.equal(meta(html, 'property', 'og:image:width'), '1200');
    assert.equal(meta(html, 'property', 'og:image:height'), '630');
    assert.equal(meta(html, 'name', 'twitter:image'), image);
  }
  const upcoming = read('meetups/fixture-upcoming-meetup/index.html');
  assert.equal(
    meta(upcoming, 'property', 'og:image:alt'),
    'CHS Mesh meetup: Fixture: Antennas &amp; &quot;Coffee&quot; Night. Friday, May 15, 2099 · 6:00 PM EDT, at Fixture Coffee House'
  );
  // The two cards differ, so their files must too.
  assert.notDeepEqual(
    readFileSync(join(dist, 'og/meetups/fixture-upcoming-meetup.png')),
    readFileSync(join(dist, 'og/meetups/fixture-past-meetup.png'))
  );
});

test('should list meetups as cards on /meetups/ and the home page', { skip }, () => {
  const listing = main(read('meetups/index.html'));
  const upcomingList = listing.slice(listing.indexOf('data-meetup-list="upcoming"'), listing.indexOf('data-meetup-list="past"'));
  const pastList = listing.slice(listing.indexOf('data-meetup-list="past"'));
  assert.match(upcomingList, /href="\/meetups\/fixture-upcoming-meetup\/"/);
  assert.doesNotMatch(upcomingList, /fixture-past-meetup/);
  assert.match(pastList, /href="\/meetups\/fixture-past-meetup\/"/);
  assert.match(listing, /<div[^>]*data-meetup-empty hidden>/, 'the empty state is hidden while something is upcoming');

  const card = element(listing, 'article', 'data-starts-at="2099-05-15T22:00:00.000Z"');
  assert.match(card, /Fixture: Antennas &amp; &quot;Coffee&quot; Night/);
  assert.match(card, />Friday, May 15, 2099 at 6:00 PM</);
  assert.match(card, />Fixture Coffee House</);
  assert.match(card, />123 Fixture St, Charleston, SC 29401</);
  assert.match(card, /<div[^>]*data-meetup-featured>\s*Featured Event/, 'the next meetup is featured');
  assert.match(card, /href="https:\/\/example\.com\/rsvp\?event=fixture&amp;seats=12"/);

  const pastCard = element(listing, 'article', 'data-starts-at="2020-03-07T05:00:00.000Z"');
  assert.match(pastCard, />Saturday, March 7, 2020</);
  assert.match(pastCard, /data-meetup-featured hidden/);
  assert.doesNotMatch(pastCard, /RSVP/);

  const home = main(read('index.html'));
  assert.match(home, /href="\/meetups\/fixture-upcoming-meetup\/"/);
  assert.doesNotMatch(home, /fixture-past-meetup/, 'the home page lists upcoming meetups only');
});

test('should render a build with photos, hardware links and every optional field', { skip }, () => {
  const html = read('builds/fixture-solar-node/index.html');
  const body = main(html);

  assert.match(html, /<title>Fixture: Solar Node &amp; &quot;Mast&quot; \| CHS Mesh<\/title>/);
  assert.match(body, /<h1[^>]*>Fixture: Solar Node &amp; &quot;Mast&quot;<\/h1>/);
  assert.match(body, /filled in &lt;not markup&gt;\./);
  assert.match(body, />Built by Fixture Builder</);
  assert.match(body, /June 1, 2026/);

  // image(): the photos go through the asset pipeline with their real sizes.
  const cover = hashed('fixture-solar-node-1', 'jpg').exec(body)?.[0];
  assert.ok(cover, 'no cover photo from /_astro/');
  assert.ok(existsSync(join(dist, cover)), `${cover} is not in dist-fixtures/`);
  assert.deepEqual(
    readFileSync(join(dist, cover)),
    readFileSync(join(root, 'test/fixtures/assets/builds/fixture-solar-node-1.jpg')),
    'the photo is published as it was committed'
  );
  assert.ok(
    body.includes(`<a href="${cover}"> <img src="${cover}" width="1200" height="900" alt="A drawn box with a &quot;lens&quot; on a green background"`),
    'the cover links to the full-size file and carries its size and alt text'
  );
  const second = hashed('fixture-solar-node-2', 'png').exec(body)?.[0];
  assert.ok(second, 'no second photo from /_astro/');
  assert.ok(existsSync(join(dist, second)), `${second} is not in dist-fixtures/`);
  assert.ok(body.includes(`<img src="${second}" width="800" height="600" alt="A green rectangle on a grey background" loading="lazy"`));

  // The cover is the share image, described as the JPEG it is.
  assert.equal(meta(html, 'property', 'og:image'), `https://chsmesh.org${cover}`);
  assert.equal(meta(html, 'name', 'twitter:image'), `https://chsmesh.org${cover}`);
  assert.equal(meta(html, 'property', 'og:image:type'), 'image/jpeg');
  assert.equal(meta(html, 'property', 'og:image:width'), '1200');
  assert.equal(meta(html, 'property', 'og:image:height'), '900');
  assert.equal(meta(html, 'property', 'og:image:alt'), 'A drawn box with a &quot;lens&quot; on a green background');

  // reference('resources'), then a name that is a resource's title, then neither.
  assert.match(body, /<a href="\/resources\/#resource-heltec-v3"[^>]*>Heltec board<\/a>/);
  assert.match(body, /<a href="\/resources\/#resource-seeed-t1000-e"[^>]*>seeed sensecap T1000-E<\/a>/);
  assert.match(body, /<span>Two 18650 cells<\/span>/);
  const resources = read('resources/index.html');
  for (const id of ['resource-heltec-v3', 'resource-seeed-t1000-e']) {
    assert.ok(resources.includes(`id="${id}"`), `/resources/ has no #${id} for the hardware link to land on`);
  }

  assert.match(body, /<dd>Fixture Island<\/dd>/);
  assert.match(body, /<dd>FIXT-Solar<\/dd>/);
  assert.match(body, /href="https:\/\/example\.com\/map\?node=fixture&amp;zoom=12" target="_blank" rel="noopener noreferrer"/);
  assert.match(body, /<h2 id="build-notes">Build notes<\/h2>/);

  // "More Builds" shows the other build as a card.
  const more = body.slice(body.indexOf('More Builds'));
  assert.match(more, /href="\/builds\/fixture-window-node\/"/);
  assert.doesNotMatch(more, /href="\/builds\/fixture-solar-node\/"/);
});

test('should render a build with one photo and only the required fields', { skip }, () => {
  const html = read('builds/fixture-window-node/index.html');
  const body = main(html);
  const article = body.slice(0, body.indexOf('More Builds'));

  const cover = hashed('fixture-window-node-1', 'jpg').exec(article)?.[0];
  assert.ok(cover && existsSync(join(dist, cover)), 'the cover photo is not in dist-fixtures/');
  assert.equal(meta(html, 'property', 'og:image:width'), '640');
  assert.equal(meta(html, 'property', 'og:image:height'), '480');
  assert.equal([...article.matchAll(/<img /g)].length, 1);
  assert.doesNotMatch(article, /Hardware Used|On the mesh as|View on the map|<dl/);
  assert.doesNotMatch(article, /class="[^"]*\bprose\b/, 'no notes section for an entry with no body');
});

test('should list builds as cards on /builds/, newest first, and feature one on the home page', { skip }, () => {
  const listing = main(read('builds/index.html'));
  const solar = listing.indexOf('href="/builds/fixture-solar-node/"');
  const window = listing.indexOf('href="/builds/fixture-window-node/"');
  assert.ok(solar !== -1 && window !== -1, 'both builds are listed');
  assert.ok(solar < window, 'the newer build comes first');
  assert.doesNotMatch(listing, /No Builds Yet/);

  const card = element(listing, 'article', 'href="/builds/fixture-solar-node/"');
  assert.match(card, new RegExp(`<img src="${hashed('fixture-solar-node-1', 'jpg').source}" width="1200" height="900" alt=""`));
  assert.match(card, /2 photos/);
  assert.match(card, /Fixture: Solar Node &amp; &quot;Mast&quot;/);
  assert.match(card, /Fixture Builder<span> · Fixture Island<\/span>/);

  const plain = listing.slice(window - 200);
  assert.doesNotMatch(plain.slice(0, plain.indexOf('</article>')), /photos\s*</, 'no photo count on a build with one photo');

  const home = main(read('index.html'));
  assert.match(home, /href="\/builds\/fixture-solar-node\/"/);
  assert.doesNotMatch(home, /fixture-window-node/, 'only featured builds are on the home page');
});

test('should ship no inline executable scripts on the fixture pages', { skip }, () => {
  // The CSP is script-src 'self'; these pages are not in the build CI greps.
  const pages = [
    ...fixtureSlugs('meetups').map((slug) => `meetups/${slug}/index.html`),
    ...fixtureSlugs('builds').map((slug) => `builds/${slug}/index.html`),
    'meetups/index.html',
    'builds/index.html',
  ];
  for (const page of pages) {
    assert.doesNotMatch(read(page), /<script(?: type="module")?>/, page);
    assert.doesNotMatch(read(page), /\son[a-z]+="/, `${page} has an inline event handler`);
  }
});
