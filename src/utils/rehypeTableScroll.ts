import type { Root, RootContent } from 'hast';

/**
 * Rehype plugin: put every markdown table in its own horizontal scroll box.
 *
 * A table cannot shrink below the width of its longest words, so on a narrow
 * phone a wide table in a guide used to push the whole page sideways. Wrapped
 * in `<div class="table-scroll">` (styled in src/styles/prose.css) the table
 * scrolls inside the text column instead and the page keeps its width.
 *
 * The wrapper is focusable and labelled so that a keyboard user can scroll it
 * with the arrow keys; `display: block` on the table itself would have been
 * less markup, but it strips the table semantics in some screen readers.
 *
 * The tree is walked directly rather than with `unist-util-visit`, for the
 * reason given in rehypeCanonicalLinks.ts.
 */
export function rehypeTableScroll() {
  const walk = (node: Root | RootContent) => {
    if (!('children' in node)) return;
    const children: RootContent[] = node.children;

    for (let i = 0; i < children.length; i += 1) {
      const child = children[i]!;

      if (child.type === 'element' && child.tagName === 'table') {
        children[i] = {
          type: 'element',
          tagName: 'div',
          properties: {
            className: ['table-scroll'],
            role: 'region',
            ariaLabel: 'Table',
            tabIndex: 0,
          },
          children: [child],
        };
        // A table inside a table cell is not something markdown can produce,
        // so there is nothing further down worth visiting.
        continue;
      }

      walk(child);
    }
  };

  return walk;
}
