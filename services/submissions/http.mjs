// HTTP plumbing shared by the service's route handlers: parsing the request
// target, answering, reading a size-capped JSON body, the client address, and
// the outbound call timeout.

// How much of an oversized body is read and discarded after the 413 has been
// sent, before the connection is dropped.
const OVERSIZE_DRAIN_BYTES = 1024 * 1024;

// Outbound calls are abandoned after this long, so a stalled upstream cannot
// hold a request (and its body, up to 13 MB) in memory indefinitely. nginx
// gives a build submission 60 s in all.
export const UPSTREAM_TIMEOUT_MS = 15_000;

/** @import { IncomingMessage, ServerResponse } from 'node:http' */

/**
 * Why a request body was refused: `status` (413 or 400) and a message that
 * are both meant for the client, unlike the status of a failed upstream call.
 */
export class RequestBodyError extends Error {
  /**
   * @param {string} message
   * @param {413 | 400} status
   * @param {ErrorOptions} [options]
   */
  constructor(message, status, options) {
    super(message, options);
    this.name = 'RequestBodyError';
    this.status = status;
  }
}

/**
 * Parse the request line's target. Returns `{ url, path }`, or null when the
 * target is not a plain absolute path: unparseable, protocol-relative, or
 * carrying dot segments or doubled slashes. nginx matches locations (and
 * counts rate limits) on the normalised path, so the service refuses anything
 * whose raw and normalised paths differ rather than guess what was meant.
 * Free of I/O, so it is unit tested directly.
 * @param {unknown} rawUrl
 * @returns {{ url: URL, path: string } | null}
 */
export function parseRequestTarget(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('/') || rawUrl.startsWith('//')) return null;
  let url;
  try {
    url = new URL(rawUrl, 'http://localhost');
  } catch {
    return null;
  }
  const [rawPath = ''] = rawUrl.split(/[?#]/, 1);
  if (url.host !== 'localhost' || url.pathname !== rawPath || /\/\/|%2e|%2f|%5c|\\/i.test(rawPath)) return null;
  return { url, path: url.pathname.replace(/\/+$/, '') || '/' };
}

/**
 * Answer with `body` as JSON. Never cached.
 * @param {ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 * @param {Record<string, string>} [headers]
 */
export function sendJson(res, status, body, headers = {}) {
  sendText(res, status, JSON.stringify(body), 'application/json; charset=utf-8', headers);
}

/**
 * Answer with `text` as `contentType` (an HTML page, a script). Never cached.
 * @param {ServerResponse} res
 * @param {number} status
 * @param {string} text
 * @param {string} contentType
 * @param {Record<string, string>} [headers]
 */
export function sendText(res, status, text, contentType, headers = {}) {
  res.writeHead(status, {
    'content-type': contentType,
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
    ...headers,
  });
  res.end(text);
}

/**
 * Read and parse a JSON request body of at most `maxBytes`. An empty body is
 * `{}`. Every rejection is a RequestBodyError, whose `status` and message are
 * safe to show the client: 413 (too large), 400 (not JSON), or 400 when the
 * request stream fails (a client that aborts mid-upload, a malformed chunked
 * body). The stream's own error is kept as `cause`, not put in the message.
 * @param {IncomingMessage} req
 * @param {number} maxBytes
 * @returns {Promise<unknown>}
 */
export function readJson(req, maxBytes) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    req.on('data', (/** @type {Buffer} */ chunk) => {
      size += chunk.length;
      if (size <= maxBytes) {
        chunks.push(chunk);
        return;
      }
      // Over the limit: keep nothing, and answer now. The rest of the body
      // is read and thrown away rather than the socket destroyed, because a
      // connection closed with the upload still arriving is reset, and the
      // client then sees a dropped connection instead of the 413. A sender
      // that carries on regardless is cut off.
      chunks.length = 0;
      reject(new RequestBodyError('payload too large', 413));
      if (size > maxBytes + OVERSIZE_DRAIN_BYTES) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(new RequestBodyError('body is not valid JSON', 400));
      }
    });
    req.on('error', (error) => reject(new RequestBodyError('request body could not be read', 400, { cause: error })));
  });
}

/**
 * The client's address: the X-Real-IP nginx sets, or the socket's for direct
 * local testing.
 * @param {IncomingMessage} req
 * @returns {string}
 */
export function clientIp(req) {
  const realIp = req.headers['x-real-ip'];
  return (typeof realIp === 'string' && realIp) || req.socket.remoteAddress || 'unknown';
}
