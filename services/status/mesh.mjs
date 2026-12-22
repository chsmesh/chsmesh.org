// Just enough Meshtastic protobuf decoding for the status service: the MQTT
// ServiceEnvelope, MeshPacket, Data, User, Position, Telemetry and MapReport
// messages, plus AES-CTR decryption with the public LongFast key. No
// dependencies; field numbers follow meshtastic/protobufs (mesh.proto,
// mqtt.proto, telemetry.proto).
//
// A missing field: proto3 does not send a field at its default, so a plain
// scalar that is absent decodes to that default (0, '' or false), as the
// sender meant it. A node with no role field is a CLIENT (role 0), and one
// with no hardware model is UNSET (0, which hardwareName reports as null).
// Where 0 would be a false reading the decoder gives null instead: a
// latitude or longitude of exactly 0 (each axis on its own; the store then
// drops the position), and any telemetry metric not sent (so a LocalStats value
// of exactly 0, which proto3 does not send, also reads as null). The MeshPacket fields a
// gateway adds on receipt (rxTime, rxSnr, rxRssi, relayNode) are undefined
// when absent, as the MeshPacket type says.

import crypto from 'node:crypto';

// ---------------------------------------------------------------------------
// Protobuf wire format

/**
 * One raw field value: a varint as a BigInt, anything else as its bytes.
 * @typedef {bigint | Buffer} WireValue
 */

/**
 * Split a protobuf message into its fields. Returns a Map of field number to
 * an array of raw values: varints as BigInt, fixed64/fixed32 and
 * length-delimited fields as Buffers. Throws on malformed input.
 * @param {Buffer} buf
 * @returns {Map<number, WireValue[]>}
 */
export function readFields(buf) {
  /** @type {Map<number, WireValue[]>} */
  const fields = new Map();
  let pos = 0;

  /** @returns {bigint} */
  const varint = () => {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      if (pos >= buf.length) throw new Error('truncated varint');
      const byte = buf.readUInt8(pos++);
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result;
      shift += 7n;
      if (shift > 63n) throw new Error('varint too long');
    }
  };

  /** @param {number} n */
  const take = (n) => {
    if (n < 0 || pos + n > buf.length) throw new Error('truncated field');
    const out = buf.subarray(pos, pos + n);
    pos += n;
    return out;
  };

  while (pos < buf.length) {
    const key = varint();
    const field = Number(key >> 3n);
    const wire = Number(key & 7n);
    if (field === 0) throw new Error('field number 0');
    let value;
    if (wire === 0) value = varint();
    else if (wire === 1) value = take(8);
    else if (wire === 2) value = take(Number(varint()));
    else if (wire === 5) value = take(4);
    else throw new Error(`unsupported wire type ${wire}`);
    const values = fields.get(field);
    if (values) values.push(value);
    else fields.set(field, [value]);
  }
  return fields;
}

/**
 * The last value of field `n` (protobuf: the last one wins), if any.
 * @param {Map<number, WireValue[]>} fields
 * @param {number} n
 */
const last = (fields, n) => fields.get(n)?.at(-1);

/** @param {WireValue | undefined} v */
const asUint = (v) => (typeof v === 'bigint' ? Number(BigInt.asUintN(32, v)) : undefined);
// int32 fields are sign-extended to 64 bits on the wire.
/** @param {WireValue | undefined} v */
const asInt = (v) => (typeof v === 'bigint' ? Number(BigInt.asIntN(32, v)) : undefined);
/** @param {WireValue | undefined} v */
const asBool = (v) => (typeof v === 'bigint' ? v !== 0n : false);
/** @param {WireValue | undefined} v */
const asFixed32 = (v) => (Buffer.isBuffer(v) && v.length === 4 ? v.readUInt32LE(0) : undefined);
/** @param {WireValue | undefined} v */
const asSfixed32 = (v) => (Buffer.isBuffer(v) && v.length === 4 ? v.readInt32LE(0) : undefined);
/** @param {WireValue | undefined} v */
const asFloat = (v) => (Buffer.isBuffer(v) && v.length === 4 ? v.readFloatLE(0) : undefined);
/** @param {WireValue | undefined} v */
const asString = (v) => (Buffer.isBuffer(v) ? v.toString('utf8') : undefined);
/** @param {WireValue | undefined} v */
const asBytes = (v) => (Buffer.isBuffer(v) ? v : undefined);

// ---------------------------------------------------------------------------
// Constants

export const MAX_HOPS = 7; // the most hops a Meshtastic packet can travel

