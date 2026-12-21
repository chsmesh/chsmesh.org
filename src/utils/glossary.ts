/**
 * Glossary helpers shared by `astro.config.mjs`, the `/glossary/` page and the
 * tests.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
 * Read the glossary entries straight from disk.
 *
 * The rehype plugin runs inside Astro's markdown pipeline, where the content
 * collection API is not available, so the terms are read here and handed to the
 * plugin as an option in astro.config.mjs. That also puts them in the Astro
 * config, whose digest Astro uses to decide whether its cache of rendered
 * markdown is still valid - so editing a glossary entry re-renders the guides
 * on the next build instead of leaving stale links behind. Under `astro dev`
 * an edit takes effect only after a restart, since the dev server does not
 * reload the config for it.
 *
 * Subfolders are read too, as the Astro collection does: an entry at
 * `radio/snr.json` has the slug `radio/snr`, the same id the collection gives
 * it, so the link from a guide and the anchor on the page agree.
 *
 * Shape is validated by the `glossary` collection schema in
 * src/content.config.ts (`npm run check` and the build); this only reads.
 */
export function loadGlossaryTerms(dir: string | URL): GlossaryTerm[] {
  const root = dir instanceof URL ? fileURLToPath(dir) : dir;
  if (!fs.existsSync(root)) return [];

  return entryFiles(root)
    .sort()
    .map((name): GlossaryTerm => {
      const file = path.join(root, name);
      let data: unknown;
      try {
        data = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (error) {
        // This runs while astro.config.mjs loads, before Astro can report a
        // bad content file itself - so name the file here.
        throw new Error(`Glossary entry ${file} is not valid JSON: ${(error as Error).message}`);
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error(`Glossary entry ${file} must be a JSON object.`);
      }
      const { term, definition, aliases } = data as Record<string, unknown>;
      return {
        slug: name.slice(0, -'.json'.length),
        term: String(term ?? ''),
        definition: String(definition ?? ''),
        aliases: Array.isArray(aliases) ? aliases.map(String) : [],
      };
    })
    .filter((entry) => entry.term);
}

/**
 * Every entry file under `root`, as a path relative to it with forward
 * slashes. Follows the collection's glob: a file whose name starts with an
 * underscore is a draft, and hidden folders are not searched.
 */
function entryFiles(root: string, prefix = ''): string[] {
  const found: string[] = [];
  for (const item of fs.readdirSync(path.join(root, prefix), { withFileTypes: true })) {
    const relative = prefix + item.name;
    if (item.isDirectory()) {
      if (!item.name.startsWith('.')) found.push(...entryFiles(root, `${relative}/`));
    } else if (item.name.endsWith('.json') && !item.name.startsWith('_')) {
      found.push(relative);
    }
  }
  return found;
}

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
