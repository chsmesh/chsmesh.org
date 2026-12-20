import type { Root, RootContent } from 'hast';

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
 */
export function rehypeResourceBody(options: { include?: (filePath: string) => boolean } = {}) {
  const { include = isResourceFile } = options;

  return (tree: Root, file?: MarkdownFile) => {
    const filePath = String(file?.path ?? file?.history?.[0] ?? '');
    if (!include(filePath)) return;

    const prefix = slugify(fileStem(filePath)) || 'resource';
    /** Ids already given out in this document. */
    const used = new Set<string>();

    const walk = (node: Root | RootContent) => {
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
      if ('children' in node) for (const child of node.children) walk(child);
    };

    walk(tree);
  };
}

/** The parts of unified's VFile that the plugin reads. */
interface MarkdownFile {
  path?: string;
  history?: string[];
}

function isResourceFile(filePath: string): boolean {
  return filePath.replaceAll('\\', '/').includes('/src/content/resources/');
}

/** File name without its folder or extension. */
function fileStem(filePath: string): string {
  const name = filePath.replaceAll('\\', '/').split('/').pop() ?? '';
  return name.replace(/\.[^.]+$/, '');
}

function textOf(node: Root | RootContent): string {
  if (node.type === 'text') return node.value;
  return 'children' in node ? node.children.map(textOf).join('') : '';
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