export const PORTNUM = Object.freeze({
  TEXT_MESSAGE_APP: 1,
  POSITION_APP: 3,
  NODEINFO_APP: 4,
  ROUTING_APP: 5,
  TELEMETRY_APP: 67,
  TRACEROUTE_APP: 70,
  NEIGHBORINFO_APP: 71,
  MAP_REPORT_APP: 73,
});

const ROLES = Object.freeze([
  'CLIENT', 'CLIENT_MUTE', 'ROUTER', 'ROUTER_CLIENT', 'REPEATER', 'TRACKER', 'SENSOR',
  'TAK', 'CLIENT_HIDDEN', 'LOST_AND_FOUND', 'TAK_TRACKER', 'ROUTER_LATE', 'CLIENT_BASE',
]);

/**
 * The device role's name (0 is CLIENT), "ROLE_<n>" for a number not in the list.
 * @param {number} n
 * @returns {string}
 */
export const roleName = (n) => ROLES[n] ?? `ROLE_${n}`;

// The public default channel key ("AQ==" expanded), used by LongFast. Not
// exported: a Buffer's bytes can be changed in place, so no other module
// gets a reference that could alter decryption for the whole process.
const DEFAULT_KEY = Buffer.from('d4f1bb3a20290759f0bcffabcf4e6901', 'hex');

/**
 * @param {number} num
 * @returns {string}
 */
export const nodeId = (num) => `!${(num >>> 0).toString(16).padStart(8, '0')}`;

// ---------------------------------------------------------------------------
// Messages

/**
 * A Data message: the port number says how to read the payload.
 * @typedef {ReturnType<typeof decodeData>} MeshData
 */

/**
 * A MeshPacket. `decoded` is set when the gateway uploaded it unencrypted,
 * `encrypted` when it did not.
 * @typedef {object} MeshPacket
 * @property {number} from
 * @property {number} to
 * @property {number} channel
 * @property {number} id
 * @property {number | undefined} rxTime
 * @property {number | undefined} rxSnr
 * @property {number} hopLimit
 * @property {boolean} wantAck
 * @property {number | undefined} rxRssi
 * @property {boolean} viaMqtt
 * @property {number} hopStart
 * @property {number | undefined} relayNode
 * @property {MeshData | null} decoded
 * @property {Buffer | null} encrypted
 */

/**
 * The MQTT ServiceEnvelope a gateway uploads.
 * @typedef {ReturnType<typeof decodeServiceEnvelope>} ServiceEnvelope
 */

/** @param {Buffer} buf */
function decodeData(buf) {
  const f = readFields(buf);
  return {
    portnum: asUint(last(f, 1)) ?? 0,
    payload: asBytes(last(f, 2)) ?? Buffer.alloc(0),
    wantResponse: asBool(last(f, 3)),
    requestId: asFixed32(last(f, 6)),
  };
}

/**
 * @param {Buffer} buf
 * @returns {MeshPacket}
 */
function decodeMeshPacket(buf) {
  const f = readFields(buf);
  /** @type {MeshPacket} */
  const packet = {
    from: asFixed32(last(f, 1)) ?? 0,
    to: asFixed32(last(f, 2)) ?? 0,
    channel: asUint(last(f, 3)) ?? 0,
    id: asFixed32(last(f, 6)) ?? 0,
    rxTime: asFixed32(last(f, 7)),
    rxSnr: asFloat(last(f, 8)),
    hopLimit: asUint(last(f, 9)) ?? 0,
    wantAck: asBool(last(f, 10)),
    rxRssi: asInt(last(f, 12)),
    viaMqtt: asBool(last(f, 14)),
    hopStart: asUint(last(f, 15)) ?? 0,
    relayNode: asUint(last(f, 19)),
    decoded: null,
    encrypted: asBytes(last(f, 5)) ?? null,
  };
  const decoded = asBytes(last(f, 4));
  if (decoded) packet.decoded = decodeData(decoded);
  return packet;
}

/**
 * Throws on malformed input (see readFields).
 * @param {Buffer} buf
 */
export function decodeServiceEnvelope(buf) {
  const f = readFields(buf);
  const packet = asBytes(last(f, 1));
  return {
    packet: packet ? decodeMeshPacket(packet) : null,
    channelId: asString(last(f, 2)) ?? '',
    gatewayId: asString(last(f, 3)) ?? '',
  };
}

/**
 * Throws on malformed input (see readFields).
 * @param {Buffer} buf
 */
