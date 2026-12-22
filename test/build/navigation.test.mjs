// Checks keyboard and screen-reader navigation in the built pages in dist/:
// the skip link, the menu button's state attributes, aria-current, the heading
// outline and the one-link guide cards. Run after `npm run build`
// (`npm run test:build`, as CI does).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = join(root, 'dist');
const skip = process.env.REQUIRE_DIST ? false : 'checks dist/ - run `npm run build && npm run test:build`';

const page = (url) => readFileSync(join(dist, url, 'index.html'), 'utf8');

/** Every built page that uses the site layout, as [url, html]. */
function sitePages() {
  const walk = (dir) =>
    readdirSync(dir).flatMap((name) => {
      const file = join(dir, name);
      if (statSync(file).isDirectory()) return walk(file);
      return name.endsWith('.html') ? [file] : [];
    });
  return walk(dist)
    .map((file) => [`/${relative(dist, file)}`, readFileSync(file, 'utf8')])
    .filter(([, html]) => html.includes('id="mobile-menu-btn"'));
}

/** The links (as { tag, text }) in the html between two markers. */
function linksBetween(html, start, end) {
  const from = html.indexOf(start);
  const section = html.slice(from, html.indexOf(end, from));
  return [...section.matchAll(/<a\b[^>]*>[\s\S]*?<\/a>/g)].map(([link]) => ({
    tag: link.slice(0, link.indexOf('>') + 1),
    text: link.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
  }));
}

const current = (links) => links.filter((link) => link.tag.includes('aria-current')).map((link) => `${link.text}=${/aria-current="([^"]*)"/.exec(link.tag)[1]}`);
// The header's links up to the menu button: the logo (never current) and the desktop links.
const desktopNav = (html) => current(linksBetween(html, 'aria-label="Main"', '<button'));
const mobileNav = (html) => current(linksBetween(html, 'id="mobile-menu"', '</nav>'));
const footerNav = (html) => current(linksBetween(html, '<footer', '</footer>'));

test('should start every page with a skip link to a focusable <main>', { skip }, () => {
  const pages = sitePages();
  assert.ok(pages.length > 10, 'expected to find the site pages');
  for (const [url, html] of pages) {
    const body = html.slice(html.indexOf('<body'));
    const firstLink = /<a\b[^>]*>/.exec(body)[0];
    assert.match(firstLink, /href="#main"/, `${url}: the first link is not the skip link`);
    assert.match(html, /<main\b[^>]*\bid="main"[^>]*\btabindex="-1"/, `${url}: <main> cannot take focus`);
  }
});

test('should give the menu button its state and the menu it controls', { skip }, () => {
  for (const [url, html] of sitePages()) {
    const button = /<button\b[^>]*id="mobile-menu-btn"[^>]*>/.exec(html)[0];
    assert.match(button, /aria-expanded="false"/, url);
    assert.match(button, /aria-controls="mobile-menu"/, url);
    assert.match(button, /type="button"/, url);
    assert.match(html, /<div\b[^>]*id="mobile-menu"/, url);
  }
});

test('should mark the current page in both header menus and the footer', { skip }, () => {
  // The home page has no header link of its own: the logo is the way home.
  assert.deepEqual(desktopNav(page('/')), []);
  assert.deepEqual(mobileNav(page('/')), []);
  assert.deepEqual(desktopNav(page('/guides/')), ['Guides=page']);
  assert.deepEqual(mobileNav(page('/guides/')), ['Guides=page']);
  assert.deepEqual(footerNav(page('/guides/')), ['Guides=page']);
  assert.deepEqual(desktopNav(page('/status/')), ['Status=page']);
  assert.deepEqual(desktopNav(page('/troubleshooting/')), ['Troubleshooting=page']);
  // "Start Here" is a guide, so its section is marked as well.
  assert.deepEqual(desktopNav(page('/guides/what-is-meshtastic/')), ['Start Here=page', 'Guides=true']);
  // "Get Involved" points at a part of /about/: only "About" is the page.
  assert.deepEqual(desktopNav(page('/about/')), ['About=page']);
});

