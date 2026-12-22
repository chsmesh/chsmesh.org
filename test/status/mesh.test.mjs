// The Meshtastic protobuf decoders, on the captured envelopes in fixtures.json
// and on hand-built messages for the branches the captures never reach.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { decodeServiceEnvelope, decodeUser, decodePosition, decodeTelemetry, decodeMapReport, decryptPacket, readFields, roleName, nodeId, DEFAULT_KEY, PORTNUM } from '../../services/status/mesh.mjs';

const fixtures = JSON.parse(fs.readFileSync(new URL('./fixtures.json', import.meta.url), 'utf8'));
const env = (name) => decodeServiceEnvelope(Buffer.from(fixtures[name], 'hex'));

// Protobuf encoding, just enough to build test messages.
const varint = (n) => {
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
const key = (field, wire) => varint((field << 3) | wire);
const uintField = (field, n) => Buffer.concat([key(field, 0), varint(n)]);
const bytesField = (field, bytes) => Buffer.concat([key(field, 2), varint(bytes.length), bytes]);
const stringField = (field, s) => bytesField(field, Buffer.from(s));
const fixed32 = (field, write) => {
  const b = Buffer.alloc(4);
  write(b);
  return Buffer.concat([key(field, 5), b]);
};
const floatField = (field, x) => fixed32(field, (b) => b.writeFloatLE(x, 0));
const sfixed32Field = (field, n) => fixed32(field, (b) => b.writeInt32LE(n, 0));

test('protobuf reader handles varints, negative int32 and length-delimited fields', () => {
  // field 1 varint 150, field 12 int32 -97 (sign-extended to 10 bytes), field 2 bytes "hi"
  const buf = Buffer.from([0x08, 0x96, 0x01, 0x60, 0x9f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01, 0x12, 0x02, 0x68, 0x69]);
  const f = readFields(buf);
  assert.equal(f.get(1)[0], 150n);
  assert.equal(BigInt.asIntN(32, f.get(12)[0]), -97n);
  assert.equal(f.get(2)[0].toString(), 'hi');
  assert.throws(() => readFields(Buffer.from([0x08, 0x96])), /truncated/);
});

test('envelope decoding exposes header fields and decrypts LongFast with the default key', () => {
  const e = env('text');
  assert.equal(e.channelId, 'LongFast');
  assert.equal(e.gatewayId, '!3d506c26');
  assert.equal(e.packet.from, 0xaf3709d2);
  assert.equal(e.packet.hopStart, 7);
  assert.equal(e.packet.hopLimit, 5);
  assert.equal(e.packet.rxRssi, -120);
  assert.equal(e.packet.relayNode, 0x89);
  assert.equal(e.packet.decoded, null);
  const data = decryptPacket(e.packet, DEFAULT_KEY);
  assert.equal(data.portnum, PORTNUM.TEXT_MESSAGE_APP);

  // LoCo-Chat uses a private key: the default key must not "decrypt" it.
  assert.equal(decryptPacket(env('locoChat').packet, DEFAULT_KEY), null);
});

test('a User with no role or hardware model decodes to the proto3 defaults', () => {
  assert.deepEqual(decodeUser(Buffer.alloc(0)), { id: '', longName: '', shortName: '', hwModel: 0, role: 0 });
  const u = decodeUser(Buffer.concat([stringField(1, '!e20c4c89'), stringField(2, 'Long'), stringField(3, 'LG'), uintField(5, 9), uintField(7, 99)]));
  assert.deepEqual(u, { id: '!e20c4c89', longName: 'Long', shortName: 'LG', hwModel: 9, role: 99 });
});

test('role numbers map to names, and one newer than the list still gets one', () => {
  assert.equal(roleName(0), 'CLIENT', 'no role field is a client');
  assert.equal(roleName(2), 'ROUTER');
  assert.equal(roleName(12), 'CLIENT_BASE');
  assert.equal(roleName(99), 'ROLE_99');
});

test('a Position at 0,0 or with no coordinates has no position', () => {
  assert.deepEqual(decodePosition(Buffer.alloc(0)), { lat: null, lon: null, altitude: null, precisionBits: null });
  assert.deepEqual(decodePosition(Buffer.concat([sfixed32Field(1, 0), sfixed32Field(2, 0)])), { lat: null, lon: null, altitude: null, precisionBits: null });
  const p = decodePosition(Buffer.concat([sfixed32Field(1, 327800000), sfixed32Field(2, -799300000), uintField(3, -5), uintField(23, 13)]));
  assert.deepEqual(p, { lat: 32.78, lon: -79.93, altitude: -5, precisionBits: 13 });
});

test('a Telemetry with only local stats decodes them and no device metrics', () => {
  const local = Buffer.concat([floatField(2, 12.5), floatField(3, 1.5), uintField(7, 42), uintField(15, -110)]);
  const tm = decodeTelemetry(Buffer.concat([fixed32(1, (b) => b.writeUInt32LE(1_800_000_000, 0)), bytesField(6, local)]));
  assert.deepEqual(tm, { time: 1_800_000_000, device: null, local: { channelUtilization: 12.5, airUtilTx: 1.5, numOnlineNodes: 42, noiseFloor: -110 } });
});

test('a Telemetry with empty submessages has every metric null', () => {
  const tm = decodeTelemetry(Buffer.concat([bytesField(2, Buffer.alloc(0)), bytesField(6, Buffer.alloc(0))]));
  assert.deepEqual(tm, {
    time: null,
    device: { batteryLevel: null, voltage: null, channelUtilization: null, airUtilTx: null, uptimeSeconds: null },
    local: { channelUtilization: null, airUtilTx: null, numOnlineNodes: null, noiseFloor: null },
  });
  assert.deepEqual(decodeTelemetry(Buffer.alloc(0)), { time: null, device: null, local: null });
});

test('an empty MapReport decodes to the proto3 defaults and no position', () => {
  assert.deepEqual(decodeMapReport(Buffer.alloc(0)), {
    longName: '', shortName: '', role: 0, hwModel: 0, firmwareVersion: '', lat: null, lon: null, positionPrecision: null, numOnlineLocalNodes: null,
  });
});

test('an envelope with no packet decodes to a null packet', () => {
  assert.deepEqual(decodeServiceEnvelope(stringField(2, 'LongFast')), { packet: null, channelId: 'LongFast', gatewayId: '' });
  const e = decodeServiceEnvelope(bytesField(1, Buffer.alloc(0)));
  assert.equal(e.packet.from, 0);
  assert.equal(e.packet.rxSnr, undefined, 'receive fields are undefined when absent');
  assert.equal(e.packet.decoded, null);
  assert.equal(e.packet.encrypted, null);
});

test('decryption needs an encrypted payload and a 16- or 32-byte key', () => {
  const { packet } = env('text');
  assert.equal(decryptPacket(null), null);
  assert.equal(decryptPacket({ ...packet, encrypted: Buffer.alloc(0) }), null);
  assert.equal(decryptPacket(packet, Buffer.alloc(8)), null);
});

test('node ids are the node number as eight hex digits', () => {
  assert.equal(nodeId(0xe20c4c89), '!e20c4c89');
  assert.equal(nodeId(1), '!00000001');
  assert.equal(nodeId(-1), '!ffffffff');
});

test('readFields refuses field 0 and unknown wire types', () => {
  assert.throws(() => readFields(Buffer.from([0x00, 0x01])), /field number 0/);
  assert.throws(() => readFields(Buffer.from([0x0b])), /wire type 3/);
  assert.throws(() => readFields(Buffer.from([0x12, 0x05, 0x01])), /truncated field/);
});
