// Pure helpers for the submissions service: payload validation, slugs, and
// serialising an accepted submission into the content file the Astro
// collections expect. No I/O here so it can be unit tested directly.

import { SITE_TIME_ZONE, zonedDateTime, inTimeZone } from './time-zone.mjs';
import net from 'node:net';
import { sanitizeImage } from './images.mjs';

export { SITE_TIME_ZONE, zonedDate, zonedDateTime, inTimeZone, zoneOffsetMinutes } from './time-zone.mjs';

const SLUG_MAX = 60;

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

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// Field specs. Each kind lists the fields the public form sends; anything not
// listed is dropped, so a submitter cannot smuggle extra front matter in.

const URL_RE = /^https?:\/\/[^\s]+$/i;
// Deliberately narrower than RFC 5322: no brackets, parentheses, quotes or
// angle brackets, so an "address" cannot carry markdown into a notification.
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
// Control characters (tab, LF and CR aside) and the Unicode bidirectional
// overrides and isolates. Nobody types these on purpose; they can reorder
// what a reviewer sees or break the YAML parse in CI.
const UNSAFE_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const cleanText = (value) => String(value).replace(UNSAFE_CHARS_RE, '');
// A raw HTML tag or comment in a markdown body. Astro renders these as HTML.
// Fenced and inline code is literal text, and `<https://…>` or `<a@b.example>`
// are autolinks, not tags: the tag name must be followed by a space, a slash
// or the closing bracket.
const HTML_RE = /<!--|<\/?[A-Za-z][A-Za-z0-9-]*(\s[^>]*)?\/?>/;
const CODE_RE = /^(`{3,}|~{3,})[^\n]*\n[\s\S]*?(\n\1[^\n]*|$)|(`+)[^`][\s\S]*?\3/gm;
const hasRawHtml = (markdown) => HTML_RE.test(markdown.replace(CODE_RE, ''));
// A copy without the `g` flag: `test` on a global regex keeps state.
const UNSAFE_CHAR_RE = new RegExp(UNSAFE_CHARS_RE.source);
const webUrl = (value) => URL_RE.test(value) && !UNSAFE_CHAR_RE.test(value);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/;

const formatBytes = (bytes) => (bytes >= 1024 * 1024 ? `${+(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} kB`);

const string = (max = 200, extra = {}) => ({ type: 'string', max, ...extra });
const text = (max = 20000, extra = {}) => ({ type: 'string', max, ...extra });
const number = (min, max, extra = {}) => ({ type: 'number', min, max, ...extra });
const oneOf = (values, extra = {}) => ({ type: 'enum', values, ...extra });
const stringList = (maxItems = 20, maxLen = 200, extra = {}) => ({ type: 'stringList', maxItems, maxLen, ...extra });

export const SPECS = {
  guide: {
    label: 'Guide',
    collection: 'guides',
    fields: {
      title: string(120, { required: true }),
      description: text(500, { required: true }),
      content: text(60000, { required: true }),
      category: oneOf(['getting-started', 'hardware', 'software', 'network', 'troubleshooting'], { required: true }),
      difficulty: oneOf(['beginner', 'intermediate', 'advanced'], { required: true }),
      author: string(80),
      prerequisites: stringList(10, 200),
      submitterEmail: { type: 'email', required: true },
    },
  },
  meetup: {
    label: 'Meetup',
    collection: 'meetups',
    fields: {
      title: string(120, { required: true }),
      description: text(1000, { required: true }),
      content: text(20000),
      date: { type: 'datetime', timeZone: SITE_TIME_ZONE, required: true },
      endDate: { type: 'datetime', timeZone: SITE_TIME_ZONE },
      location: string(160, { required: true }),
      address: string(200),
      coordinates: { type: 'coords' },
      rsvpLink: { type: 'url' },
      maxAttendees: number(1, 100000, { integer: true }),
      submitterEmail: { type: 'email', required: true },
    },
  },
  resource: {
    label: 'Resource',
    collection: 'resources',
    fields: {
      title: string(120, { required: true }),
      description: text(1000, { required: true }),
      content: text(20000),
      category: oneOf(['devices', 'accessories', 'software', 'firmware', 'community'], { required: true }),
      priceRange: string(40),
      links: { type: 'links', maxItems: 10 },
      pros: stringList(15, 200),
      cons: stringList(15, 200),
      image: { type: 'url' },
      submitterEmail: { type: 'email', required: true },
    },
  },
  // A member's build for the gallery at /builds/. The only kind that carries
  // files: photos arrive base64-encoded in the JSON body and are committed
  // next to the entry, stripped of metadata (see images.mjs).
  build: {
    label: 'Build',
    collection: 'builds',
    // 6 photos x 1.5 MB, base64-encoded (x 4/3), plus the text fields. Keep in
    // step with client_max_body_size for /api/submit/build in nginx.conf.
    maxBodyBytes: 13 * 1024 * 1024,
    fields: {
      title: string(120, { required: true }),
      builder: string(80, { required: true }),
      description: text(500, { required: true }),
      content: text(20000),
      photos: { type: 'photos', minItems: 1, maxItems: 6, maxBytes: 1.5 * 1024 * 1024, maxDimension: 4096, maxAlt: 160, required: true },
      hardware: stringList(20, 120),
      area: string(120),
      nodeName: string(80),
      mapLink: { type: 'url' },
      submitterEmail: { type: 'email', required: true },
    },
  },
  // An offer to host a relay node, from the form on /relay-sites/. Contact
  // only: it describes a private person's or organisation's property, so it
  // is forwarded to the moderators' Discord channel and never written to the
  // (public) repository. The form asks for a neighborhood, not an address.
  host: {
    label: 'Relay host offer',
    contactOnly: true,
    fields: {
      name: string(80, { required: true }),
      organization: string(120),
      siteType: oneOf(['business', 'church', 'school', 'home', 'tower', 'other'], { required: true }),
      area: string(120, { required: true }),
      height: string(120),
      power: oneOf(['outlet', 'none', 'unsure']),
      // Capped so it fits one Discord embed field (1024) even after escaping
      // a little markdown; Discord is the only copy of an offer.
      notes: text(1000),
      phone: string(40),
      submitterEmail: { type: 'email', required: true },
    },
    // Order and headings of the Discord notice.
    contactLabels: {
      name: 'Name',
      organization: 'Organization',
      siteType: 'Kind of site',
      area: 'Neighborhood',
      height: 'Height',
      power: 'Power at the site',
      notes: 'Notes',
      submitterEmail: 'Email',
      phone: 'Phone',
    },
  },
};

// Kinds that become a content file and a pull request.
export const KINDS = Object.keys(SPECS).filter((kind) => SPECS[kind].collection);
// Kinds that are only forwarded to the moderators; nothing is published.
/**
 * Name of the form's trap field (SubmissionForm.astro renders it off-screen).
 * People never see it; a bot that fills every input does. Deliberately not a
 * word a browser or password manager would autofill: the field used to be
 * called `website`, which they can, and a filled trap is dropped unseen.
 */
export const HONEYPOT_FIELD = 'extra_details';

/** True when the payload filled the trap field. */
export function trippedHoneypot(payload) {
  const value = isPlainObject(payload) ? payload[HONEYPOT_FIELD] : undefined;
  return typeof value === 'string' && value.trim() !== '';
}

export const CONTACT_KINDS = Object.keys(SPECS).filter((kind) => SPECS[kind].contactOnly);

// Sveltia CMS lists a pull request in its Workflow view only when the head
// branch is `cms/<collection>/<slug>`, with the slug equal to the file name,
// and the PR carries a `<cms_label_prefix><status>` label. Keep these in step
// with `cms_label_prefix` in public/admin/config.yml.
export const CMS_LABEL_PREFIX = 'cms/';
export const SUBMISSION_STATUS = 'pending_review';

export function workflowBranch(kind, slug) {
  return `cms/${SPECS[kind].collection}/${slug}`;
}

export function pullRequestLabels(kind) {
  return [`${CMS_LABEL_PREFIX}${SUBMISSION_STATUS}`, 'submission', kind];
}

function checkField(name, spec, raw, errors, notes) {
  if (raw === undefined || raw === null || raw === '') {
    if (spec.required) errors.push(`${name} is required`);
    return undefined;
  }
  switch (spec.type) {
    case 'string': {
      if (typeof raw !== 'string') return void errors.push(`${name} must be text`);
      const value = cleanText(raw).trim();
      if (!value) {
        if (spec.required) errors.push(`${name} is required`);
        return undefined;
      }
      if (value.length > spec.max) return void errors.push(`${name} is longer than ${spec.max} characters`);
      return value;
    }
    case 'number': {
      const value = typeof raw === 'number' ? raw : Number(raw);
      if (!Number.isFinite(value)) return void errors.push(`${name} must be a number`);
      if (spec.integer && !Number.isInteger(value)) return void errors.push(`${name} must be a whole number`);
      if (value < spec.min || value > spec.max) return void errors.push(`${name} must be between ${spec.min} and ${spec.max}`);
      return value;
    }
    case 'enum':
      if (!spec.values.includes(raw)) return void errors.push(`${name} must be one of ${spec.values.join(', ')}`);
      return raw;
    case 'email':
      if (typeof raw !== 'string' || raw.length > 254 || !EMAIL_RE.test(raw.trim())) return void errors.push(`${name} must be an email address`);
      return raw.trim();
    case 'url':
      if (typeof raw !== 'string' || raw.length > 2000 || !webUrl(raw.trim())) return void errors.push(`${name} must be an http(s) URL`);
      return raw.trim();
    case 'datetime': {
      if (typeof raw !== 'string') return void errors.push(`${name} must be an ISO 8601 date or date-time`);
      if (!spec.timeZone) {
        if (!(DATETIME_RE.test(raw) || DATE_RE.test(raw)) || Number.isNaN(Date.parse(raw))) {
          return void errors.push(`${name} must be an ISO 8601 date or date-time`);
        }
        return raw;
      }
      // Zone-less values are pinned to the zone; values with Z or an offset
      // are rewritten as the same instant in it, so every stored time reads
      // as the zone's wall clock.
      const zoned = zonedDateTime(raw, spec.timeZone) ?? inTimeZone(raw, spec.timeZone);
      if (!zoned) return void errors.push(`${name} must be a real ISO 8601 date or date-time`);
      if (zoned.note) notes.push(`${name}: ${zoned.note}`);
      return zoned.value;
    }
    case 'coords': {
      if (!isPlainObject(raw)) return void errors.push(`${name} must be an object with lat and lng`);
      const lat = Number(raw.lat);
      const lng = Number(raw.lng);
      if (raw.lat === undefined && raw.lng === undefined) {
        if (spec.required) errors.push(`${name} is required`);
        return undefined;
      }
      if (!Number.isFinite(lat) || lat < -90 || lat > 90) errors.push(`${name}.lat must be between -90 and 90`);
      if (!Number.isFinite(lng) || lng < -180 || lng > 180) errors.push(`${name}.lng must be between -180 and 180`);
      return { lat, lng };
    }
    case 'stringList': {
      const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/\r?\n|,/) : null;
      if (!list) return void errors.push(`${name} must be a list`);
      const cleaned = list.map((item) => cleanText(item).trim()).filter(Boolean);
      if (cleaned.length > spec.maxItems) return void errors.push(`${name} may have at most ${spec.maxItems} items`);
      if (cleaned.some((item) => item.length > spec.maxLen)) return void errors.push(`${name} items must be at most ${spec.maxLen} characters`);
      return cleaned;
    }
    case 'links': {
      if (!Array.isArray(raw)) return void errors.push(`${name} must be a list`);
      if (raw.length > spec.maxItems) return void errors.push(`${name} may have at most ${spec.maxItems} links`);
      const links = [];
      for (const [index, item] of raw.entries()) {
        if (!isPlainObject(item)) {
          errors.push(`${name}[${index}] must be an object`);
          continue;
        }
        const label = typeof item.label === 'string' ? cleanText(item.label).trim() : '';
        const url = typeof item.url === 'string' ? item.url.trim() : '';
        if (!label || label.length > 80) errors.push(`${name}[${index}].label is required (max 80 characters)`);
        if (!webUrl(url) || url.length > 2000) errors.push(`${name}[${index}].url must be an http(s) URL`);
        const link = { label, url };
        if (item.type !== undefined && item.type !== '') {
          if (!['purchase', 'docs', 'download', 'community'].includes(item.type)) errors.push(`${name}[${index}].type is invalid`);
          else link.type = item.type;
        }
        links.push(link);
      }
      return links;
    }
    case 'photos': {
      if (!Array.isArray(raw)) return void errors.push(`${name} must be a list`);
      if (raw.length < spec.minItems) return void errors.push(`${name} needs at least ${spec.minItems}`);
      if (raw.length > spec.maxItems) return void errors.push(`${name} may have at most ${spec.maxItems}`);
      const photos = [];
      for (const [index, item] of raw.entries()) {
        const label = `photo ${index + 1}`;
        const encoded = isPlainObject(item) ? item.data : undefined;
        if (typeof encoded !== 'string' || !encoded) {
          errors.push(`${label} is missing its image data`);
          continue;
        }
        // Checked on the encoded length so an oversized photo is never decoded.
        if (encoded.length > Math.ceil(spec.maxBytes / 3) * 4) {
          errors.push(`${label} is larger than ${formatBytes(spec.maxBytes)}`);
          continue;
        }
        if (!BASE64_RE.test(encoded)) {
          errors.push(`${label} is not valid base64`);
          continue;
        }
        const alt = typeof item.alt === 'string' ? cleanText(item.alt).replace(/\s+/g, ' ').trim() : '';
        if (alt.length > spec.maxAlt) {
          errors.push(`${label} description is longer than ${spec.maxAlt} characters`);
          continue;
        }
        let image;
        try {
          image = sanitizeImage(Buffer.from(encoded, 'base64'));
        } catch (error) {
          errors.push(`${label} ${error.message}`);
          continue;
        }
        if (image.width > spec.maxDimension || image.height > spec.maxDimension) {
          errors.push(`${label} is larger than ${spec.maxDimension} pixels on a side`);
          continue;
        }
        photos.push({ ...image, ...(alt ? { alt } : {}) });
      }
      return photos;
    }
    default:
      throw new Error(`Unknown field type ${spec.type}`);
  }
}

/**
 * Validate a raw JSON payload for `kind`. Returns `{ ok, errors, notes, data }`
 * where `data` contains only the recognised, normalised fields and `notes`
 * lists adjustments a reviewer should know about (DST edge cases).
 */
export function validate(kind, payload) {
  const spec = SPECS[kind];
  if (!spec) return { ok: false, errors: [`unknown submission kind: ${kind}`], notes: [], data: null };
  if (!isPlainObject(payload)) return { ok: false, errors: ['body must be a JSON object'], notes: [], data: null };
  const errors = [];
  const notes = [];
  const data = {};
  for (const [name, fieldSpec] of Object.entries(spec.fields)) {
    const value = checkField(name, fieldSpec, payload[name], errors, notes);
    if (value !== undefined) data[name] = value;
  }
  if (typeof data.content === 'string' && hasRawHtml(data.content)) {
    notes.push('content: contains raw HTML, which the site renders as written. Remove anything that is not plainly harmless (`<meta>`, `<style>`, `<iframe>`, remote images) before merging.');
  }
  return { ok: errors.length === 0, errors, notes, data: errors.length === 0 ? data : null };
}

// ---------------------------------------------------------------------------
// Serialisation. A tiny YAML emitter is enough: keys are ours, strings are
// written as JSON strings (valid YAML double-quoted scalars), and only the
// shapes the content schemas use (scalars, lists, objects) are supported.

function scalar(value) {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  throw new TypeError(`Unsupported YAML scalar: ${typeof value}`);
}

export function yamlLines(value, indent = 0) {
  const pad = '  '.repeat(indent);
  const lines = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (isPlainObject(item)) {
        const inner = yamlLines(item, indent + 1);
        lines.push(`${pad}- ${inner[0].trimStart()}`, ...inner.slice(1));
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

export function renderMarkdown(frontmatter, body = '') {
  const trimmed = body.replace(/\r\n/g, '\n').trim();
  return `---\n${yamlLines(frontmatter).join('\n')}\n---\n${trimmed ? `\n${trimmed}\n` : ''}`;
}

/**
 * Build the repository file for a validated submission.
 * `today` is an ISO date (YYYY-MM-DD) injected by the caller for testability.
 */
export function buildFile(kind, data, { slug, today }) {
  switch (kind) {
    case 'guide':
      return {
        path: `src/content/guides/${slug}.md`,
        title: data.title,
        content: renderMarkdown(
          {
            title: data.title,
            description: data.description,
            difficulty: data.difficulty,
            category: data.category,
            order: 999,
            prerequisites: data.prerequisites ?? [],
            lastUpdated: today,
            author: data.author,
          },
          data.content
        ),
      };
    case 'meetup':
      return {
        path: `src/content/meetups/${slug}.md`,
        title: data.title,
        content: renderMarkdown(
          {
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
          data.content ?? data.description
        ),
      };
    case 'resource':
      return {
        path: `src/content/resources/${slug}.md`,
        title: data.title,
        content: renderMarkdown(
          {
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
          data.content ?? data.description
        ),
      };
    case 'build': {
      // Photos sit flat in the collection's media folder, named after the
      // entry, and are referenced relative to the entry file: the shape the
      // CMS writes for its own uploads (see `builds` in public/admin/config.yml)
      // and the one Astro's image() schema helper resolves.
      const photos = (data.photos ?? []).map((photo, index) => ({
        name: `${slug}-${index + 1}.${photo.ext}`,
        alt: photo.alt ?? `${data.title}, photo ${index + 1}`,
        bytes: photo.bytes,
      }));
      return {
        path: `src/content/builds/${slug}.md`,
        title: data.title,
        content: renderMarkdown(
          {
            title: data.title,
            builder: data.builder,
            description: data.description,
            date: today,
            featured: false,
            photos: photos.map((photo) => ({ image: `../../assets/builds/${photo.name}`, alt: photo.alt })),
            hardware: (data.hardware ?? []).map((name) => ({ name })),
            area: data.area,
            nodeName: data.nodeName,
            mapLink: data.mapLink,
          },
          data.content
        ),
        attachments: photos.map((photo) => ({ path: `src/assets/builds/${photo.name}`, bytes: photo.bytes })),
      };
    }
    default:
      throw new Error(`Unknown submission kind ${kind}`);
  }
}

/** Human-readable summary rows for the pull request body. */
// Interpret a Cloudflare Turnstile siteverify response. `success` alone is
// not enough: the token must have been minted for this site's hostname and
// for the expected form action, otherwise a token harvested on another page
// (or another site sharing the key) could be replayed here.
// https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
export function turnstileVerdict(result, { hostname, action }) {
  if (!isPlainObject(result) || result.success !== true) {
    const codes = Array.isArray(result?.['error-codes']) ? result['error-codes'] : [];
    return { ok: false, reason: codes.length ? `siteverify: ${codes.join(', ')}` : 'siteverify: not successful' };
  }
  if (hostname && result.hostname !== hostname) {
    return { ok: false, reason: `hostname mismatch: token for ${result.hostname ?? '(none)'}, expected ${hostname}` };
  }
  if (action && result.action !== action) {
    return { ok: false, reason: `action mismatch: token for ${result.action ?? '(none)'}, expected ${action}` };
  }
  return { ok: true };
}

// Discord caps an embed field value at 1024 characters and a title at 256.
const DISCORD_FIELD_MAX = 1024;

/**
 * Build the Discord webhook body for a contact-only submission. Everything the
 * submitter typed goes to the private channel and nowhere else.
 */
// Embed field values render Discord markdown. Escape it so submitter text
// shows as typed and cannot pose as a masked link ("[Verify](https://evil)").
function discordText(value, max = DISCORD_FIELD_MAX) {
  const escaped = String(value).replace(/[\\`*_~|[\]()<>]/g, '\\$&');
  if (escaped.length <= max) return escaped;
  // Do not end on half an escape or half a surrogate pair.
  return `${escaped.slice(0, max - 1).replace(/(\\|[\uD800-\uDBFF])$/, '')}…`;
}

