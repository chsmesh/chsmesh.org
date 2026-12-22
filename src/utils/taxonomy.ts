import { getEntry, type CollectionEntry } from 'astro:content';

// The shapes come from the schema in src/content.config.ts, so a field added
// there is known here without a second declaration to keep in step.
export type TaxonomyData = CollectionEntry<'taxonomies'>['data'];
export type TaxonomyItem = TaxonomyData[keyof TaxonomyData][number];

export type LabelMap = Record<string, string>;

export type TaxonomyLabels = Record<keyof TaxonomyData, LabelMap>;

/** src/content/taxonomies/default.md. A build without it fails here. */
export async function getTaxonomyData(): Promise<TaxonomyData> {
  const entry = await getEntry('taxonomies', 'default');
  if (!entry) {
    throw new Error('Missing taxonomy entry "default". Expected src/content/taxonomies/default.md to exist.');
  }
  return entry.data;
}

/**
 * The guide category keys in the order the taxonomy lists them: the
 * `categoryOrder` every sortGuides call (src/utils/guideOrder.ts) takes.
 */
export async function getGuideCategoryOrder(): Promise<string[]> {
  return (await getTaxonomyData()).guideCategories.map((category) => category.key);
}

export function createLabelMap(items: TaxonomyItem[]): LabelMap {
  return items.reduce<LabelMap>((acc, item) => {
    acc[item.key] = item.label;
    return acc;
  }, {});
}

/**
 * Every label map from src/content/taxonomies/default.md in one call.
 *
 * Components read their labels through this so there is a single source of
 * truth for category/difficulty/status wording, rather than per-component
 * hardcoded maps that drift from the authored taxonomy.
 */
export async function getTaxonomyLabels(): Promise<TaxonomyLabels> {
  const taxonomy = await getTaxonomyData();
  return {
    guideCategories: createLabelMap(taxonomy.guideCategories),
    guideDifficulties: createLabelMap(taxonomy.guideDifficulties),
    resourceCategories: createLabelMap(taxonomy.resourceCategories),
    meetupStatuses: createLabelMap(taxonomy.meetupStatuses),
    meetupBadges: createLabelMap(taxonomy.meetupBadges),
  };
}
