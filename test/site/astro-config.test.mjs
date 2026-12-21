// Guards astro.config.mjs by importing it and looking at the configuration
// the build is actually given, rather than at the file's text.
import test from 'node:test';
import assert from 'node:assert/strict';
import config from '../../astro.config.mjs';
import { siteRehypePlugins } from '../../src/build/rehypePlugins.ts';
import { loadGlossaryTerms } from '../../src/build/glossaryTerms.ts';
import { rehypeCanonicalLinks } from '../../src/build/rehypeCanonicalLinks.ts';
import { rehypeGlossaryLinks } from '../../src/build/rehypeGlossaryLinks.ts';

const rehypePlugins = config.markdown.processor.options.rehypePlugins;

test('should enforce the trailing-slash rule in dev and preview, as nginx does in production', () => {
  assert.equal(config.trailingSlash, 'always');
  assert.equal(config.site, 'https://chsmesh.org');
});

test('should give the markdown pipeline the site plugin list, with the real glossary', () => {
  const terms = loadGlossaryTerms(new URL('../../src/content/glossary/', import.meta.url));
  assert.ok(terms.length > 0);
  assert.deepEqual(rehypePlugins, siteRehypePlugins({ glossaryTerms: terms }));
});

test('should link glossary terms before links are made canonical', () => {
  const glossary = rehypePlugins.findIndex((plugin) => Array.isArray(plugin) && plugin[0] === rehypeGlossaryLinks);
  const canonical = rehypePlugins.indexOf(rehypeCanonicalLinks);
  assert.notEqual(glossary, -1, 'the glossary plugin must be registered');
  assert.notEqual(canonical, -1, 'the canonical-link plugin must be registered');
  assert.ok(glossary < canonical, 'links the glossary plugin adds must be canonicalized too');
  assert.ok(rehypePlugins[glossary][1].terms.length > 0, 'the glossary plugin must be given the terms');
});

test('should register the sitemap and the offline integration', () => {
  const names = config.integrations.map((integration) => integration.name);
  assert.ok(names.includes('@astrojs/sitemap'));
  assert.ok(names.includes('chsmesh-offline'));
});

test('should emit scripts as files, which the content security policy requires', () => {
  assert.equal(config.vite.build.assetsInlineLimit, 0);
});
