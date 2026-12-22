// Photo sanitising for the submissions service. Pure, no I/O, no dependencies.
//
// A photo of a rooftop install taken on a phone carries the GPS position of
// someone's home in its EXIF block, and this repository is public. The site's
// form re-encodes photos in the browser, which already drops metadata, but the
// endpoint is callable by anyone, so the service is the trust boundary: every
// accepted image is rebuilt here from an allow-list of the segments or chunks
// a decoder needs. EXIF, XMP, IPTC, comments, embedded thumbnails and anything
// after the end-of-image marker are left behind.
//
// The pixel data is not re-encoded (that would need a native image library),
// so the type is confirmed from the file's structure, never from a file name
// or a declared content type.

/**
 * A photo rebuilt without its metadata: its type, the file extension for
 * it, its bytes, and its size as displayed.
 * @typedef {{ type: 'jpeg' | 'png' | 'webp', ext: 'jpg' | 'png' | 'webp', bytes: Buffer, width: number, height: number }} SanitizedImage
 */

/**
 * A refused image: the bytes are not a whole, still JPEG, PNG or WebP. The
 * message completes "photo N ..." for the visitor. Anything else thrown
 * while parsing is a bug in this file, not the visitor's to fix.
 */
export class ImageError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'ImageError';
  }
}

/**
 * @param {string} message
 * @returns {never}
 */
const fail = (message) => {
  throw new ImageError(message);
};

/**
 * Does `buf` hold the bytes of `ascii` at `offset`?
 * @param {Buffer} buf
 * @param {number} offset
 * @param {string} ascii
 */
const hasAsciiAt = (buf, offset, ascii) =>
  buf.length >= offset + ascii.length && buf.toString('latin1', offset, offset + ascii.length) === ascii;

// ---------------------------------------------------------------------------
// JPEG

/**
 * Read the Orientation tag out of an Exif APP1 payload. Dropping EXIF would
 * otherwise turn every photo taken with the phone held upright on its side.
 * @param {Buffer} payload
 * @returns {number}
 */
