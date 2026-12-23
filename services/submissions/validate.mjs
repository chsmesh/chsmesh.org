// Payload validation for the submissions service: checks a raw JSON payload
// against the kind's field spec (specs.mjs) and returns only the recognised,
// normalised fields. No I/O here so it can be unit tested directly.

import { zonedDateTime, inTimeZone } from './time-zone.mjs';
import { ImageError, sanitizeImage } from './images.mjs';
import { SPECS } from './specs.mjs';
import { formatBytes, isPlainObject } from './util.mjs';

/** @import { Kind } from './specs.mjs' */
/**
 * @import { FieldSpec, StringField, NumberField, EnumField, DatetimeField, CoordsField,
 *   StringListField, LinksField, PhotosField } from './specs.mjs'
 */
/** @import { SanitizedImage } from './images.mjs' */

/**
 * A `coords` field: latitude and longitude in degrees.
 * @typedef {{ lat: number, lng: number }} Coords
 */

/**
 * What a link of a `links` field points to.
 * @typedef {'purchase' | 'docs' | 'download' | 'community'} LinkType
 */

/**
 * One entry of a `links` field.
 * @typedef {{ label: string, url: string, type?: LinkType }} LinkEntry
 */

/**
 * One photo of a `photos` field: the rebuilt image and its description.
 * @typedef {SanitizedImage & { alt?: string }} Photo
 */

/**
 * Is `value` a checked photo, with every field a Photo has? For code that
 * reads a `photos` field out of SubmissionData, where every field is a
 * FieldValue.
 * @param {unknown} value
 * @returns {value is Photo}
 */
export const isPhoto = (value) =>
  isPlainObject(value) &&
  Buffer.isBuffer(value.bytes) &&
  typeof value.type === 'string' &&
  typeof value.ext === 'string' &&
  typeof value.width === 'number' &&
  typeof value.height === 'number';

/**
 * A checked field's value. Its spec's type decides which: string, url,
 * email, enum and datetime fields hold a string, number fields a number,
 * stringList fields a string[], coords fields Coords, links fields
 * LinkEntry[] and photos fields Photo[].
 * @typedef {string | number | string[] | Coords | LinkEntry[] | Photo[]} FieldValue
 */

/**
 * The checked fields of a submission, by field name: only the fields its
 * kind's spec lists, and only those that were sent.
 * @typedef {Record<string, FieldValue>} SubmissionData
 */

/**
 * What validate() returns: the checked data, or why the payload was refused.
 * `notes` lists what a reviewer should look at either way.
 * @typedef {{ ok: true, errors: string[], notes: string[], data: SubmissionData }
 *   | { ok: false, errors: string[], notes: string[], data: null }} Validation
 */