test('should mark the section, not the page, for pages under a header link', { skip }, () => {
  // A guide, and the reference pages that sit with the guides.
  for (const url of ['/guides/initial-setup/', '/glossary/', '/handbook/']) {
    assert.deepEqual(desktopNav(page(url)), ['Guides=true'], url);
    assert.deepEqual(mobileNav(page(url)), ['Guides=true'], url);
  }
  assert.deepEqual(footerNav(page('/troubleshooting/')), ['Troubleshooting=page']);
  // In no header section: only the footer link is current.
  assert.deepEqual(desktopNav(page('/relay-sites/')), []);
  assert.equal(footerNav(page('/relay-sites/')).length, 1);
});

test('should not skip heading levels', { skip }, () => {
  for (const [url, html] of sitePages()) {
    // The handbook starts each chapter with an h1 on purpose (the PDF outline).
    if (url.startsWith('/handbook/')) continue;
    const levels = [...html.matchAll(/<h([1-6])\b/g)].map((match) => Number(match[1]));
    assert.equal(levels.filter((level) => level === 1).length, 1, `${url}: expected one h1`);
    levels.reduce((previous, level) => {
      assert.ok(level <= previous + 1, `${url}: h${previous} is followed by h${level}`);
      return level;
    }, 0);
  }
});

test('should say when a header or footer link opens a new tab, and hide the icons', { skip }, () => {
  for (const [url, html] of sitePages()) {
    const chrome = [...linksBetween(html, '<header', '</header>'), ...linksBetween(html, '<footer', '</footer>')];
    for (const link of chrome.filter((item) => item.tag.includes('target="_blank"'))) {
      assert.match(link.text, /\(opens in a new tab\)$/, `${url}: ${link.text}`);
    }
    for (const part of [html.slice(html.indexOf('<header'), html.indexOf('</header>')), html.slice(html.indexOf('<footer'), html.indexOf('</footer>'))]) {
      for (const [svg] of part.matchAll(/<svg\b[^>]*>/g)) {
        assert.match(svg, /aria-hidden="true"/, `${url}: ${svg}`);
      }
    }
  }
});

test('should link each guide card once, by its title', { skip }, () => {
  const html = page('/guides/');
  const cards = [...html.matchAll(/<article\b[\s\S]*?<\/article>/g)].map((match) => match[0]);
  assert.ok(cards.length > 0, 'expected guide cards');
  for (const card of cards) {
    const links = [...card.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)];
    assert.equal(links.length, 1, 'a guide card should have one link');
    assert.doesNotMatch(links[0][1], /Read Guide/);
  }
});

test('should show where a guide sits and lead to the next one', { skip }, () => {
  const first = page('guides/what-is-meshtastic');
  const crumbs = first.slice(first.indexOf('aria-label="Breadcrumb"'), first.indexOf('<h1'));
  assert.match(crumbs, /<a href="\/guides\/"/);
  assert.match(crumbs, /<a href="\/guides\/#getting-started"/);
  assert.match(page('guides'), /<section id="getting-started"/, 'the category link needs somewhere to land');

  // The five numbered guides, in the order their descriptions give.
  const steps = ['what-is-meshtastic', 'choosing-first-device', 'flashing-firmware', 'join-the-charleston-mesh', 'initial-setup'];
  steps.forEach((slug, index) => {
    const html = page(`guides/${slug}`);
    assert.match(html, new RegExp(`<meta name="description" content="Step ${index + 1} of 5\\.`), slug);
    const previous = html.match(/<a href="([^"]+)" rel="prev"/)?.[1];
    const next = html.match(/<a href="([^"]+)" rel="next"/)?.[1];
    assert.equal(previous, index === 0 ? undefined : `/guides/${steps[index - 1]}/`, `${slug}: previous`);
    if (index < steps.length - 1) assert.equal(next, `/guides/${steps[index + 1]}/`, `${slug}: next`);
    else assert.ok(next, 'the last step leads on to the other guides');
  });
});

test('should offer one way to share a build while there are none', { skip }, () => {
  const html = page('builds');
  if (/class="card-grid"/.test(html)) return; // builds exist: the hero and the footer section each have a button
  assert.equal([...html.matchAll(/data-modal-open="build-modal"/g)].length, 1);
  assert.match(html, /Location data is removed from every photo/);
});
