// Small value helpers shared by the submissions service's modules.

/** @import { Photo } from './validate.mjs' */

/**
 * An object that is not null and not an array (a JSON object, say).
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * A size for people: "1.5 MB" or "320 kB".
 * @param {number} bytes
 * @returns {string}
 */
export const formatBytes = (bytes) => (bytes >= 1024 * 1024 ? `${+(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} kB`);

/**
 * The message of a caught error, or the thrown value itself as text.
 * @param {unknown} error
 * @returns {string}
 */
export const errorMessage = (error) => (error instanceof Error ? error.message : String(error));

/**
 * Is `value` a checked photo? For code that reads a `photos` field out of
 * SubmissionData, where every field is a FieldValue.
 * @param {unknown} value
 * @returns {value is Photo}
 */
export const isPhoto = (value) => isPlainObject(value) && Buffer.isBuffer(value.bytes);

/**
 * `text` cut to at most `max` characters, ending in an ellipsis when it was
 * cut. The cut never ends on half a surrogate pair (half an emoji).
 * @param {string} text
 * @param {number} max
 * @returns {string}
 */
export function truncate(text, max) {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}
