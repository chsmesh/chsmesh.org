// Helpers shared by the status tests: a settable clock, the captured
// envelopes in fixtures.json, upload topics and just enough protobuf encoding
// to build test payloads. Not a test file itself (no .test.mjs suffix).

import fs from 'node:fs';
import { decodeServiceEnvelope } from '../../services/status/mesh.mjs';

export const ROOT = 'msh/US/SC/LoCo';

/**
 * A clock stopped at `iso`, moved on with now.advance(ms).
 * @param {string} iso
 */
export function clockAt(iso) {
  let t = Date.parse(iso);
  const now = () => t;
  now.advance = (/** @type {number} */ ms) => (t += ms);
  return now;
}

export const fixtures = JSON.parse(fs.readFileSync(new URL('./fixtures.json', import.meta.url), 'utf8'));

/** The captured envelope `name` from fixtures.json, decoded. */
export const env = (/** @type {string} */ name) => decodeServiceEnvelope(Buffer.from(fixtures[name], 'hex'));

/** An upload topic under ROOT: channel first, then the uploading gateway. */
export const topic = (channel = 'LongFast', gw = '!3d506c26') => `${ROOT}/2/e/${channel}/${gw}`;

// Protobuf encoding, just enough to build test messages.
export const varint = (/** @type {number | bigint} */ n) => {
  const out = [];
  let v = BigInt.asUintN(64, BigInt(n));
  do {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) byte |= 0x80;
    out.push(byte);
  } while (v > 0n);
  return Buffer.from(out);
};
export const key = (/** @type {number} */ field, /** @type {number} */ wire) => varint((field << 3) | wire);
export const uintField = (/** @type {number} */ field, /** @type {number | bigint} */ n) => Buffer.concat([key(field, 0), varint(n)]);
export const bytesField = (/** @type {number} */ field, /** @type {Buffer} */ bytes) => Buffer.concat([key(field, 2), varint(bytes.length), bytes]);
export const stringField = (/** @type {number} */ field, /** @type {string} */ s) => bytesField(field, Buffer.from(s));
export const fixed32 = (/** @type {number} */ field, /** @type {(b: Buffer) => void} */ write) => {
  const b = Buffer.alloc(4);
  write(b);
  return Buffer.concat([key(field, 5), b]);
};
export const floatField = (/** @type {number} */ field, /** @type {number} */ x) => fixed32(field, (b) => b.writeFloatLE(x, 0));
export const sfixed32Field = (/** @type {number} */ field, /** @type {number} */ n) => fixed32(field, (b) => b.writeInt32LE(n, 0));
