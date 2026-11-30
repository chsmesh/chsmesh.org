// @ts-check
import { defineConfig, passthroughImageService } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { unified } from '@astrojs/markdown-remark';
import { rehypeCanonicalLinks } from './src/utils/rehypeCanonicalLinks.mjs';
import { rehypeTableScroll } from './src/utils/rehypeTableScroll.mjs';
import { rehypeGlossaryLinks } from './src/utils/rehypeGlossaryLinks.mjs';
import { loadGlossaryTerms } from './src/utils/glossary.mjs';
import { HANDBOOK_PATH } from './src/utils/downloads.mjs';
import offline, { OFFLINE_PATH } from './src/integrations/offline.mjs';

const glossaryTerms = loadGlossaryTerms(new URL('./src/content/glossary/', import.meta.url));

// https://astro.build/config
export default defineConfig({
  site: 'https://chsmesh.org',
  // The build is directory-format, so every page's canonical URL ends in a
  // slash. Declaring it here makes `astro dev` and `astro preview` enforce the
  // same rule nginx does in production, so a slashless internal link surfaces
  // while it is being written rather than as a redirect in production.
  trailingSlash: 'always',
  integrations: [
    sitemap({
      // The CMS shell is not content, and the handbook repeats the guides and
      // the glossary (its page is noindex), so neither belongs in the sitemap.
      // Nor does the page shown to an offline visitor.
      filter: (page) => !page.includes('/admin') && ![HANDBOOK_PATH, OFFLINE_PATH].includes(new URL(page).pathname),
    }),
    // Writes dist/sw.js once the pages exist - see src/integrations/offline.mjs.
    offline(),
  ],
  // Astro 7 strips the whitespace between inline elements by default ('jsx').
  // The templates were written for the older behaviour, where it is kept.
  compressHTML: true,
  markdown: {
    // The rehype plugins below need the unified (remark/rehype) processor, not
    // Astro's default one.
    processor: unified({
      rehypePlugins: [
        // Link the first mention of each glossary term in a guide to /glossary/ -
        // see src/utils/rehypeGlossaryLinks.mjs. The terms are passed in as an
        // option so they are part of this config: Astro re-renders cached
        // markdown when the config changes, i.e. whenever the glossary does.
        [rehypeGlossaryLinks, { terms: glossaryTerms }],
        // Internal links in markdown prose bypass resolveLink, so canonicalize
        // them here instead - see src/utils/rehypeCanonicalLinks.mjs.
        rehypeCanonicalLinks,
        // Wide tables scroll inside the text column instead of widening the
        // page on a phone - see src/utils/rehypeTableScroll.mjs.
        rehypeTableScroll,
      ],
    }),
    // The default theme (github-dark) draws comments at 3.05:1, below WCAG AA.
    // This one keeps the same palette family with comments at about 6:1.
    shikiConfig: {
      theme: 'github-dark-default',
    },
  },
  image: {
    // Avoid a hard dependency on the optional `sharp` binary so builds succeed
    // wherever it is unavailable (e.g. the slim Docker build image).
    service: passthroughImageService(),
  },
  vite: {
    plugins: [tailwindcss()],
    build: {
      // Emit hoisted component scripts as external files instead of inlining
      // them, so a strict CSP without `unsafe-inline` can serve the site.
      assetsInlineLimit: 0,
    },
  },
});
