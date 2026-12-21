import type { Root, RootContent } from 'hast';
import { normalizeHref } from '../utils/href.ts';

/**
 * Rehype plugin: canonicalize internal links written in markdown prose.
 *
 * Links in a guide or meetup body never pass through `resolveHref` - they are
 * authored as markdown (`[Initial Setup](/guides/initial-setup)`) and rendered
 * straight to HTML - so without this they were the one remaining source of
 * slashless internal links, and the one most likely to keep producing them:
 * editors write prose links in the CMS constantly.
 *
 * The tree is walked directly rather than with `unist-util-visit` to avoid
 * depending on a package that is only a transitive dependency of Astro's
 * markdown pipeline today.
 */
export function rehypeCanonicalLinks() {
  const walk = (node: Root | RootContent) => {
    if (node.type === 'element' && node.tagName === 'a') {
      const href = node.properties.href;
      if (typeof href === 'string') {
        node.properties.href = normalizeHref(href);
      }
    }

    if ('children' in node) for (const child of node.children) walk(child);
  };

  return walk;
}
