/**
 * Rehype plugin: fit a resource's markdown body to the card it is shown in.
 *
 * ResourceCard.astro renders the body of every src/content/resources/*.md
 * inside its card on /resources/, so many bodies share one page under each
 * card's own <h3>. Two things follow, and both are fixed here:
 *
 * - Headings move down two levels (`##` becomes <h4>), so they sit below the
 *   card title in the outline instead of beside the page's section headings.
 * - Heading ids get the file's name as a prefix. Astro derives an id from the
 *   heading text alone, and two resources with a "What's Included" section
 *   would otherwise put the same id on the page twice.
 *
 * Only files under src/content/resources/ are touched. Like the other rehype
 * plugins here, this walks the tree by hand rather than depend on
 * `unist-util-visit`, which is only a transitive dependency.
 *
 * @param {object} [options]
 * @param {(filePath: string) => boolean} [options.include]
 */
export function rehypeResourceBody(options = {}) {
  const { include = isResourceFile } = options;

  /**
   * @param {any} tree
   * @param {any} [file]
   */
  return (tree, file) => {
    const filePath = String(file?.path ?? file?.history?.[0] ?? '');
    if (!include(filePath)) return;

    const prefix = slugify(fileStem(filePath)) || 'resource';
    /** Ids already given out in this document. */
    const used = new Set();

    /** @param {any} node */
    const walk = (node) => {
      if (node.type === 'element') {
        const level = /^h([1-6])$/.exec(node.tagName)?.[1];
        if (level) {
          node.tagName = `h${Math.min(6, Number(level) + 2)}`;
          const base = `${prefix}-${slugify(textOf(node)) || 'section'}`;
          let id = base;
          for (let n = 1; used.has(id); n += 1) id = `${base}-${n}`;
          used.add(id);
          node.properties = { ...node.properties, id };
        }
      }
      for (const child of node.children ?? []) walk(child);
    };

    walk(tree);
  };
}

/** @param {string} filePath */
function isResourceFile(filePath) {
  return filePath.replaceAll('\\', '/').includes('/src/content/resources/');
}

/** File name without its folder or extension. @param {string} filePath */
function fileStem(filePath) {
  const name = filePath.replaceAll('\\', '/').split('/').pop() ?? '';
  return name.replace(/\.[^.]+$/, '');
}

/** @param {any} node @returns {string} */
function textOf(node) {
  if (node.type === 'text') return node.value;
  return (node.children ?? []).map(textOf).join('');
}

/** @param {string} text */
function slugify(text) {
  return text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