export function decodeUser(buf) {
  const f = readFields(buf);
  return {
    id: asString(last(f, 1)) ?? '',
    longName: asString(last(f, 2)) ?? '',
    shortName: asString(last(f, 3)) ?? '',
    hwModel: asUint(last(f, 5)) ?? 0,
    role: asUint(last(f, 7)) ?? 0,
  };
}

/**
 * Throws on malformed input (see readFields).
 * @param {Buffer} buf
 */
export function decodePosition(buf) {
  const f = readFields(buf);
  const latI = asSfixed32(last(f, 1));
  const lonI = asSfixed32(last(f, 2));
  return {
    lat: latI ? latI / 1e7 : null,
    lon: lonI ? lonI / 1e7 : null,
    altitude: asInt(last(f, 3)) ?? null,
    precisionBits: asUint(last(f, 23)) ?? null,
  };
}

/**
 * Device metrics from a Telemetry message.
 * @typedef {{ batteryLevel: number | null, voltage: number | null, channelUtilization: number | null,
 *   airUtilTx: number | null, uptimeSeconds: number | null }} DeviceMetrics
 */

/**
 * Local mesh statistics from a Telemetry message.
 * @typedef {{ channelUtilization: number | null, airUtilTx: number | null, numOnlineNodes: number | null,
 *   noiseFloor: number | null }} LocalStats
 */

/**
 * Throws on malformed input (see readFields).
 * @param {Buffer} buf
 */
export function decodeTelemetry(buf) {
  const f = readFields(buf);
  /** @type {{ time: number | null, device: DeviceMetrics | null, local: LocalStats | null }} */
  const out = { time: asFixed32(last(f, 1)) ?? null, device: null, local: null };
  const device = asBytes(last(f, 2));
  if (device) {
    const d = readFields(device);
    out.device = {
      batteryLevel: asUint(last(d, 1)) ?? null,
      voltage: asFloat(last(d, 2)) ?? null,
      channelUtilization: asFloat(last(d, 3)) ?? null,
      airUtilTx: asFloat(last(d, 4)) ?? null,
      uptimeSeconds: asUint(last(d, 5)) ?? null,
    };
  }
  const local = asBytes(last(f, 6));
  if (local) {
    const l = readFields(local);
    out.local = {
      channelUtilization: asFloat(last(l, 2)) ?? null,
      airUtilTx: asFloat(last(l, 3)) ?? null,
      numOnlineNodes: asUint(last(l, 7)) ?? null,
      noiseFloor: asInt(last(l, 15)) ?? null,
    };
  }
  return out;
}

/**
 * Throws on malformed input (see readFields).
 * @param {Buffer} buf
 */
export function decodeMapReport(buf) {
  const f = readFields(buf);
  const latI = asSfixed32(last(f, 9));
  const lonI = asSfixed32(last(f, 10));
  return {
    longName: asString(last(f, 1)) ?? '',
    shortName: asString(last(f, 2)) ?? '',
    role: asUint(last(f, 3)) ?? 0,
    hwModel: asUint(last(f, 4)) ?? 0,
    firmwareVersion: asString(last(f, 5)) ?? '',
    lat: latI ? latI / 1e7 : null,
    lon: lonI ? lonI / 1e7 : null,
    positionPrecision: asUint(last(f, 12)) ?? null,
    numOnlineLocalNodes: asUint(last(f, 13)) ?? null,
  };
}

// ---------------------------------------------------------------------------
// Decryption

/**
 * Decrypt a packet's payload with a channel key (AES-CTR; the nonce is the
 * packet id as a little-endian u64 followed by the sender's node number).
 * Returns the decoded Data, or null when the key does not fit: a wrong key
 * yields bytes that fail to parse or carry no plausible port number.
 * @param {Pick<MeshPacket, 'id' | 'from' | 'encrypted'> | null | undefined} packet
 * @param {Buffer} [key] the channel key; the public default (LongFast) when left out
 * @returns {MeshData | null}
 */
export function decryptPacket(packet, key = DEFAULT_KEY) {
  if (!packet?.encrypted?.length) return null;
  if (key.length !== 16 && key.length !== 32) return null;
  const nonce = Buffer.alloc(16);
  nonce.writeUInt32LE(packet.id >>> 0, 0);
  nonce.writeUInt32LE(packet.from >>> 0, 8);
  const decipher = crypto.createDecipheriv(key.length === 16 ? 'aes-128-ctr' : 'aes-256-ctr', key, nonce);
  const plain = Buffer.concat([decipher.update(packet.encrypted), decipher.final()]);
  try {
    const data = decodeData(plain);
    if (data.portnum < 1 || data.portnum > 511) return null;
    return data;
  } catch {
    return null;
  }
}
