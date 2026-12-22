// The reading order of the guides, and what a guide's page links to from it.
// Nothing from Astro, so `npm test` can import it directly.
//
// Every list of guides uses this order (the guides index, the handbook, the
// offline page and each guide's previous and next links): by category as the
// taxonomy lists them, then by each guide's `order`.

export interface GuideLike {
  id: string;
  data: { category: string; order: number };
}

/**
 * A sorted copy of `guides`. `categoryOrder` is the category keys, in the
 * order the taxonomy lists them.
 */
export function sortGuides<T extends GuideLike>(guides: T[], categoryOrder: string[]): T[] {
  const rank = (key: string) => {
    const index = categoryOrder.indexOf(key);
    return index === -1 ? categoryOrder.length : index;
  };
  return [...guides].sort(
    (a, b) => rank(a.data.category) - rank(b.data.category) || a.data.order - b.data.order || a.id.localeCompare(b.id)
  );
}

/**
 * The guides before and after one in the reading order. The first guide has no
 * previous one and the last has no next. `sorted` comes from `sortGuides`.
 */
export function guideNeighbours<T extends GuideLike>(
  sorted: T[],
  id: string
): { previous: T | undefined; next: T | undefined } {
  const at = sorted.findIndex((guide) => guide.id === id);
  if (at === -1) return { previous: undefined, next: undefined };
  return { previous: sorted[at - 1], next: sorted[at + 1] };
}

/**
 * Other guides in the same category, starting with the ones that come after
 * this guide. The previous and next guides are left out: the page already
 * links to those. `sorted` comes from `sortGuides`.
 */
export function relatedGuides<T extends GuideLike>(sorted: T[], id: string, limit = 3): T[] {
  const guide = sorted.find((candidate) => candidate.id === id);
  if (!guide) return [];
  const { previous, next } = guideNeighbours(sorted, id);
  const category = sorted.filter((candidate) => candidate.data.category === guide.data.category);
  const at = category.indexOf(guide);
  return [...category.slice(at + 1), ...category.slice(0, at)]
    .filter((candidate) => candidate !== previous && candidate !== next)
    .slice(0, limit);
}