const URL_RE = /^https?:\/\/[^\s]+$/i;
// Deliberately narrower than RFC 5322: no brackets, parentheses, quotes or
// angle brackets, so an "address" cannot carry markdown into a notification.
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
// Control characters (tab, LF and CR aside) and the Unicode bidirectional
// overrides and isolates. Nobody types these on purpose; they can reorder
// what a reviewer sees or break the YAML parse in CI.
const UNSAFE_CHARS_GLOBAL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
/** @param {unknown} value */
const cleanText = (value) => String(value).replace(UNSAFE_CHARS_GLOBAL_RE, '');
// A raw HTML tag or comment in a markdown body. Astro renders these as HTML.
// Fenced and inline code is literal text, and `<https://…>` or `<a@b.example>`
// are autolinks, not tags: the tag name must be followed by a space, a slash
// or the closing bracket.
const HTML_RE = /<!--|<\/?[A-Za-z][A-Za-z0-9-]*(\s[^>]*)?\/?>/;
const CODE_RE = /^(`{3,}|~{3,})[^\n]*\n[\s\S]*?(\n\1[^\n]*|$)|(`+)[^`][\s\S]*?\3/gm;
/** @param {string} markdown */
const hasRawHtml = (markdown) => HTML_RE.test(markdown.replace(CODE_RE, ''));
// A copy without the `g` flag, for test(): test() on a global regex keeps
// state between calls.
const UNSAFE_CHAR_TEST_RE = new RegExp(UNSAFE_CHARS_GLOBAL_RE.source);
/** @param {string} value */
const isWebUrl = (value) => URL_RE.test(value) && !UNSAFE_CHAR_TEST_RE.test(value);
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

// Longest email address SMTP can carry (RFC 5321 path limit) and the longest
// URL accepted in any field; nothing legitimate comes near either.
const EMAIL_MAX_LENGTH = 254;
const URL_MAX_LENGTH = 2000;
const LINK_LABEL_MAX_LENGTH = 80;
/** @type {readonly LinkType[]} */
const LINK_TYPES = ['purchase', 'docs', 'download', 'community'];
/**
 * @param {unknown} value
 * @returns {value is LinkType}
 */
const isLinkType = (value) => LINK_TYPES.some((type) => type === value);

/**
 * A number sent as a JSON number or as numeric text ("32.7765"). Anything
 * else is NaN, which every caller refuses: Number() alone would read null,
 * false, '' and [] as 0 and true as 1, and pin a meetup at 0,0.
 * @param {unknown} raw
 * @returns {number}
 */
const toNumber = (raw) => (typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN);

// One checker per field type. Each gets a value that is present (not
// undefined, null or ''), returns the normalised value, or pushes an error
// and returns undefined to leave the field out.

/**
 * @param {string} name
 * @param {StringField} spec
 * @param {unknown} raw
 * @param {string[]} errors
 * @returns {string | undefined}
 */
function checkString(name, spec, raw, errors) {
  if (typeof raw !== 'string') return void errors.push(`${name} must be text`);
  const value = cleanText(raw).trim();
  if (!value) {
    if (spec.required) errors.push(`${name} is required`);
    return undefined;
  }
  if (value.length > spec.max) return void errors.push(`${name} is longer than ${spec.max} characters`);
  return value;
}

/**
 * @param {string} name
 * @param {NumberField} spec
 * @param {unknown} raw
 * @param {string[]} errors
 * @returns {number | undefined}
 */
function checkNumber(name, spec, raw, errors) {
  const value = toNumber(raw);
  if (!Number.isFinite(value)) return void errors.push(`${name} must be a number`);
  if (spec.integer && !Number.isInteger(value)) return void errors.push(`${name} must be a whole number`);
  if (value < spec.min || value > spec.max) return void errors.push(`${name} must be between ${spec.min} and ${spec.max}`);
  return value;
}

/**
 * @param {string} name
 * @param {EnumField} spec
 * @param {unknown} raw
 * @param {string[]} errors
 * @returns {string | undefined}
 */
function checkEnum(name, spec, raw, errors) {
  if (typeof raw !== 'string' || !spec.values.includes(raw)) return void errors.push(`${name} must be one of ${spec.values.join(', ')}`);
  return raw;
}

/**
 * @param {string} name
 * @param {unknown} raw
 * @param {string[]} errors
 * @returns {string | undefined}
 */
function checkEmail(name, raw, errors) {
  if (typeof raw !== 'string' || raw.length > EMAIL_MAX_LENGTH || !EMAIL_RE.test(raw.trim())) return void errors.push(`${name} must be an email address`);
  return raw.trim();
}

/**
 * @param {string} name
 * @param {unknown} raw
 * @param {string[]} errors
 * @returns {string | undefined}
 */
function checkUrl(name, raw, errors) {
  if (typeof raw !== 'string' || raw.length > URL_MAX_LENGTH || !isWebUrl(raw.trim())) return void errors.push(`${name} must be an http(s) URL`);
  return raw.trim();
}

/**
 * @param {string} name
 * @param {DatetimeField} spec
 * @param {unknown} raw
 * @param {string[]} errors
 * @param {string[]} notes
 * @returns {string | undefined}
 */
function checkDatetime(name, spec, raw, errors, notes) {
  if (typeof raw !== 'string') return void errors.push(`${name} must be an ISO 8601 date or date-time`);
  // Zone-less values are pinned to the zone; values with Z or an offset
  // are rewritten as the same instant in it, so every stored time reads
  // as the zone's wall clock.
  const zoned = zonedDateTime(raw, spec.timeZone) ?? inTimeZone(raw, spec.timeZone);
  if (!zoned) return void errors.push(`${name} must be a real ISO 8601 date or date-time`);
  if (zoned.note) notes.push(`${name}: ${zoned.note}`);
  return zoned.value;
}

/**
 * @param {string} name
 * @param {CoordsField} spec
 * @param {unknown} raw
 * @param {string[]} errors
 * @returns {Coords | undefined}
 */
function checkCoords(name, spec, raw, errors) {
  if (!isPlainObject(raw)) return void errors.push(`${name} must be an object with lat and lng`);
  if (raw.lat === undefined && raw.lng === undefined) {
    if (spec.required) errors.push(`${name} is required`);
    return undefined;
  }
  const lat = toNumber(raw.lat);
  const lng = toNumber(raw.lng);
  // Both are checked, so a visitor hears about both at once.
  const latOk = Number.isFinite(lat) && lat >= -90 && lat <= 90;
  const lngOk = Number.isFinite(lng) && lng >= -180 && lng <= 180;
  if (!latOk) errors.push(`${name}.lat must be a number between -90 and 90`);
  if (!lngOk) errors.push(`${name}.lng must be a number between -180 and 180`);
  return latOk && lngOk ? { lat, lng } : undefined;
}

/**
 * @param {string} name
 * @param {StringListField} spec
 * @param {unknown} raw
 * @param {string[]} errors
 * @returns {string[] | undefined}
 */
function checkStringList(name, spec, raw, errors) {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/\r?\n|,/) : null;
  if (!list) return void errors.push(`${name} must be a list`);
  // Only text items: cleanText would turn null or {} into "null" or
  // "[object Object]" and commit that to the content file.
  if (list.some((item) => typeof item !== 'string')) return void errors.push(`${name} items must be text`);
  const cleaned = list.map((item) => cleanText(item).trim()).filter(Boolean);
  if (cleaned.length > spec.maxItems) return void errors.push(`${name} may have at most ${spec.maxItems} items`);
  if (cleaned.some((item) => item.length > spec.maxLen)) return void errors.push(`${name} items must be at most ${spec.maxLen} characters`);
  return cleaned;
}

/**
 * @param {string} name
 * @param {LinksField} spec
 * @param {unknown} raw
 * @param {string[]} errors
 * @returns {LinkEntry[] | undefined}
 */
function checkLinks(name, spec, raw, errors) {
  if (!Array.isArray(raw)) return void errors.push(`${name} must be a list`);
  if (raw.length > spec.maxItems) return void errors.push(`${name} may have at most ${spec.maxItems} links`);
  // Every link is checked, so a visitor hears about each bad one at once.
  const before = errors.length;
  /** @type {LinkEntry[]} */
  const links = [];
  for (const [index, item] of raw.entries()) {
    if (!isPlainObject(item)) {
      errors.push(`${name}[${index}] must be an object`);
      continue;
    }
    const label = typeof item.label === 'string' ? cleanText(item.label).trim() : '';
    const url = typeof item.url === 'string' ? item.url.trim() : '';
    if (!label || label.length > LINK_LABEL_MAX_LENGTH) errors.push(`${name}[${index}].label is required (max ${LINK_LABEL_MAX_LENGTH} characters)`);
    if (!isWebUrl(url) || url.length > URL_MAX_LENGTH) errors.push(`${name}[${index}].url must be an http(s) URL`);
    /** @type {LinkEntry} */
    const link = { label, url };
    if (item.type !== undefined && item.type !== '') {
      if (!isLinkType(item.type)) errors.push(`${name}[${index}].type is invalid`);
      else link.type = item.type;
    }
    links.push(link);
  }
  return errors.length > before ? undefined : links;
}

/**
 * One photo of a `photos` field. Returns the sanitised image, or pushes an
 * error and returns undefined.
 * @param {unknown} item
 * @param {number} index
 * @param {PhotosField} spec
 * @param {string[]} errors
 * @returns {Photo | undefined}
 */
function checkPhoto(item, index, spec, errors) {
  const label = `photo ${index + 1}`;
  /** @type {Record<string, unknown>} */
  const fields = isPlainObject(item) ? item : {};
  const encoded = fields.data;
  if (typeof encoded !== 'string' || !encoded) return void errors.push(`${label} is missing its image data`);
  // Checked on the encoded length so an oversized photo is never decoded.
  if (encoded.length > Math.ceil(spec.maxBytes / 3) * 4) return void errors.push(`${label} is larger than ${formatBytes(spec.maxBytes)}`);
  if (!BASE64_RE.test(encoded)) return void errors.push(`${label} is not valid base64`);
  const alt = typeof fields.alt === 'string' ? cleanText(fields.alt).replace(/\s+/g, ' ').trim() : '';
  if (alt.length > spec.maxAlt) return void errors.push(`${label} description is longer than ${spec.maxAlt} characters`);
  let image;
  try {
    image = sanitizeImage(Buffer.from(encoded, 'base64'));
  } catch (error) {
    // Only a refused image is the visitor's to fix. Anything else is a parser
    // bug: let server.mjs log it and answer 500 rather than show it as a 400.
    if (!(error instanceof ImageError)) throw error;
    return void errors.push(`${label} ${error.message}`);
  }
  if (image.width > spec.maxDimension || image.height > spec.maxDimension) {
    return void errors.push(`${label} is larger than ${spec.maxDimension} pixels on a side`);
  }
  return { ...image, ...(alt ? { alt } : {}) };
}

/**
 * @param {string} name
 * @param {PhotosField} spec
 * @param {unknown} raw
 * @param {string[]} errors
 * @returns {Photo[] | undefined}
 */
function checkPhotos(name, spec, raw, errors) {
  if (!Array.isArray(raw)) return void errors.push(`${name} must be a list`);
  if (raw.length < spec.minItems) return void errors.push(`${name} needs at least ${spec.minItems}`);
  if (raw.length > spec.maxItems) return void errors.push(`${name} may have at most ${spec.maxItems}`);
  const before = errors.length;
  const photos = raw.map((item, index) => checkPhoto(item, index, spec, errors)).filter((photo) => photo !== undefined);
  return errors.length > before ? undefined : photos;
}

/**
 * Check one field with the checker for its spec's type.
 * @param {string} name
 * @param {FieldSpec} spec
 * @param {unknown} raw
 * @param {string[]} errors
 * @param {string[]} notes
 * @returns {FieldValue | undefined}
 */
function checkField(name, spec, raw, errors, notes) {
  if (raw === undefined || raw === null || raw === '') {
    if (spec.required) errors.push(`${name} is required`);
    return undefined;
  }
  switch (spec.type) {
    case 'string':
      return checkString(name, spec, raw, errors);
    case 'number':
      return checkNumber(name, spec, raw, errors);
    case 'enum':
      return checkEnum(name, spec, raw, errors);
    case 'email':
      return checkEmail(name, raw, errors);
    case 'url':
      return checkUrl(name, raw, errors);
    case 'datetime':
      return checkDatetime(name, spec, raw, errors, notes);
    case 'coords':
      return checkCoords(name, spec, raw, errors);
    case 'stringList':
      return checkStringList(name, spec, raw, errors);
    case 'links':
      return checkLinks(name, spec, raw, errors);
    case 'photos':
      return checkPhotos(name, spec, raw, errors);
    default: {
      // A FieldSpec variant without a case here fails the type check.
      /** @type {never} */
      const unhandled = spec;
      throw new Error(`Unknown field type ${JSON.stringify(unhandled)}`);
    }
  }
}

/**
 * Validate a JSON object payload for `kind` (submit.mjs refuses a body that
 * is not an object first). Returns `{ ok, errors, notes, data }` where `data`
 * contains only the recognised, normalised fields and `notes` lists
 * adjustments a reviewer should know about (DST edge cases).
 * @param {Kind} kind
 * @param {Record<string, unknown>} payload
 * @returns {Validation}
 */
export function validate(kind, payload) {
  const spec = SPECS[kind];
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const notes = [];
  /** @type {SubmissionData} */
  const data = {};
  for (const [name, fieldSpec] of Object.entries(spec.fields)) {
    const value = checkField(name, fieldSpec, payload[name], errors, notes);
    if (value !== undefined) data[name] = value;
  }
  if (typeof data.content === 'string' && hasRawHtml(data.content)) {
    notes.push('content: contains raw HTML, which the site renders as written. Remove anything that is not plainly harmless (`<meta>`, `<style>`, `<iframe>`, remote images) before merging.');
  }
  if (errors.length) return { ok: false, errors, notes, data: null };
  return { ok: true, errors, notes, data };
}
