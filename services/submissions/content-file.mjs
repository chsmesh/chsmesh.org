// The repository file for an accepted submission: its slug, and the markdown
// with YAML front matter the Astro content collections expect. Pure, no I/O.

import { SPECS } from './specs.mjs';
import { isPlainObject } from './util.mjs';
import { isPhoto } from './validate.mjs';

/** @import { ContentKind } from './specs.mjs' */
/** @import { FieldValue, SubmissionData } from './validate.mjs' */

/**
 * A file a submission adds to the repository: the entry at `path`, and the
 * binary files committed next to it as `attachments` (a build's photos; empty
 * for every other kind). `title` is the entry's title, for the pull request.
 * @typedef {{ path: string, title: string | undefined, content: string, attachments: Attachment[] }} ContentFile
 */

/**
 * A binary file committed next to an entry.
 * @typedef {{ path: string, bytes: Buffer }} Attachment
 */

const SLUG_MAX = 60;

// Field readers for buildFile. validate() has already checked each field
// against its spec, so these only tell the type checker which kind of value
// a field holds; they never drop a value that passed validation.

/** @param {FieldValue | undefined} value */
const textOf = (value) => (typeof value === 'string' ? value : undefined);
/** @param {FieldValue | undefined} value */
const textsOf = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []);
/** @param {FieldValue | undefined} value */
const photosOf = (value) => (Array.isArray(value) ? value.filter(isPhoto) : []);

/**
 * @param {unknown} input
 * @returns {string}
 */
export function slugify(input) {
  return String(input)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/g, '') || 'submission';
}

// ---------------------------------------------------------------------------
// Serialisation. A tiny YAML emitter is enough: keys are ours, strings are
// written as JSON strings (valid YAML double-quoted scalars), and only the
// shapes the content schemas use (scalars, lists, objects) are supported.

/**
 * @param {unknown} value
 * @returns {string}
 */
function scalar(value) {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  throw new TypeError(`Unsupported YAML scalar: ${typeof value}`);
}

/**
 * @param {unknown[] | Record<string, unknown>} value
 * @param {number} [indent]
 * @returns {string[]}
 */
export function yamlLines(value, indent = 0) {
  const pad = '  '.repeat(indent);
  /** @type {string[]} */
  const lines = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (isPlainObject(item)) {
        // An object with no fields to write is `{}`.
        const [first = '{}', ...rest] = yamlLines(item, indent + 1);
        lines.push(`${pad}- ${first.trimStart()}`, ...rest);
      } else if (Array.isArray(item)) {
        throw new TypeError('Nested lists are not supported');
      } else {
        lines.push(`${pad}- ${scalar(item)}`);
      }
    }
    return lines;
  }
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined || item === null) continue;
    if (Array.isArray(item)) {
      if (item.length === 0) lines.push(`${pad}${key}: []`);
      else lines.push(`${pad}${key}:`, ...yamlLines(item, indent + 1));
    } else if (isPlainObject(item)) {
      lines.push(`${pad}${key}:`, ...yamlLines(item, indent + 1));
    } else {
      lines.push(`${pad}${key}: ${scalar(item)}`);
    }
  }
  return lines;
}

/**
 * @param {Record<string, unknown>} frontmatter
 * @param {string} [body]
 * @returns {string}
 */
export function renderMarkdown(frontmatter, body = '') {
  const trimmed = body.replace(/\r\n/g, '\n').trim();
  return `---\n${yamlLines(frontmatter).join('\n')}\n---\n${trimmed ? `\n${trimmed}\n` : ''}`;
}

/**
 * The front matter, body and photos of one kind's entry: everything about
 * the file that differs between kinds.
 * @param {ContentKind} kind
 * @param {SubmissionData} data
 * @param {{ slug: string, today: string }} entry
 * @returns {{ frontmatter: Record<string, unknown>, body: string | undefined, attachments?: Attachment[] }}
 */
function entryFor(kind, data, { slug, today }) {
  switch (kind) {
    case 'guide':
      return {
        frontmatter: {
          title: data.title,
          description: data.description,
          difficulty: data.difficulty,
          category: data.category,
          order: 999,
          prerequisites: data.prerequisites ?? [],
          lastUpdated: today,
          author: data.author,
        },
        body: textOf(data.content),
      };
    case 'meetup':
      return {
        frontmatter: {
          title: data.title,
          date: data.date,
          endDate: data.endDate,
          location: data.location,
          address: data.address,
          description: data.description,
          featured: false,
          rsvpLink: data.rsvpLink,
          coordinates: data.coordinates,
          maxAttendees: data.maxAttendees,
        },
        body: textOf(data.content) ?? textOf(data.description),
      };
    case 'resource':
      return {
        frontmatter: {
          title: data.title,
          description: data.description,
          category: data.category,
          order: 999,
          featured: false,
          links: data.links ?? [],
          priceRange: data.priceRange,
          pros: data.pros ?? [],
          cons: data.cons ?? [],
          image: data.image,
        },
        body: textOf(data.content) ?? textOf(data.description),
      };
    case 'build': {
      // Photos sit flat in the collection's media folder, named after the
      // entry, and are referenced relative to the entry file: the shape the
      // CMS writes for its own uploads (see `builds` in public/admin/config.yml)
      // and the one Astro's image() schema helper resolves.
      const photos = photosOf(data.photos).map((photo, index) => ({
        name: `${slug}-${index + 1}.${photo.ext}`,
        alt: photo.alt ?? `${data.title}, photo ${index + 1}`,
        bytes: photo.bytes,
      }));
      return {
        frontmatter: {
          title: data.title,
          builder: data.builder,
          description: data.description,
          date: today,
          featured: false,
          photos: photos.map((photo) => ({ image: `../../assets/builds/${photo.name}`, alt: photo.alt })),
          hardware: textsOf(data.hardware).map((name) => ({ name })),
          area: data.area,
          nodeName: data.nodeName,
          mapLink: data.mapLink,
        },
        body: textOf(data.content),
        attachments: photos.map((photo) => ({ path: `src/assets/builds/${photo.name}`, bytes: photo.bytes })),
      };
    }
    default: {
      /** @type {never} */
      const unhandled = kind;
      throw new Error(`Unknown content kind ${unhandled}`);
    }
  }
}

/**
 * Build the repository file for a validated submission. The entry goes in
 * its kind's collection (SPECS[kind].collection).
 * `today` is an ISO date (YYYY-MM-DD) injected by the caller for testability.
 * @param {ContentKind} kind
 * @param {SubmissionData} data
 * @param {{ slug: string, today: string }} entry
 * @returns {ContentFile}
 */
export function buildFile(kind, data, { slug, today }) {
  const { frontmatter, body, attachments = [] } = entryFor(kind, data, { slug, today });
  return {
    path: `src/content/${SPECS[kind].collection}/${slug}.md`,
    title: textOf(data.title),
    content: renderMarkdown(frontmatter, body),
    attachments,
  };
}
