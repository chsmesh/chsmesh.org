// `@links.` tokens in content (src/utils/siteLinks.ts). A token that names no
// link used to reach the page as `href="@links.discrod"`; it must fail the
// build instead.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isExternalHref, newTabAttrs, resolveLink, resolveSiteLink } from '../../src/utils/siteLinks.ts';
import { getCtaClass, getCtaLinkAttrs } from '../../src/utils/cta.ts';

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

test('should give a new-tab target and rel to an external link only', () => {
  assert.equal(isExternalHref('https://example.com'), true);
  assert.equal(isExternalHref('HTTP://example.com'), true);
  assert.equal(isExternalHref('/guides/'), false);
  assert.equal(isExternalHref('mailto:hello@example.com'), false);
  assert.equal(isExternalHref('httpdocs/'), false);

  assert.deepEqual(newTabAttrs(true), { target: '_blank', rel: 'noopener noreferrer' });
  assert.deepEqual(newTabAttrs(false), {});
});

test('should open a CTA in a new tab by the same rule as the header and footer links', () => {
  for (const href of ['https://discord.gg/example', '/guides/', 'mailto:hello@example.com', '#top']) {
    assert.deepEqual(getCtaLinkAttrs(href), newTabAttrs(resolveSiteLink({ label: 'x', href }).external), href);
  }
});

test('should map each CTA variant to its button class', () => {
  assert.equal(getCtaClass(undefined), 'btn-primary');
  assert.equal(getCtaClass('primary', 'lg'), 'btn-primary btn-lg');
  assert.equal(getCtaClass('outline', 'sm'), 'btn-outline btn-sm');
  assert.equal(getCtaClass('ghost'), 'btn-ghost');
  assert.match(getCtaClass('secondary'), /^btn bg-primary-100/);
});
