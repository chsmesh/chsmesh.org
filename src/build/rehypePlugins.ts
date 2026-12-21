import type { RehypePlugins } from '@astrojs/markdown-remark';
import rehypeRaw from 'rehype-raw';
import type { GlossaryTerm } from '../utils/glossary.ts';
import { rehypeCanonicalLinks } from './rehypeCanonicalLinks.ts';
import { rehypeGlossaryLinks } from './rehypeGlossaryLinks.ts';
import { rehypeResourceBody } from './rehypeResourceBody.ts';
import { rehypeTableScroll } from './rehypeTableScroll.ts';

/**
 * The rehype plugins the site adds to Astro's markdown pipeline, in order.
 * astro.config.mjs passes the result to `unified({ rehypePlugins })`, and the
 * tests render markdown through the same list.
 *
 * `rehype-raw` has to come first. Astro runs these plugins before its own
 * `rehype-raw` pass, so without it any HTML an author types in markdown is
 * still an unparsed `raw` node (`<a href="/x">`, then a text node, then
 * `</a>`) when the plugins below see it: they cannot tell that the text sits
 * inside a link or a `<kbd>`, and there is no `a` element whose href they
 * could fix. Parsing first gives them real elements. Astro's later pass then
 * finds no raw nodes left and changes nothing.
 *
 * This list is for `.md` files. `rehype-raw` rejects the JSX nodes of an MDX
 * tree unless it is told to pass them through, so it would need that option
 * before the site could adopt MDX.
 */
export function siteRehypePlugins({ glossaryTerms = [] }: { glossaryTerms?: GlossaryTerm[] } = {}): RehypePlugins {
  return [
    rehypeRaw,
    // Link the first mention of each glossary term in a guide to /glossary/ -
    // see rehypeGlossaryLinks.ts. The terms are passed in as an option so
    // they are part of the Astro config: Astro re-renders cached markdown when
    // the config changes, i.e. whenever the glossary does.
    [rehypeGlossaryLinks, { terms: glossaryTerms }],
    // Internal links in markdown prose bypass resolveHref, so canonicalize
    // them here instead - see rehypeCanonicalLinks.ts.
    rehypeCanonicalLinks,
    // Resource bodies are shown inside their cards on /resources/, many to a
    // page: demote their headings below the card title and keep heading ids
    // unique - see rehypeResourceBody.ts.
    rehypeResourceBody,
    // Wide tables scroll inside the text column instead of widening the page
    // on a phone - see rehypeTableScroll.ts.
    rehypeTableScroll,
  ];
}
