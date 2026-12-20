// Payload validation for the submissions service: checks a raw JSON payload
// against the kind's field spec (specs.mjs) and returns only the recognised,
// normalised fields. No I/O here so it can be unit tested directly.

import { zonedDateTime, inTimeZone } from './time-zone.mjs';
import { sanitizeImage } from './images.mjs';
import { SPECS } from './specs.mjs';
import { formatBytes, isPlainObject } from './util.mjs';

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

// Longest email address SMTP can carry (RFC 5321 path limit) and the longest
// URL accepted in any field; nothing legitimate comes near either.
const EMAIL_MAX_LENGTH = 254;
const URL_MAX_LENGTH = 2000;
const LINK_LABEL_MAX_LENGTH = 80;
const LINK_TYPES = ['purchase', 'docs', 'download', 'community'];

// One checker per field type. Each gets a value that is present (not
// undefined, null or ''), returns the normalised value, or pushes an error
// and returns undefined to leave the field out.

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

function checkNumber(name, spec, raw, errors) {
  const value = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(value)) return void errors.push(`${name} must be a number`);
  if (spec.integer && !Number.isInteger(value)) return void errors.push(`${name} must be a whole number`);
  if (value < spec.min || value > spec.max) return void errors.push(`${name} must be between ${spec.min} and ${spec.max}`);
  return value;
}

function checkEnum(name, spec, raw, errors) {
  if (!spec.values.includes(raw)) return void errors.push(`${name} must be one of ${spec.values.join(', ')}`);
  return raw;
}

function checkEmail(name, _spec, raw, errors) {
  if (typeof raw !== 'string' || raw.length > EMAIL_MAX_LENGTH || !EMAIL_RE.test(raw.trim())) return void errors.push(`${name} must be an email address`);
  return raw.trim();
}

function checkUrl(name, _spec, raw, errors) {
  if (typeof raw !== 'string' || raw.length > URL_MAX_LENGTH || !webUrl(raw.trim())) return void errors.push(`${name} must be an http(s) URL`);
  return raw.trim();
}

function checkDatetime(name, spec, raw, errors, notes) {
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

function checkCoords(name, spec, raw, errors) {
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

function checkStringList(name, spec, raw, errors) {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/\r?\n|,/) : null;
  if (!list) return void errors.push(`${name} must be a list`);
  const cleaned = list.map((item) => cleanText(item).trim()).filter(Boolean);
  if (cleaned.length > spec.maxItems) return void errors.push(`${name} may have at most ${spec.maxItems} items`);
  if (cleaned.some((item) => item.length > spec.maxLen)) return void errors.push(`${name} items must be at most ${spec.maxLen} characters`);
  return cleaned;
}

function checkLinks(name, spec, raw, errors) {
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
    if (!label || label.length > LINK_LABEL_MAX_LENGTH) errors.push(`${name}[${index}].label is required (max ${LINK_LABEL_MAX_LENGTH} characters)`);
    if (!webUrl(url) || url.length > URL_MAX_LENGTH) errors.push(`${name}[${index}].url must be an http(s) URL`);
    const link = { label, url };
    if (item.type !== undefined && item.type !== '') {
      if (!LINK_TYPES.includes(item.type)) errors.push(`${name}[${index}].type is invalid`);
      else link.type = item.type;
    }
    links.push(link);
  }
  return links;
}

// One photo of a `photos` field. Returns the sanitised image, or pushes an
// error and returns undefined.
function checkPhoto(item, index, spec, errors) {
  const label = `photo ${index + 1}`;
  const encoded = isPlainObject(item) ? item.data : undefined;
  if (typeof encoded !== 'string' || !encoded) return void errors.push(`${label} is missing its image data`);
  // Checked on the encoded length so an oversized photo is never decoded.
  if (encoded.length > Math.ceil(spec.maxBytes / 3) * 4) return void errors.push(`${label} is larger than ${formatBytes(spec.maxBytes)}`);
  if (!BASE64_RE.test(encoded)) return void errors.push(`${label} is not valid base64`);
  const alt = typeof item.alt === 'string' ? cleanText(item.alt).replace(/\s+/g, ' ').trim() : '';
  if (alt.length > spec.maxAlt) return void errors.push(`${label} description is longer than ${spec.maxAlt} characters`);
  let image;
  try {
    image = sanitizeImage(Buffer.from(encoded, 'base64'));
  } catch (error) {
    return void errors.push(`${label} ${error.message}`);
  }
  if (image.width > spec.maxDimension || image.height > spec.maxDimension) {
    return void errors.push(`${label} is larger than ${spec.maxDimension} pixels on a side`);
  }
  return { ...image, ...(alt ? { alt } : {}) };
}

function checkPhotos(name, spec, raw, errors) {
  if (!Array.isArray(raw)) return void errors.push(`${name} must be a list`);
  if (raw.length < spec.minItems) return void errors.push(`${name} needs at least ${spec.minItems}`);
  if (raw.length > spec.maxItems) return void errors.push(`${name} may have at most ${spec.maxItems}`);
  return raw.map((item, index) => checkPhoto(item, index, spec, errors)).filter((photo) => photo !== undefined);
}

const CHECKERS = {
  string: checkString,
  number: checkNumber,
  enum: checkEnum,
  email: checkEmail,
  url: checkUrl,
  datetime: checkDatetime,
  coords: checkCoords,
  stringList: checkStringList,
  links: checkLinks,
  photos: checkPhotos,
};

function checkField(name, spec, raw, errors, notes) {
  if (raw === undefined || raw === null || raw === '') {
    if (spec.required) errors.push(`${name} is required`);
    return undefined;
  }
  if (!Object.hasOwn(CHECKERS, spec.type)) throw new Error(`Unknown field type ${spec.type}`);
  return CHECKERS[spec.type](name, spec, raw, errors, notes);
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