/**
 * Build the Discord webhook body announcing a content submission's pull
 * request. The title and email are the submitter's text, so they are escaped
 * and can never mention anyone.
 */
export function submissionNotice({ kind, title, email, prUrl, labelled }) {
  const prefix = `New ${SPECS[kind].label.toLowerCase()} submission: `;
  return {
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: `${prefix}${discordText(title, 256 - prefix.length)}`,
        url: prUrl,
        fields: [
          { name: 'Pull request', value: prUrl },
          { name: 'Submitter email', value: discordText(email) },
          ...(labelled
            ? []
            : [{ name: 'Not in the CMS', value: `Labelling failed. Add the \`${pullRequestLabels(kind)[0]}\` label on GitHub to show it under In review.` }]),
        ],
      },
    ],
  };
}

/**
 * `suspect` marks an offer that tripped the honeypot. Unlike content
 * submissions it is still delivered, flagged, because nothing else records it.
 */
export function contactNotice(kind, data, { suspect = false } = {}) {
  const spec = SPECS[kind];
  if (!spec?.contactOnly) throw new Error(`${kind} is not a contact-only kind`);
  const fields = Object.entries(spec.contactLabels)
    .filter(([key]) => data[key] !== undefined)
    .map(([key, name]) => ({ name, value: discordText(data[key]) }));
  const title = `${suspect ? 'Possible spam - ' : ''}${spec.label}: ${discordText(data.area ?? data.name)}`;
  return {
    // Submitter text must never ping anyone in the moderators' channel.
    allowed_mentions: { parse: [] },
    embeds: [{ title: title.slice(0, 256), fields }],
  };
}

