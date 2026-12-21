// Small value helpers shared by the submissions service's modules.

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
 * The HTTP status an error carries (readJson's 413 and 400s, a failed GitHub
 * call's response status), if any.
 * @param {unknown} error
 * @returns {number | undefined}
 */
export const errorStatus = (error) => (isPlainObject(error) && typeof error.status === 'number' ? error.status : undefined);
