// The reading order of the guides, and what a guide's page links to from it.
// Plain JS, with nothing from Astro, so `npm test` can import it directly.
//
// The order is the one the guides index and the handbook show: by category as
// the taxonomy lists them, then by each guide's `order`.

/**
 * @typedef {{ id: string, data: { category: string, order: number } }} GuideLike
 */

/**
 * @template {GuideLike} T
 * @param {T[]} guides
 * @param {string[]} categoryOrder Category keys, in the order the taxonomy lists them.
 * @returns {T[]} a sorted copy
 */
export function sortGuides(guides, categoryOrder) {
  const rank = (/** @type {string} */ key) => {
    const index = categoryOrder.indexOf(key);
    return index === -1 ? categoryOrder.length : index;
  };
  return [...guides].sort(
    (a, b) => rank(a.data.category) - rank(b.data.category) || a.data.order - b.data.order || a.id.localeCompare(b.id)
  );
}

/**
 * The guides before and after one in the reading order. The first guide has no
 * previous one and the last has no next.
 *
 * @template {GuideLike} T
 * @param {T[]} sorted From `sortGuides`.
 * @param {string} id
 * @returns {{ previous: T | undefined, next: T | undefined }}
 */
export function guideNeighbours(sorted, id) {
  const at = sorted.findIndex((guide) => guide.id === id);
  if (at === -1) return { previous: undefined, next: undefined };
  return { previous: sorted[at - 1], next: sorted[at + 1] };
}

/**
 * Other guides in the same category, starting with the ones that come after
 * this guide. The previous and next guides are left out: the page already
 * links to those.
 *
 * @template {GuideLike} T
 * @param {T[]} sorted From `sortGuides`.
 * @param {string} id
 * @param {number} [limit]
 * @returns {T[]}
 */
export function relatedGuides(sorted, id, limit = 3) {
  const guide = sorted.find((candidate) => candidate.id === id);
  if (!guide) return [];
  const { previous, next } = guideNeighbours(sorted, id);
  const category = sorted.filter((candidate) => candidate.data.category === guide.data.category);
  const at = category.indexOf(guide);
  return [...category.slice(at + 1), ...category.slice(0, at)]
    .filter((candidate) => candidate !== previous && candidate !== next)
    .slice(0, limit);
}
