// Checks the button links in the built pages in dist/: one that links to
// another website opens in a new tab and says so, as CtaLink.astro makes it.
// Run after `npm run build` (`npm run test:build`, as CI does).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = join(root, 'dist');
const skip = process.env.REQUIRE_DIST ? false : 'checks dist/ - run `npm run build && npm run test:build`';

/** Every built page, as [url, html]. */
function pages() {
  const walk = (dir) =>
    readdirSync(dir).flatMap((name) => {
      const file = join(dir, name);
      if (statSync(file).isDirectory()) return walk(file);
      return name.endsWith('.html') ? [file] : [];
    });
  return walk(dist).map((file) => [`/${relative(dist, file)}`, readFileSync(file, 'utf8')]);
}

/**
 * The button-styled links (class btn or btn-*) to another website, as
 * { tag, link }: the opening tag and the whole element. The mesh settings link
 * (MeshSettings.astro) is left out: it hands the channel settings to the
 * Meshtastic app on a phone, so it stays in the same tab on purpose.
 */
function externalButtons(html) {
  return [...html.matchAll(/(<a\b[^>]*>)[\s\S]*?<\/a>/g)]
    .map(([link, tag]) => ({ tag, link }))
    .filter(({ tag }) => /\bclass="(?:[^"]*\s)?btn(?:-[a-z]+)?(?:\s[^"]*)?"/.test(tag) && /\bhref="https?:\/\//i.test(tag))
    .filter(({ tag }) => !/\bmesh-settings-link\b/.test(tag));
}

test('should open every external button link in a new tab and say so', { skip }, () => {
  const all = pages();
  assert.ok(all.length > 10, 'expected to find the site pages');
  let checked = 0;
  for (const [url, html] of all) {
    for (const { tag, link } of externalButtons(html)) {
      checked += 1;
      assert.match(tag, /\btarget="_blank"/, `${url}: ${tag} does not open in a new tab`);
      assert.match(tag, /\brel="noopener noreferrer"/, `${url}: ${tag} does not set rel="noopener noreferrer"`);
      // Rendered by CtaLink.astro, not by hand.
      assert.match(link, /<span class="sr-only">\(opens in a new tab\)<\/span>/, `${url}: ${tag} does not say it opens in a new tab`);
    }
  }
  // The home page, /about/ and /meetups/ each link to Discord with a button.
  assert.ok(checked >= 3, `expected external buttons to check, found ${checked}`);
});

test('should mark an external CtaLink with the icon and the new-tab note', { skip }, () => {
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const link = /<a\b[^>]*\bhref="https:\/\/discord[^"]*"[^>]*class="btn-primary btn-lg"[^>]*>[\s\S]*?<\/a>/.exec(html)?.[0];
  assert.ok(link, 'the home page has its Join Discord button');
  assert.match(link, /<svg\b[^>]*aria-hidden="true"/);
  assert.match(link, /<span class="sr-only">\(opens in a new tab\)<\/span>/);
});

// Text links in page copy go through SiteLink.astro too, so a link an editor
// points at `@links.discord` behaves as it does in the header and footer.
test("should open the about page's community link to Discord in a new tab and say so", { skip }, () => {
  const html = readFileSync(join(dist, 'about/index.html'), 'utf8');
  const link = /<a\b[^>]*\bhref="https:\/\/discord[^"]*"[^>]*class="text-primary-700 hover:underline"[^>]*>[\s\S]*?<\/a>/.exec(html)?.[0];
  assert.ok(link, 'the about page links to Discord from its community section');
  assert.match(link, /\btarget="_blank"/);
  assert.match(link, /\brel="noopener noreferrer"/);
  assert.match(link, /<span class="sr-only">\(opens in a new tab\)<\/span>/);
});