function exifOrientation(payload) {
  try {
    if (!hasAsciiAt(payload, 0, 'Exif\0\0')) return 1;
    const tiff = payload.subarray(6);
    const order = tiff.toString('latin1', 0, 2);
    if (order !== 'II' && order !== 'MM') return 1;
    const le = order === 'II';
    /** @param {number} at */
    const u16 = (at) => (le ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
    /** @param {number} at */
    const u32 = (at) => (le ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
    if (u16(2) !== 42) return 1;
    const ifd = u32(4);
    const count = u16(ifd);
    for (let i = 0; i < count; i++) {
      const entry = ifd + 2 + i * 12;
      if (u16(entry) === 0x0112 && u16(entry + 2) === 3) {
        const value = u16(entry + 8);
        return value >= 1 && value <= 8 ? value : 1;
      }
    }
  } catch {
    // Out-of-range offsets in a malformed block: treat as no orientation.
  }
  return 1;
}

/**
 * A minimal Exif APP1 segment holding only the Orientation tag.
 * @param {number} orientation
 */
function orientationSegment(orientation) {
  return Buffer.from([
    0xff, 0xe1, 0x00, 0x22, // APP1, length 34
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif\0\0"
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // big-endian TIFF, IFD0 at 8
    0x00, 0x01, // one entry
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00, // Orientation SHORT
    0x00, 0x00, 0x00, 0x00, // no next IFD
  ]);
}

/**
 * @param {number} marker
 * @param {Buffer} payload
 */
function keepJpegSegment(marker, payload) {
  if (marker === 0xfe) return false; // COM
  if (marker < 0xe0 || marker > 0xef) return true; // tables, frame and scan headers
  // APPn: keep only what changes how the pixels decode.
  if (marker === 0xe0) return hasAsciiAt(payload, 0, 'JFIF\0') && payload.length === 14; // no thumbnail
  if (marker === 0xe2) return hasAsciiAt(payload, 0, 'ICC_PROFILE\0');
  if (marker === 0xee) return hasAsciiAt(payload, 0, 'Adobe');
  return false;
}

/**
 * RST0-RST7: markers with no length, which may appear inside scan data.
 * @param {number} marker
 */
const isRestartMarker = (marker) => marker >= 0xd0 && marker <= 0xd7;

/**
 * SOF0-SOF15, the frame headers that carry the image size. 0xC4 (DHT), 0xC8
 * (reserved) and 0xCC (DAC) share the range but are not frame headers.
 * @param {number} marker
 */
const isFrameHeader = (marker) => marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

/**
 * Where the entropy-coded data that starts at `pos` ends: at the next real
 * marker, 0xFF followed by anything but a stuffed zero, a restart marker or
 * a fill byte.
 * @param {Buffer} buf
 * @param {number} pos
 * @returns {number}
 */
function entropyDataEnd(buf, pos) {
  for (;;) {
    pos = buf.indexOf(0xff, pos);
    if (pos === -1 || pos + 1 >= buf.length) fail('is not a complete JPEG');
    const next = buf.readUInt8(pos + 1);
    if (next !== 0x00 && next !== 0xff && !isRestartMarker(next)) return pos;
    pos += next === 0xff ? 1 : 2;
  }
}

/**
 * @param {Buffer} buf
 * @returns {SanitizedImage}
 */
function sanitizeJpeg(buf) {
  const out = [buf.subarray(0, 2)];
  let pos = 2;
  let width = 0;
  let height = 0;
  let orientation = 1;
  let scans = 0;
  for (;;) {
    if (pos + 2 > buf.length || buf[pos] !== 0xff) fail('is not a complete JPEG');
    const marker = buf.readUInt8(pos + 1);
    if (marker === 0xff) {
      pos += 1; // fill byte
      continue;
    }
    if (marker === 0xd9) {
      out.push(buf.subarray(pos, pos + 2));
      break; // anything after EOI is dropped
    }
    if (marker === 0x01 || isRestartMarker(marker)) {
      out.push(buf.subarray(pos, pos + 2));
      pos += 2;
      continue;
    }
    if (pos + 4 > buf.length) fail('is not a complete JPEG');
    const length = buf.readUInt16BE(pos + 2);
    const end = pos + 2 + length;
    if (length < 2 || end > buf.length) fail('is not a complete JPEG');
    const payload = buf.subarray(pos + 4, end);
    if (isFrameHeader(marker)) {
      if (payload.length < 5) fail('is not a complete JPEG');
      height = payload.readUInt16BE(1);
      width = payload.readUInt16BE(3);
    }
    if (marker === 0xe1 && orientation === 1) orientation = exifOrientation(payload);
    if (keepJpegSegment(marker, payload)) out.push(buf.subarray(pos, end));
    pos = end;
    if (marker === 0xda) {
      scans += 1;
      const start = pos;
      pos = entropyDataEnd(buf, pos);
      out.push(buf.subarray(start, pos));
    }
  }
  if (!scans || !width || !height) fail('is not a complete JPEG');
  if (orientation !== 1) {
    // After the JFIF header when there is one, where decoders expect it.
    const at = out[1]?.[1] === 0xe0 ? 2 : 1;
    out.splice(at, 0, orientationSegment(orientation));
  }
  // Orientations 5-8 are rotated a quarter turn when displayed.
  const turned = orientation >= 5;
  return { type: 'jpeg', ext: 'jpg', bytes: Buffer.concat(out), width: turned ? height : width, height: turned ? width : height };
}

// ---------------------------------------------------------------------------
// PNG

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Critical chunks plus the ancillary ones that affect rendering. Text (tEXt,
// zTXt, iTXt), eXIf, tIME and any private chunk are dropped.
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'bKGD', 'pHYs', 'cICP']);

/**
 * @param {Buffer} buf
 * @returns {SanitizedImage}
 */
function sanitizePng(buf) {
  /** @type {Buffer[]} */
  const out = [PNG_SIGNATURE];
  let pos = 8;
  let width = 0;
  let height = 0;
  let hasData = false;
  for (;;) {
    if (pos + 12 > buf.length) fail('is not a complete PNG');
    const length = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const end = pos + 12 + length;
    if (end > buf.length) fail('is not a complete PNG');
    if (pos === 8) {
      if (type !== 'IHDR' || length !== 13) fail('is not a complete PNG');
      width = buf.readUInt32BE(pos + 8);
      height = buf.readUInt32BE(pos + 12);
    }
    if (type === 'acTL') fail('is animated; send a still photo');
    if (type === 'IDAT') hasData = true;
    if (PNG_KEEP.has(type)) out.push(buf.subarray(pos, end));
    if (type === 'IEND') break; // anything after IEND is dropped
    pos = end;
  }
  if (!hasData || !width || !height) fail('is not a complete PNG');
  return { type: 'png', ext: 'png', bytes: Buffer.concat(out), width, height };
}

// ---------------------------------------------------------------------------
// WebP

/**
 * The frame size a lossy (VP8) bitstream decodes to, after checking its
 * start code.
 * @param {Buffer} data
 * @returns {[number, number]}
 */
function vp8Size(data) {
  if (data.length < 10 || data[3] !== 0x9d || data[4] !== 0x01 || data[5] !== 0x2a) fail('is not a complete WebP');
  return [data.readUInt16LE(6) & 0x3fff, data.readUInt16LE(8) & 0x3fff];
}

/**
 * The frame size a lossless (VP8L) bitstream decodes to, after checking its
 * signature byte.
 * @param {Buffer} data
 * @returns {[number, number]}
 */
function vp8lSize(data) {
  if (data.length < 5 || data[0] !== 0x2f) fail('is not a complete WebP');
  const bits = data.readUInt32LE(1);
  return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
}

/**
 * @param {Buffer} buf
 * @returns {SanitizedImage}
 */
function sanitizeWebp(buf) {
  const declaredEnd = Math.min(buf.length, 8 + buf.readUInt32LE(4));
  const out = [];
  let pos = 12;
  let canvasWidth = 0;
  let canvasHeight = 0;
  // The size the bitstream itself decodes to. A VP8X header declares a canvas
  // separately, and a file may not claim a small canvas over a huge frame.
  let frameWidth = 0;
  let frameHeight = 0;
  let hasCanvas = false;
  let hasData = false;
  while (pos + 8 <= declaredEnd) {
    const type = buf.toString('latin1', pos, pos + 4);
    const length = buf.readUInt32LE(pos + 4);
    const end = pos + 8 + length;
    if (end > declaredEnd) fail('is not a complete WebP');
    const data = buf.subarray(pos + 8, end);
    // A copy of the chunk, padded to an even length: made only for the
    // chunks that are kept.
    const copy = () => Buffer.concat([buf.subarray(pos, end), Buffer.alloc(length % 2)]);
    if (type === 'VP8X') {
      if (length < 10) fail('is not a complete WebP');
      if (data.readUInt8(0) & 0x02) fail('is animated; send a still photo');
      const vp8x = copy();
      vp8x[8] = vp8x.readUInt8(8) & ~0x0c; // clear the "has EXIF" and "has XMP" flags
      canvasWidth = 1 + data.readUIntLE(4, 3);
      canvasHeight = 1 + data.readUIntLE(7, 3);
      hasCanvas = true;
      out.push(vp8x);
    } else if (type === 'VP8 ' || type === 'VP8L') {
      // One bitstream per still image.
      if (hasData) fail('is not a complete WebP');
      [frameWidth, frameHeight] = type === 'VP8 ' ? vp8Size(data) : vp8lSize(data);
      hasData = true;
      out.push(copy());
    } else if (type === 'ALPH' || type === 'ICCP') {
      out.push(copy());
    }
    // EXIF, XMP and unknown chunks are dropped.
    pos = end + (length % 2);
  }
  if (!hasData || !frameWidth || !frameHeight) fail('is not a complete WebP');
  if (hasCanvas && (canvasWidth !== frameWidth || canvasHeight !== frameHeight)) fail('has a frame that does not match its declared size');
  const body = Buffer.concat(out);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(body.length + 4, 4);
  header.write('WEBP', 8, 'latin1');
  return { type: 'webp', ext: 'webp', bytes: Buffer.concat([header, body]), width: frameWidth, height: frameHeight };
}

// ---------------------------------------------------------------------------

/**
 * Rebuild `buf` (a JPEG, PNG or WebP file) without its metadata.
 * Returns `{ type, ext, bytes, width, height }`, with the dimensions as
 * displayed. Throws an ImageError, whose message completes "photo N ...",
 * when the bytes are not a whole, still image of one of those types.
 * @param {Buffer} buf
 * @returns {SanitizedImage}
 */
export function sanitizeImage(buf) {
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return sanitizeJpeg(buf);
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) return sanitizePng(buf);
  if (hasAsciiAt(buf, 0, 'RIFF') && hasAsciiAt(buf, 8, 'WEBP')) return sanitizeWebp(buf);
  return fail('must be a JPEG, PNG or WebP image');
}
