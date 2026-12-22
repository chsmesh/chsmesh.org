// @ts-check
import { defineConfig, passthroughImageService } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { unified } from '@astrojs/markdown-remark';
import { siteRehypePlugins } from './src/build/rehypePlugins.ts';
import { loadGlossaryTerms } from './src/build/glossaryTerms.ts';
import { HANDBOOK_PATH } from './src/utils/downloads.ts';
import offline, { OFFLINE_PATH } from './src/integrations/offline.ts';

// Read once, when Astro loads this config (see loadGlossaryTerms for why).
// `astro dev` does not reload the config when a glossary file changes, so the
// guides keep linking against the old terms until the dev server restarts.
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
    // Writes dist/sw.js once the pages exist - see src/integrations/offline.ts.
    offline(),
  ],
  // Astro 7 strips the whitespace between inline elements by default ('jsx').
  // The templates were written for the older behaviour, where it is kept.
  compressHTML: true,
  markdown: {
    // The rehype plugins below need the unified (remark/rehype) processor, not
    // Astro's default one.
    processor: unified({
      // See src/build/rehypePlugins.ts for the list and its order.
      rehypePlugins: siteRehypePlugins({ glossaryTerms }),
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
