// HTTP plumbing shared by the service's route handlers: answering, reading a
// size-capped JSON body, the client address, and the outbound call timeout.

// How much of an oversized body is read and discarded after the 413 has been
// sent, before the connection is dropped.
const OVERSIZE_DRAIN_BYTES = 1024 * 1024;

// Outbound calls are abandoned after this long, so a stalled upstream cannot
// hold a request (and its body, up to 13 MB) in memory indefinitely. nginx
// gives a build submission 60 s in all.
export const UPSTREAM_TIMEOUT_MS = 15_000;

/** @import { IncomingMessage, ServerResponse } from 'node:http' */

/**
 * Answer with `body` as JSON. Never cached.
 * @param {ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 * @param {Record<string, string>} [headers]
 */
export function send(res, status, body, headers = {}) {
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
 * `{}`. Every rejection is an Error carrying a `status` and a message that is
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
      reject(Object.assign(new Error('payload too large'), { status: 413 }));
      if (size > maxBytes + OVERSIZE_DRAIN_BYTES) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(Object.assign(new Error('body is not valid JSON'), { status: 400 }));
      }
    });
    req.on('error', (error) => reject(Object.assign(new Error('request body could not be read', { cause: error }), { status: 400 })));
  });
}

/**
 * @param {IncomingMessage} req
 * @returns {string}
 */
export function clientIp(req) {
  // nginx sets X-Real-IP; fall back to the socket for direct local testing.
  const realIp = req.headers['x-real-ip'];
  return (typeof realIp === 'string' && realIp) || req.socket.remoteAddress || 'unknown';
}
