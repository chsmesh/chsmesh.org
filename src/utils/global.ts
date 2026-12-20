import { getEntry, type CollectionEntry } from 'astro:content';

type GlobalData = CollectionEntry<'global'>['data'];
export type GlobalType = GlobalData['type'];
export type GlobalOf<T extends GlobalType> = Extract<GlobalData, { type: T }>;

/**
 * Load a required entry from the `global` content collection. Each entry is
 * stored as `src/content/global/<type>.md`, so the type names the file too.
 *
 * Every page on this site is driven by one of these entries, so a missing or
 * mistyped entry is a build-time authoring error - not something to paper over
 * with `?? ''` fallbacks that silently render blank headings.
 */
export async function getGlobal<T extends GlobalType>(type: T): Promise<GlobalOf<T>> {
  const entry = await getEntry('global', type);

  if (!entry) {
    throw new Error(
      `Missing global content entry "${type}". Expected src/content/global/${type}.md to exist.`
    );
  }

  // The file name and its `type` field can still disagree, e.g. a file copied
  // from another page without editing the field.
  if (entry.data.type !== type) {
    throw new Error(
      `Global content entry "${type}" declares type "${entry.data.type}" but "${type}" was expected. ` +
        `Fix the "type" field in src/content/global/${type}.md.`
    );
  }

  return entry.data as GlobalOf<T>;
}
