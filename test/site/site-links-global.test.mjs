// resolveLink (src/utils/siteLinks.ts) and getGlobal (src/utils/global.ts):
// how a content-authored link becomes an href, and how a page loads its
// entry from the `global` collection. `astro:content` is a stand-in here (see
// support/astro-content.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { setContent } from './support/astro-content.mjs';
import { normalizeHref as hrefNormalizeHref } from '../../src/utils/href.mjs';

const { resolveLink, normalizeHref } = await import('../../src/utils/siteLinks.ts');
const { getGlobal } = await import('../../src/utils/global.ts');

const LINKS = { discord: 'https://discord.gg/example', github: 'https://github.com/chsmesh', guides: '/guides' };

test('should resolve an @links token to the address in the site link map', () => {
  assert.equal(resolveLink('@links.discord', LINKS), 'https://discord.gg/example');
  assert.equal(resolveLink('@links.github', LINKS), 'https://github.com/chsmesh');
});

test('should give a resolved internal address its trailing slash', () => {
  assert.equal(resolveLink('@links.guides', LINKS), '/guides/');
});

test('should make a plain href canonical, with or without a link map', () => {
  for (const links of [LINKS, undefined]) {
    assert.equal(resolveLink('/guides/first-node', links), '/guides/first-node/');
    assert.equal(resolveLink('/guides/first-node/', links), '/guides/first-node/');
    assert.equal(resolveLink('/guides#top', links), '/guides/#top');
    assert.equal(resolveLink('https://example.com/page', links), 'https://example.com/page');
    assert.equal(resolveLink('#section', links), '#section');
    assert.equal(resolveLink('mailto:hello@example.com', links), 'mailto:hello@example.com');
  }
});

test('should leave an empty href empty', () => {
  assert.equal(resolveLink('', LINKS), '');
});

test('should not treat text that merely mentions a token as one', () => {
  assert.equal(resolveLink('https://example.com/@links.discord', LINKS), 'https://example.com/@links.discord');
});

test('should export the same normalizeHref the markdown pipeline uses', () => {
  assert.equal(normalizeHref, hrefNormalizeHref);
});

test('should return the data of a global entry of the expected type', async () => {
  const site = { type: 'site', name: 'CHS Mesh', links: LINKS };
  setContent({ global: { site, home: { type: 'home', heading: 'Welcome' } } });
  assert.deepEqual(await getGlobal('site', 'site'), site);
  assert.deepEqual(await getGlobal('home', 'home'), { type: 'home', heading: 'Welcome' });
});

test('should fail the build, naming the file, when a global entry is missing', async () => {
  setContent({ global: { site: { type: 'site' } } });
  await assert.rejects(getGlobal('about', 'about'), (error) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /"about"/);
    assert.match(error.message, /src\/content\/global\/about\.md/);
    return true;
  });
  setContent({});
  await assert.rejects(getGlobal('site', 'site'), /src\/content\/global\/site\.md/);
});

test('should fail the build when a global entry declares another type', async () => {
  setContent({ global: { about: { type: 'home', heading: 'Copied from the home page' } } });
  await assert.rejects(getGlobal('about', 'about'), (error) => {
    assert.match(error.message, /"about"/);
    assert.match(error.message, /"home"/, 'says what the file declares');
    assert.match(error.message, /src\/content\/global\/about\.md/);
    return true;
  });
});