// Submitter text goes into the pull request as an inline code span, so GitHub
// renders it literally: no @mentions, no issue references or closing
// keywords, no masked links. The fence is one backtick longer than any run in
// the text, and pipes are escaped for the table cell.
function codeSpan(value) {
  const text = String(value).replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${text.replace(/\|/g, '\\|')}${pad}${fence}`;
}

export function summarise(_kind, data) {
  const rows = [];
  for (const [key, value] of Object.entries(data)) {
    if (key === 'submitterEmail' || key === 'content') continue;
    if (key === 'photos') {
      const list = value.map((photo) => `${photo.type} ${photo.width}x${photo.height}, ${formatBytes(photo.bytes.length)}`).join('; ');
      rows.push([key, `${value.length} (${list}), metadata stripped`]);
      continue;
    }
    const text = Array.isArray(value)
      ? value.map((v) => (isPlainObject(v) ? `${v.label} <${v.url}>` : String(v))).join(', ')
      : isPlainObject(value)
        ? Object.entries(value).map(([k, v]) => `${k}=${v}`).join(', ')
        : String(value);
    const shown = text.length > 300 ? `${text.slice(0, 299).replace(/[\uD800-\uDBFF]$/, '')}…` : text;
    rows.push([key, codeSpan(shown)]);
  }
  return rows;
}

export function pullRequestBody(kind, data, { path, hasContact, notes = [] }) {
  const rows = summarise(kind, data)
    .map(([key, value]) => `| ${key} | ${value} |`)
    .join('\n');
  return [
    `## ${SPECS[kind].label} submission`,
    '',
    'Submitted through the public form on chsmesh.org. Review the file below, edit it here or under **In review** in the CMS Workflow view, and merge or publish from the CMS to make it live.',
    '',
    `File: \`${path}\``,
    '',
    '| Field | Value |',
    '| --- | --- |',
    rows,
    '',
    ...(notes.length ? ['### Needs a look', '', ...notes.map((note) => `- ${note}`), ''] : []),
    '### Review checklist',
    '',
    '- [ ] Content is accurate, appropriate, and not a duplicate',
    '- [ ] Links resolve and point where they claim to',
    '- [ ] The body has no raw HTML beyond plain formatting',
    kind === 'meetup'
      ? `- [ ] Date and time are right. The form asks for Charleston time; the service stored it as ${SITE_TIME_ZONE} time with that date's UTC offset`
      : null,
    ...(kind === 'build'
      ? [
          "- [ ] Photos are the submitter's own and show the build",
          '- [ ] No photo gives away a private address: house numbers, street signs, licence plates, a recognisable view of a home',
          '- [ ] Nobody identifiable appears who has not plainly agreed to',
          '- [ ] The area, if given, is a neighborhood and not an address',
        ]
      : []),
    '- [ ] `npm run check` passes on this branch (CI runs it)',
    '',
    hasContact
      ? "Submitter contact details were posted to the moderators' channel and are deliberately not recorded here."
      : 'Submitter contact details were not forwarded (no DISCORD_WEBHOOK_URL configured); check the service logs.',
    '',
    '🤖 Opened automatically by the chsmesh.org submissions service.',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

// ---------------------------------------------------------------------------
// Request plumbing kept here, free of I/O, so it can be unit tested.

/**
 * Parse the request line's target. Returns `{ url, path }`, or null when the
 * target is not a plain absolute path: unparseable, protocol-relative, or
 * carrying dot segments or doubled slashes. nginx matches locations (and
 * counts rate limits) on the normalised path, so the service refuses anything
 * whose raw and normalised paths differ rather than guess what was meant.
 */
export function parseRequestTarget(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('/') || rawUrl.startsWith('//')) return null;
  let url;
  try {
    url = new URL(rawUrl, 'http://localhost');
  } catch {
    return null;
  }
  const rawPath = rawUrl.split(/[?#]/, 1)[0];
  if (url.host !== 'localhost' || url.pathname !== rawPath || /\/\/|%2e|%2f|%5c|\\/i.test(rawPath)) return null;
  return { url, path: url.pathname.replace(/\/+$/, '') || '/' };
}

/**
 * The key a client is rate limited under. An IPv6 client controls its whole
 * /64, so the limit applies to the prefix; IPv4-mapped addresses count as the
 * IPv4 address they carry.
 */
export function rateLimitKey(ip) {
  const address = String(ip ?? '').split('%', 1)[0];
  if (!net.isIPv6(address)) return address || 'unknown';
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) return mapped[1];
  const [head, tail = ''] = address.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  // An embedded dotted quad at the end stands for two groups.
  const rightGroups = right.length + (right.at(-1)?.includes('.') ? 1 : 0);
  const groups = address.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - rightGroups)).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16)).join(':')}::/64`;
}

/**
 * Sliding-window limiter. `blocked` only looks, `hit` records: the caller
 * records a hit once a submission is accepted, so a typo in the form does not
 * cost a real visitor one of their attempts.
 */
export function createRateLimiter({ windowMs, max, maxKeys = 50_000, now = Date.now }) {
  const buckets = new Map();
  const live = (key) => (buckets.get(key) ?? []).filter((t) => now() - t < windowMs);
  function sweep() {
    for (const key of buckets.keys()) {
      const hits = live(key);
      if (hits.length) buckets.set(key, hits);
      else buckets.delete(key);
    }
  }
  return {
    blocked: (key) => live(key).length >= max,
    /**
     * Check and record in one step, with nothing awaited in between, so
     * simultaneous callers cannot all see room. Returns null when the key is
     * at its limit, otherwise a function that hands the slot back (once).
     */
    take(key) {
      if (live(key).length >= max) return null;
      const at = now();
      this.hit(key);
      let refunded = false;
      return () => {
        if (refunded) return;
        refunded = true;
        const hits = buckets.get(key) ?? [];
        const index = hits.lastIndexOf(at);
        if (index === -1) return;
        hits.splice(index, 1);
        if (hits.length) buckets.set(key, hits);
        else buckets.delete(key);
      };
    },
    hit(key) {
      if (!buckets.has(key) && buckets.size >= maxKeys) {
        sweep();
        // Still full of live keys: drop the oldest rather than grow.
        if (buckets.size >= maxKeys) buckets.delete(buckets.keys().next().value);
      }
      buckets.set(key, [...live(key), now()]);
    },
    sweep,
    get size() {
      return buckets.size;
    },
  };
}
