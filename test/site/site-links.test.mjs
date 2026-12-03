// `@links.` tokens in content (src/utils/siteLinks.ts). A token that names no
// link used to reach the page as `href="@links.discrod"`; it must fail the
// build instead.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveLink, resolveSiteLink } from '../../src/utils/siteLinks.ts';

const LINKS = { discord: 'https://discord.gg/example', github: 'https://github.com/chsmesh' };

test('should resolve a known link token', () => {
  assert.equal(resolveLink('@links.discord', LINKS), 'https://discord.gg/example');
});

test('should fail on a link token that names no link, and say which ones exist', () => {
  assert.throws(() => resolveLink('@links.discrod', LINKS), /Unknown link "@links\.discrod".*@links\.discord, @links\.github/);
  assert.throws(() => resolveLink('@links.discord'), /Unknown link "@links\.discord".*has no links/);
  assert.throws(() => resolveLink('@links.', LINKS), /Unknown link/);
});

test('should leave other hrefs to the trailing-slash rule', () => {
  assert.equal(resolveLink('/about', LINKS), '/about/');
  assert.equal(resolveLink('https://example.com/a', LINKS), 'https://example.com/a');
  assert.equal(resolveLink('', LINKS), '');
});

test('should open a link to another website in a new tab unless the editor said otherwise', () => {
  const external = (link) => resolveSiteLink({ label: 'x', ...link }, LINKS).external;

  assert.equal(external({ href: '/guides' }), false);
  assert.equal(external({ href: '@links.discord' }), true);
  assert.equal(external({ href: 'https://example.com' }), true);
  assert.equal(external({ href: 'mailto:hello@example.com' }), false);
  assert.equal(external({ href: 'https://example.com', external: false }), false);
  assert.equal(external({ href: '/handbook/', external: true }), true);

  assert.deepEqual(resolveSiteLink({ label: 'Guides', href: '/guides' }, LINKS), { label: 'Guides', href: '/guides/', external: false });
});
