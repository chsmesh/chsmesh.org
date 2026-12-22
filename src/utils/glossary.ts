/**
 * Glossary helpers shared by the build, the `/glossary/` page and the tests.
 * Reading the entries from disk is build-only and lives in
 * src/build/glossaryTerms.ts.
 */

export interface GlossaryTerm {
  /** File name without `.json`; the anchor on /glossary/. */
  slug: string;
  /** Display name. */
  term: string;
  /** One-sentence definition, shown in the tooltip. */
  definition: string;
  /** Other spellings that should link to this entry. */
  aliases: string[];
}

/** Where an entry lives on the site. */
export const glossaryHref = (slug: string) => `/glossary/#${slug}`;

/**
 * The text the search box on /glossary/ looks through for one entry: its
 * name, its other names and its short definition, lower-cased.
 */
export function glossarySearchText(entry: { term: string; definition: string; aliases?: string[] }): string {
  return [entry.term, ...(entry.aliases ?? []), entry.definition].join(' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * The letter an entry is filed under on the A-Z page. Anything that does not
 * start with a letter (a term such as "915 MHz") goes under "#".
 */
export function glossaryLetter(term: string): string {
  const first = term.trim().charAt(0).toUpperCase();
  return /^[A-Z]$/.test(first) ? first : '#';
}

/** Split an entry's `explanation` into paragraphs on blank lines. */
export function glossaryParagraphs(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/**
 * A sorted copy of `entries`, A to Z by term, ignoring case and accents: the
 * order /glossary/ and the handbook's glossary list them in.
 */
export function sortGlossaryEntries<T extends { data: { term: string } }>(entries: T[]): T[] {
  return [...entries].sort((a, b) => a.data.term.localeCompare(b.data.term, 'en', { sensitivity: 'base' }));
}
