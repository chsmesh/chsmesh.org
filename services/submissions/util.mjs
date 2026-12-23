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
 * The hostname of readConfig()'s `siteOrigin`, or '' when it is unset.
 * server.mjs refuses to start with a SITE_ORIGIN that does not parse, so
 * this never throws for the service's own setting.
 * @param {string} siteOrigin
 * @returns {string}
 */
export const siteHostname = (siteOrigin) => (siteOrigin ? new URL(siteOrigin).hostname : '');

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

// How many causes errorDetail() follows: enough for fetch's chain (our
// wrapper, fetch's TypeError, the socket error), and a stop for a cycle.
const MAX_CAUSES = 5;

/**
 * A caught error's message followed by its cause chain, for the operator's
 * logs: fetch rejects with a bare "fetch failed" and keeps the reason
 * (ECONNREFUSED, ENOTFOUND, a TLS failure, a timeout) in `cause`. A cause
 * whose text is already at the end is not repeated (github.mjs puts the
 * fetch error's message into its own), and an error code is added when the
 * text does not mention it. Not for the client: use errorMessage() there.
 * @param {unknown} error
 * @returns {string}
 */
export function errorDetail(error) {
  let text = errorMessage(error);
  let cause = error instanceof Error ? error.cause : undefined;
  for (let depth = 0; cause !== undefined && cause !== null && depth < MAX_CAUSES; depth++) {
    const part = causeText(cause);
    if (part && !text.endsWith(part)) text += `: ${part}`;
    const code = cause instanceof Error && 'code' in cause && typeof cause.code === 'string' ? cause.code : '';
    if (code && !text.includes(code)) text += ` (${code})`;
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return text;
}

/**
 * One link of a cause chain as text. An AggregateError (a connection tried
 * on several addresses) often has no message of its own: its errors' are used.
 * @param {unknown} cause
 * @returns {string}
 */
function causeText(cause) {
  if (!(cause instanceof Error)) return String(cause);
  if (cause.message || !(cause instanceof AggregateError)) return cause.message;
  return cause.errors.map(errorMessage).filter(Boolean).join('; ');
}

/**
 * A call to GitHub or Discord that failed on their side or on the way there:
 * an error status, a network failure or timeout, or an answer that cannot be
 * used. submit.mjs answers these 502 (an outage); any other error from the
 * same code is a bug and goes on to server.mjs's logged 500.
 */
export class UpstreamError extends Error {
  /**
   * @param {string} message
   * @param {{ cause?: unknown }} [options]
   */
  constructor(message, options) {
    super(message, options);
    this.name = 'UpstreamError';
  }
}

/**
 * A caught error's stack (its message when it has none), or the thrown value
 * itself as text: for the last-resort handlers, where the operator needs to
 * know where it came from.
 * @param {unknown} error
 * @returns {string}
 */
export const errorStack = (error) => (error instanceof Error ? error.stack || error.message : String(error));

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
