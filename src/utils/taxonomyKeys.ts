/**
 * The guide and resource category and difficulty keys, for the content
 * schema in src/content.config.ts.
 *
 * src/content/taxonomies/default.md owns this vocabulary: it gives each key
 * its label, icon and order, editors change it in the CMS, and the submission
 * forms build their options from it. Every other list of these keys is a copy
 * that a test compares with the taxonomy, key for key:
 *
 * - these constants: test/site/taxonomy-keys.test.mjs
 * - the CMS select options in public/admin/config.yml (the guides and
 *   resources collections, and the home page's guides section): the same test
 * - SPECS in services/submissions/specs.mjs: test/submissions/taxonomy.test.mjs
 *
 * The schema cannot read the taxonomy collection itself, because Astro loads
 * this config before any collection exists. Reading the file at config time
 * would work, but the keys would then be plain strings, and pages that look a
 * key up in a fixed map (GuideCard.astro's difficulty colours) need the
 * literal types these constants give them.
 *
 * To add a key, add it to the taxonomy first, then to each copy above.
 */
export const GUIDE_CATEGORIES = ['getting-started', 'preparedness', 'hardware', 'software', 'network', 'troubleshooting'] as const;

export const GUIDE_DIFFICULTIES = ['beginner', 'intermediate', 'advanced'] as const;

export const RESOURCE_CATEGORIES = ['devices', 'accessories', 'software', 'firmware', 'community'] as const;
