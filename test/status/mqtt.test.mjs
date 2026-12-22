import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import tls from 'node:tls';
import fs from 'node:fs';
import { MqttSubscriber, splitPackets, createPacketReader, parsePublish, connectPacket, brokerEndpoint, isValidTopicFilter, DEFAULT_MAX_PACKET_BYTES } from '../../services/status/mqtt.mjs';

function publishPacket(topic, payload, qos = 0, packetId = 7) {
  const t = Buffer.from(topic);
  const parts = [Buffer.from([t.length >> 8, t.length & 0xff]), t];
  if (qos) parts.push(Buffer.from([packetId >> 8, packetId & 0xff]));
  parts.push(payload);
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([0x30 | (qos << 1), body.length]), body]);
}

test('packet framing handles partial reads and multi-byte lengths', () => {
  const big = Buffer.alloc(300, 1);
  const p = Buffer.concat([Buffer.from([0x30, 0xac, 0x02]), big]); // remaining length 300
  const half = splitPackets(p.subarray(0, 100));
  assert.equal(half.packets.length, 0);
  assert.equal(half.rest.length, 100);
  const whole = splitPackets(Buffer.concat([p, Buffer.from([0xd0, 0x00])]));
  assert.equal(whole.packets.length, 2);
  assert.equal(whole.packets[0].body.length, 300);
  assert.equal(whole.packets[1].type, 13);
});

test('publish parsing reads topic, QoS and payload', () => {
  const pkt = publishPacket('a/b', Buffer.from('xyz'), 1, 0x0102);
  const { packets } = splitPackets(pkt);
  const msg = parsePublish(packets[0].flags, packets[0].body);
  assert.equal(msg.topic, 'a/b');
  assert.equal(msg.qos, 1);
  assert.equal(msg.packetId, 0x0102);
  assert.equal(msg.payload.toString(), 'xyz');
});

test('a PUBLISH whose topic length runs past its body is rejected, not truncated', () => {
  // Declares a 5-byte topic but carries only "a".
  assert.throws(() => parsePublish(0, Buffer.from([0x00, 0x05, 0x61])), RangeError);
  // A topic that exactly fills the body is fine, with an empty payload.
  assert.deepEqual(parsePublish(0, Buffer.from([0x00, 0x01, 0x61])), { topic: 'a', qos: 0, packetId: null, payload: Buffer.alloc(0) });
  assert.throws(() => parsePublish(0, Buffer.from([0x00])), RangeError);
  assert.throws(() => parsePublish(0x02, Buffer.from([0x00, 0x01, 0x61, 0x00])), RangeError, 'QoS 1 without a whole packet id');
});

test('connect packet carries credentials and a clean session', () => {
  const p = connectPacket({ clientId: 'c', username: 'u', password: 'p', keepalive: 60 });
  assert.equal(p[0], 0x10);
  const flags = p[2 + 6 + 1];
  assert.equal(flags & 0xc2, 0xc2);
});

test('subscriber connects, subscribes and delivers messages from a broker', async () => {
  let seenConnect = null;
  let seenSubscribe = null;
  const server = net.createServer((sock) => {
    let buf = Buffer.alloc(0);
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const { packets, rest } = splitPackets(buf);
      buf = Buffer.from(rest);
      for (const p of packets) {
        if (p.type === 1) {
          seenConnect = p.body;
          sock.write(Buffer.from([0x20, 0x02, 0x00, 0x00]));
        } else if (p.type === 8) {
          seenSubscribe = p.body;
          sock.write(Buffer.from([0x90, 0x03, p.body[0], p.body[1], 0x00]));
          sock.write(publishPacket('msh/US/SC/LoCo/2/e/LongFast/!12345678', Buffer.from([1, 2, 3])));
        }
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  const sub = new MqttSubscriber({ url: `mqtt://127.0.0.1:${port}`, allowPlaintext: true, username: 'chsmesh-status', password: 'pw', topics: ['msh/US/SC/LoCo/#'] });
  const got = new Promise((resolve) => sub.on('message', (topic, payload) => resolve({ topic, payload })));
  sub.start();
  const { topic, payload } = await got;
  sub.stop();
  server.close();

  assert.equal(topic, 'msh/US/SC/LoCo/2/e/LongFast/!12345678');
  assert.deepEqual([...payload], [1, 2, 3]);
  assert.ok(seenConnect.includes(Buffer.from('chsmesh-status')));
  assert.ok(seenSubscribe.includes(Buffer.from('msh/US/SC/LoCo/#')));
  assert.equal(sub.messages, 1);
});

// Subscriber options that reach a plain-TCP test broker on `port` through the
// connectTls hook, so each connection attempt is counted the moment the
// subscriber makes it (the broker only sees it later): `opened()` is that
// count. Lets a test check from outside that no attempt was made.
function counted(port) {
  let opened = 0;
  /** @type {typeof tls.connect} */
  const connectTls = ({ host, port: p }) => {
    opened++;
    const sock = net.connect({ host, port: p });
    sock.once('connect', () => sock.emit('secureConnect'));
    return sock;
  };
  return { options: { url: `mqtts://127.0.0.1:${port}`, connectTls }, opened: () => opened };
}

// Start a subscriber (built from `counted(port).options` with minBackoffMs:
// 20) against a broker that drops every connection, and follow it through the
// first drop and one retry. The retry timer is under the test's control, so
// nothing here waits on the clock or depends on how busy the machine is.
// `connects()` is the broker's count, `opened()` the subscriber's attempts.
async function dropAndRetry(t, sub, connects, opened) {
  t.after(() => sub.stop());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const once = (emitter, name) => new Promise((resolve) => emitter.once(name, resolve));
  const firstDrop = once(sub, 'close');
  sub.start();
  await firstDrop;
  assert.equal(connects(), 1);
  t.mock.timers.tick(19);
  assert.equal(opened(), 1, 'it waits out the backoff before trying again');
  const secondDrop = once(sub, 'close');
  t.mock.timers.tick(1);
  assert.equal(opened(), 2);
  await secondDrop;
  assert.equal(connects(), 2, 'it reconnects after the backoff');
  sub.stop();
  // Stopped: no further attempt however long it is left.
  t.mock.timers.tick(60_000);
  assert.equal(opened(), 2);
  assert.equal(connects(), 2);
}

test('a malformed PUBLISH is reported and the connection retried rather than thrown', async (t) => {
  let connects = 0;
  const server = net.createServer((sock) => {
    sock.on('error', () => {});
    sock.on('data', (chunk) => {
      const type = chunk[0] >> 4;
      if (type === 1) {
        connects++;
        sock.write(Buffer.from([0x20, 0x02, 0x00, 0x00]));
      } else if (type === 8) {
        sock.write(Buffer.from([0x90, 0x03, chunk[2], chunk[3], 0x00]));
        sock.write(Buffer.from([0x30, 0x01, 0x00])); // PUBLISH too short for its topic length
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { options, opened } = counted(server.address().port);
  const sub = new MqttSubscriber({ ...options, topics: ['t/#'], minBackoffMs: 20, maxBackoffMs: 40 });
  const errors = [];
  let messages = 0;
  sub.on('error', (e) => errors.push(e.message));
  sub.on('message', () => messages++);
  await dropAndRetry(t, sub, () => connects, opened);
  server.close();
  assert.equal(errors.filter((m) => /malformed PUBLISH/.test(m)).length, 2, 'once per connection');
  assert.equal(messages, 0);
});

test('a refused login is reported and retried rather than thrown', async (t) => {
  let attempts = 0;
  const server = net.createServer((sock) => {
    sock.on('data', () => {
      attempts++;
      sock.write(Buffer.from([0x20, 0x02, 0x00, 0x05])); // not authorized
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { options, opened } = counted(server.address().port);
  const sub = new MqttSubscriber({ ...options, topics: ['t/#'], minBackoffMs: 20, maxBackoffMs: 40 });
  const errors = [];
  sub.on('error', (e) => errors.push(e.message));
  await dropAndRetry(t, sub, () => attempts, opened);
  server.close();
  assert.equal(errors.filter((m) => /not authorized/.test(m)).length, 2, 'once per attempt');
  assert.equal(sub.connected, false);
});

// A fake broker that accepts the login and subscription, then calls
// afterSubscribe(sock) once per connection.
async function fakeBroker(afterSubscribe) {
  let connects = 0;
  const server = net.createServer((sock) => {
    sock.on('error', () => {});
    sock.on('data', (chunk) => {
      const type = chunk[0] >> 4;
      if (type === 1) {
        connects++;
        sock.write(Buffer.from([0x20, 0x02, 0x00, 0x00]));
      } else if (type === 8) {
        sock.write(Buffer.from([0x90, 0x03, chunk[2], chunk[3], 0x00]));
        afterSubscribe(sock, connects);
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, port: server.address().port, connects: () => connects };
}

// A PUBLISH header declaring `len` body bytes, and a body of that size.
const lengthBytes = (len) => {
  const out = [];
  do {
    let byte = len % 128;
    len = Math.floor(len / 128);
    if (len > 0) byte |= 0x80;
    out.push(byte);
  } while (len > 0);
  return out;
};
const oversizedPacket = (len) => Buffer.concat([Buffer.from([0x30, ...lengthBytes(len)]), Buffer.alloc(len, 0x30)]);

// Write a stream to the subscriber in pieces of `size` bytes.
async function dribble(sock, stream, size) {
  sock.setNoDelay(true);
  for (let i = 0; i < stream.length; i += size) {
    sock.write(stream.subarray(i, i + size));
    await new Promise((r) => setImmediate(r));
  }
}

test('a packet declaring more than the size limit is skipped from its header alone', () => {
  assert.equal(DEFAULT_MAX_PACKET_BYTES, 1024 * 1024);
  // PUBLISH declaring 268 MB (the MQTT maximum), with none of the body sent.
  const huge = splitPackets(Buffer.from([0x30, 0xff, 0xff, 0xff, 0x7f]));
  assert.deepEqual([huge.packets.length, huge.rest.length, huge.skipped, huge.dropBytes, huge.need], [0, 0, [268435455], 268435455, 2]);
  // One byte over a custom limit is skipped, the limit itself is not.
  const over = splitPackets(Buffer.from([0x30, 0x65, 1, 2, 3]), 100);
  assert.deepEqual([over.packets.length, over.rest.length, over.skipped, over.dropBytes], [0, 0, [101], 98]);
  const ok = splitPackets(Buffer.concat([Buffer.from([0x30, 0x64]), Buffer.alloc(100)]), 100);
  assert.deepEqual([ok.packets.length, ok.skipped, ok.dropBytes], [1, [], 0]);
  // Wholly inside the buffer: passed over, and the packets around it are returned.
  const mixed = splitPackets(Buffer.concat([publishPacket('t/a', Buffer.from('1')), oversizedPacket(40), oversizedPacket(50), publishPacket('t/b', Buffer.from('2')), Buffer.from([0x30])]), 32);
  assert.deepEqual(mixed.packets.map((p) => parsePublish(p.flags, p.body).topic), ['t/a', 't/b']);
  assert.deepEqual([mixed.skipped, mixed.dropBytes, mixed.rest.length, mixed.need], [[40, 50], 0, 1, 2]);
  // A real-sized packet still waits for its body, and says how much it needs.
  const partial = splitPackets(Buffer.from([0x30, 0xac, 0x02, 1, 2, 3]));
  assert.equal(partial.packets.length, 0);
  assert.equal(partial.need, 303);
  assert.equal(splitPackets(Buffer.from([0x30])).need, 2);
  assert.equal(splitPackets(Buffer.from([0x30, 0x80])).need, 3, 'an unfinished length needs at least one more byte');
  // A length that does not end within four bytes is still an error.
  assert.throws(() => splitPackets(Buffer.from([0x30, 0xff, 0xff, 0xff, 0xff, 0x01])), /malformed remaining length/);
});

// Run a subscriber against a broker that sends `stream` in `size`-byte pieces
// after each subscription, then one more message, 'end'. Its arrival on the
// first connection proves every byte before it was read without dropping the
// connection; a wrongly dropped one shows as a second connect. Gives up after
// `ms`.
async function receive(stream, { size, maxPacketBytes, ms = 2000 }) {
  const end = publishPacket('t/end', Buffer.from('end'));
  const broker = await fakeBroker((sock) => dribble(sock, Buffer.concat([stream, end]), size));
  const sub = new MqttSubscriber({ url: `mqtt://127.0.0.1:${broker.port}`, allowPlaintext: true, topics: ['t/#'], minBackoffMs: 20, maxBackoffMs: 40, maxPacketBytes });
  const got = [];
  const errors = [];
  const sizes = [];
  let closes = 0;
  sub.on('error', (e) => errors.push(e.message));
  sub.on('oversize', (n) => sizes.push(n));
  sub.on('close', () => closes++);
  const done = new Promise((resolve) => {
    sub.on('message', (topic, payload) => (topic === 't/end' ? resolve() : got.push([topic, payload.toString()])));
    setTimeout(resolve, ms).unref();
  });
  sub.start();
  await done;
  const result = { got, errors, sizes, closes, connects: broker.connects(), oversized: sub.oversized, connected: sub.connected };
  sub.stop();
  broker.server.close();
  return result;
}

test('an oversized packet arriving in many small chunks is skipped and the connection carries on', async () => {
  const stream = Buffer.concat([publishPacket('t/a', Buffer.from('before')), oversizedPacket(70000), publishPacket('t/b', Buffer.from('after'))]);
  // The filler is 0x30 bytes: read as packets it would be a stream of PUBLISH headers.
  const r = await receive(stream, { size: 113, maxPacketBytes: 65536 });
  assert.deepEqual(r.got, [['t/a', 'before'], ['t/b', 'after']]);
  assert.deepEqual(r.sizes, [70000], 'reported by declared size');
  assert.equal(r.oversized, 1);
  assert.deepEqual(r.errors, []);
  assert.equal(r.connects, 1, 'no reconnect');
  assert.equal(r.closes, 0);
  assert.equal(r.connected, true);
});

test('an oversized packet whose header is split across chunks is still skipped exactly', async () => {
  const stream = Buffer.concat([oversizedPacket(20000), publishPacket('t/b', Buffer.from('after'))]);
  for (const size of [1, 2, 3, 7, 4096, stream.length]) {
    const r = await receive(stream, { size, maxPacketBytes: 1000 });
    assert.deepEqual([r.got, r.sizes, r.errors, r.connects], [[['t/b', 'after']], [20000], [], 1], `chunks of ${size}`);
  }
});

test('two oversized packets back to back are both skipped', async () => {
  const stream = Buffer.concat([oversizedPacket(3000), oversizedPacket(5000), publishPacket('t/c', Buffer.from('still here'))]);
  for (const size of [50, 2999, 3003, 16384]) {
    const r = await receive(stream, { size, maxPacketBytes: 1024 });
    assert.deepEqual([r.got, r.sizes, r.errors, r.connects], [[['t/c', 'still here']], [3000, 5000], [], 1], `chunks of ${size}`);
  }
});

test('an oversized packet followed by a partial normal packet waits for the rest of it', async () => {
  const normal = publishPacket('t/d', Buffer.from('late'));
  let finish;
  const broker = await fakeBroker((sock) => {
    sock.setNoDelay(true);
    sock.write(Buffer.concat([oversizedPacket(2000), normal.subarray(0, 4)]));
    finish = () => sock.write(normal.subarray(4));
  });
  const sub = new MqttSubscriber({ url: `mqtt://127.0.0.1:${broker.port}`, allowPlaintext: true, topics: ['t/#'], maxPacketBytes: 512 });
  const got = [];
  const errors = [];
  sub.on('error', (e) => errors.push(e.message));
  const done = new Promise((resolve) => sub.on('message', (topic, payload) => resolve(got.push([topic, payload.toString()]))));
  // The oversized packet and the first bytes of the next arrive in one write,
  // so by the time it is reported the partial packet has been read too.
  const skipped = new Promise((resolve) => sub.once('oversize', resolve));
  sub.start();
  await skipped;
  assert.equal(sub.oversized, 1);
  assert.deepEqual(got, [], 'nothing is delivered from half a packet');
  finish();
  await done;
  sub.stop();
  broker.server.close();
  assert.deepEqual(got, [['t/d', 'late']]);
  assert.deepEqual(errors, []);
  assert.equal(broker.connects(), 1);
});

test('a malformed length encoding still drops the connection, which is then retried', async (t) => {
  const broker = await fakeBroker((sock) => sock.write(Buffer.from([0x30, 0xff, 0xff, 0xff, 0xff, 0x01, 0x00])));
  const { options, opened } = counted(broker.port);
  const sub = new MqttSubscriber({ ...options, topics: ['t/#'], minBackoffMs: 20, maxBackoffMs: 40 });
  const errors = [];
  sub.on('error', (e) => errors.push(e.message));
  await dropAndRetry(t, sub, broker.connects, opened);
  broker.server.close();
  assert.equal(errors.filter((m) => /malformed remaining length/.test(m)).length, 2, errors.join('; '));
  assert.equal(sub.oversized, 0);
});

test('a feeder report listing 1000 nodes fits the default limit', () => {
  const nodes = Array.from({ length: 1000 }, (_, i) => ({ id: `!${(0x10000000 + i).toString(16)}`, num: 0x10000000 + i, long_name: 'A fairly long node name, 39 bytes long.', short_name: 'ABCD', hw_model: 'HELTEC_WIRELESS_TRACKER', role: 'CLIENT_MUTE', hops_away: 3, snr: -12.25, rssi: -118, last_heard: 1795000000, via_mqtt: false, lat: 32.7765, lon: -79.9311, battery: 101, voltage: 4.123 }));
  const size = Buffer.byteLength(JSON.stringify({ nodes }));
  assert.ok(size > 64 * 1024, 'such a report is larger than 64 KB');
  assert.ok(size * 3 < DEFAULT_MAX_PACKET_BYTES, `${size} bytes leaves headroom under the default`);
});

test('packets arriving a few bytes at a time are reassembled in order', async () => {
  const big = Buffer.alloc(5000, 7);
  const body = Buffer.concat([Buffer.from([0x00, 0x03]), Buffer.from('t/b'), big]);
  const bigPacket = Buffer.concat([Buffer.from([0x30, body.length & 0x7f | 0x80, body.length >> 7]), body]);
  const stream = Buffer.concat([publishPacket('t/a', Buffer.from('one')), bigPacket, publishPacket('t/c', Buffer.from('three'))]);
  const broker = await fakeBroker(async (sock) => {
    sock.setNoDelay(true);
    for (let i = 0; i < stream.length; i += 97) {
      sock.write(stream.subarray(i, i + 97));
      await new Promise((r) => setImmediate(r));
    }
  });
  const sub = new MqttSubscriber({ url: `mqtt://127.0.0.1:${broker.port}`, allowPlaintext: true, topics: ['t/#'] });
  const got = [];
  const done = new Promise((resolve) => sub.on('message', (topic, payload) => got.push([topic, Buffer.from(payload)]) === 3 && resolve()));
  sub.start();
  await done;
  sub.stop();
  broker.server.close();
  assert.deepEqual(got.map(([t]) => t), ['t/a', 't/b', 't/c']);
  assert.equal(got[0][1].toString(), 'one');
  assert.ok(got[1][1].equals(big));
  assert.equal(got[2][1].toString(), 'three');
});

test('only mqtts:// is accepted unless plaintext is explicitly allowed', () => {
  assert.deepEqual(brokerEndpoint('mqtts://mqtt.example.org'), { secure: true, host: 'mqtt.example.org', port: 8883 });
  assert.deepEqual(brokerEndpoint('mqtts://mqtt.example.org:8884'), { secure: true, host: 'mqtt.example.org', port: 8884 });
  assert.throws(() => brokerEndpoint('mqtt://mqtt.example.org'), /refusing mqtt:\/\/.*STATUS_MQTT_ALLOW_PLAINTEXT=1/);
  assert.deepEqual(brokerEndpoint('mqtt://mqtt.example.org', { allowPlaintext: true }), { secure: false, host: 'mqtt.example.org', port: 1883 });
  // A mistyped or unsupported scheme never falls back to plaintext, opt-in or not.
  for (const url of ['ssl://mqtt.example.org:8883', 'tls://mqtt.example.org:8883', 'mqtt+ssl://mqtt.example.org', 'wss://mqtt.example.org', 'http://mqtt.example.org']) {
    assert.throws(() => brokerEndpoint(url), /unsupported MQTT URL scheme/, url);
    assert.throws(() => brokerEndpoint(url, { allowPlaintext: true }), /unsupported MQTT URL scheme/, url);
  }
});

test('a subscriber cannot be built for a plaintext or unknown scheme, and the error never carries the password', () => {
  const opts = { username: 'chsmesh-status', password: 'hunter2-secret', topics: ['t/#'] };
  for (const url of ['mqtt://u:hunter2-secret@127.0.0.1:1', 'ssl://u:hunter2-secret@127.0.0.1:1']) {
    assert.throws(
      () => new MqttSubscriber({ ...opts, url }),
      (err) => !err.message.includes('hunter2-secret') && /mqtts:\/\//.test(err.message),
      url,
    );
  }
  assert.equal(new MqttSubscriber({ ...opts, url: 'mqtts://127.0.0.1:1' }).endpoint.secure, true);
});

test('a subscriber cannot be built without a topic filter to subscribe to', () => {
  for (const topics of [undefined, [], [''], 't/#']) {
    assert.throws(() => new MqttSubscriber({ url: 'mqtts://127.0.0.1:1', topics }), /topics must be a non-empty list/, String(topics));
  }
  assert.deepEqual(new MqttSubscriber({ url: 'mqtts://127.0.0.1:1', topics: ['a/#', 'b/+'] }).topics, ['a/#', 'b/+']);
});

test('the packet reader reassembles packets fed in arbitrary pieces', () => {
  const stream = Buffer.concat([publishPacket('t/a', Buffer.from('one')), Buffer.from([0xd0, 0x00]), publishPacket('t/b', Buffer.alloc(100, 2))]);
  for (const size of [1, 2, 3, 7, 64, stream.length]) {
    const reader = createPacketReader();
    const got = [];
    for (let i = 0; i < stream.length; i += size) got.push(...reader.push(stream.subarray(i, i + size)).packets);
    assert.deepEqual(got.map((p) => p.type), [3, 13, 3], `pieces of ${size}`);
    assert.equal(parsePublish(got[2].flags, got[2].body).payload.length, 100);
  }
});

test('the packet reader drops an oversized body across chunks and carries on', () => {
  const reader = createPacketReader(32);
  const big = oversizedPacket(100);
  const first = reader.push(big.subarray(0, 10));
  assert.deepEqual([first.packets.length, first.skipped], [0, [100]]);
  assert.deepEqual(reader.push(big.subarray(10, 60)), { packets: [], skipped: [] }, 'body bytes are dropped unread');
  const rest = reader.push(Buffer.concat([big.subarray(60), publishPacket('t/c', Buffer.from('x'))]));
  assert.deepEqual(rest.skipped, []);
  assert.equal(parsePublish(rest.packets[0].flags, rest.packets[0].body).topic, 't/c');
});

test('the packet reader throws on a malformed length', () => {
  const reader = createPacketReader();
  assert.throws(() => reader.push(Buffer.from([0x30, 0xff, 0xff, 0xff, 0xff, 0x01])), /malformed remaining length/);
});

test('a topic filter longer than an MQTT string can carry is refused', () => {
  assert.equal(isValidTopicFilter('a'.repeat(0xffff)), true);
  assert.equal(isValidTopicFilter('a'.repeat(0x10000)), false);
});

// The timeout turns a regression into a failure: if the subscriber gave up
// early, the next awaited PINGREQ would never arrive and the test would hang.
test('it pings every half keepalive and gives up on a broker silent for 1.5 keepalives', { timeout: 5_000 }, async (t) => {
  // A broker that accepts the login, then never answers a PINGREQ.
  let pings = 0;
  let pinged = () => {};
  const server = net.createServer((sock) => {
    sock.on('error', () => {});
    sock.on('data', (chunk) => {
      const type = chunk[0] >> 4;
      if (type === 1) sock.write(Buffer.from([0x20, 0x02, 0x00, 0x00]));
      else if (type === 12) {
        pings++;
        pinged();
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());

  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  const sub = new MqttSubscriber({ url: `mqtt://127.0.0.1:${server.address().port}`, allowPlaintext: true, topics: ['t/#'], keepalive: 10 });
  t.after(() => sub.stop());
  const errors = [];
  sub.on('error', (e) => errors.push(e.message));
  const connected = new Promise((resolve) => sub.once('connect', resolve));
  sub.start();
  await connected;

  const ping = async (ms) => {
    const arrived = new Promise((resolve) => (pinged = resolve));
    t.mock.timers.tick(ms);
    await arrived;
  };
  t.mock.timers.tick(4_999);
  assert.equal(pings, 0, 'nothing before half the keepalive');
  await ping(1);
  assert.equal(pings, 1, 'a PINGREQ at 5 s');
  await ping(5_000);
  await ping(5_000);
  assert.equal(pings, 3, 'still pinging at 15 s: exactly 1.5 keepalives of silence is allowed');
  assert.deepEqual(errors, []);

  const closed = new Promise((resolve) => sub.once('close', resolve));
  t.mock.timers.tick(5_000);
  await closed;
  assert.deepEqual(errors, ['broker stopped responding']);
  assert.equal(pings, 3, 'no PINGREQ once it gives up');
});

test('stop() emits no close, connected, waiting to retry, or never started', async (t) => {
  const { server, port } = await fakeBroker(() => {});
  t.after(() => server.close());
  const closes = [];
  const sub = new MqttSubscriber({ url: `mqtt://127.0.0.1:${port}`, allowPlaintext: true, topics: ['t/#'] });
  sub.on('close', (reason) => closes.push(reason));
  sub.stop();
  const connected = new Promise((resolve) => sub.once('connect', resolve));
  sub.start();
  await connected;
  sub.stop();
  assert.deepEqual(closes, [], 'a stop is not a dropped connection');

  // Waiting out the backoff after a refused connection.
  const refuser = net.createServer((sock) => sock.destroy());
  await new Promise((r) => refuser.listen(0, '127.0.0.1', r));
  t.after(() => refuser.close());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { options, opened } = counted(refuser.address().port);
  const retrying = new MqttSubscriber({ ...options, topics: ['t/#'], minBackoffMs: 60_000 });
  retrying.on('error', () => {});
  const dropped = new Promise((resolve) => retrying.once('close', resolve));
  retrying.start();
  assert.equal(await dropped, 'connection closed');
  retrying.on('close', (reason) => closes.push(reason));
  retrying.stop();
  assert.deepEqual(closes, []);
  t.mock.timers.tick(120_000);
  assert.equal(opened(), 1, 'the retry is cancelled');
});

test('a close listener can stop the subscriber or start it again without a second socket', async (t) => {
  const refuser = net.createServer((sock) => sock.destroy());
  await new Promise((r) => refuser.listen(0, '127.0.0.1', r));
  t.after(() => refuser.close());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const port = refuser.address().port;

  const s = counted(port);
  const stopping = new MqttSubscriber({ ...s.options, topics: ['t/#'], minBackoffMs: 60_000 });
  stopping.on('error', () => {});
  const stopped = new Promise((resolve) => stopping.once('close', () => resolve(stopping.stop())));
  stopping.start();
  await stopped;
  t.mock.timers.tick(120_000);
  assert.equal(s.opened(), 1, "stop() in a 'close' listener cancels the reconnect");

  const r = counted(port);
  const restarting = new MqttSubscriber({ ...r.options, topics: ['t/#'], minBackoffMs: 60_000 });
  t.after(() => restarting.stop());
  restarting.on('error', () => {});
  const restarted = new Promise((resolve) => restarting.once('close', () => resolve(restarting.start())));
  restarting.start();
  await restarted;
  assert.equal(r.opened(), 1, "start() in a 'close' listener opens no second socket");
  t.mock.timers.tick(59_999);
  assert.equal(r.opened(), 1);
  t.mock.timers.tick(1);
  assert.equal(r.opened(), 2, 'the scheduled retry reconnects, once');
});

test('a second start() while running opens no second connection', async (t) => {
  const { server, port, connects } = await fakeBroker(() => {});
  t.after(() => server.close());
  const { options, opened } = counted(port);
  const sub = new MqttSubscriber({ ...options, topics: ['t/#'] });
  t.after(() => sub.stop());
  const connected = new Promise((resolve) => sub.once('connect', resolve));
  assert.equal(sub.start(), sub);
  assert.equal(sub.start(), sub);
  assert.equal(opened(), 1);
  await connected;
  sub.start();
  assert.equal(opened(), 1, 'nor once connected');
  assert.equal(connects(), 1);
  sub.stop();
  // Stopped, it can be started again.
  const again = new Promise((resolve) => sub.once('connect', resolve));
  sub.start();
  await again;
  assert.equal(opened(), 2);
  assert.equal(connects(), 2);
});

// A self-signed certificate for "localhost", made for these tests only:
//   openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 36500
//     -subj /CN=localhost -addext subjectAltName=DNS:localhost
const TLS_KEY = fs.readFileSync(new URL('./tls/localhost-key.pem', import.meta.url));
const TLS_CERT = fs.readFileSync(new URL('./tls/localhost-cert.pem', import.meta.url));

test('mqtts:// connects over TLS, checks the broker certificate by host name, and delivers messages', async (t) => {
  let servername = null;
  const server = tls.createServer({ key: TLS_KEY, cert: TLS_CERT }, (sock) => {
    servername = sock.servername;
    sock.on('error', () => {});
    sock.on('data', (chunk) => {
      const type = chunk[0] >> 4;
      if (type === 1) sock.write(Buffer.from([0x20, 0x02, 0x00, 0x00]));
      else if (type === 8) {
        sock.write(Buffer.from([0x90, 0x03, chunk[2], chunk[3], 0x00]));
        sock.write(publishPacket('t/secure', Buffer.from([7])));
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();

  const sub = new MqttSubscriber({ url: `mqtts://localhost:${port}`, topics: ['t/#'], tlsOptions: { ca: TLS_CERT } });
  t.after(() => sub.stop());
  const got = new Promise((resolve) => sub.on('message', (topic, payload) => resolve({ topic, payload })));
  sub.start();
  const { topic, payload } = await got;
  assert.equal(topic, 't/secure');
  assert.deepEqual([...payload], [7]);
  assert.equal(servername, 'localhost', 'SNI names the broker host');
  sub.stop();

  // Without the CA the certificate is refused: no login is sent.
  const untrusted = new MqttSubscriber({ url: `mqtts://localhost:${port}`, topics: ['t/#'], password: 'pw' });
  t.after(() => untrusted.stop());
  const refused = new Promise((resolve) => untrusted.once('error', resolve));
  untrusted.start();
  assert.match((await refused).message, /self.signed|certificate/i);
});

test('the TLS socket is opened with the broker host as servername and the extra TLS options', () => {
  const calls = [];
  const sock = new net.Socket();
  const sub = new MqttSubscriber({
    url: 'mqtts://broker.example:8884',
    topics: ['t/#'],
    tlsOptions: { rejectUnauthorized: true, minVersion: 'TLSv1.3' },
    connectTls: (options) => (calls.push(options), sock),
  });
  sub.start();
  sub.stop();
  assert.deepEqual(calls, [{ host: 'broker.example', port: 8884, servername: 'broker.example', rejectUnauthorized: true, minVersion: 'TLSv1.3' }]);
});

test('the silence check reads the injected clock', async (t) => {
  let pinged = () => {};
  const server = net.createServer((sock) => {
    sock.on('error', () => {});
    sock.on('data', (chunk) => {
      const type = chunk[0] >> 4;
      if (type === 1) sock.write(Buffer.from([0x20, 0x02, 0x00, 0x00]));
      else if (type === 12) pinged();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  let clock = 1_000_000;
  const sub = new MqttSubscriber({ url: `mqtt://127.0.0.1:${server.address().port}`, allowPlaintext: true, topics: ['t/#'], keepalive: 10, now: () => clock });
  t.after(() => sub.stop());
  const errors = [];
  sub.on('error', (e) => errors.push(e.message));
  const connected = new Promise((resolve) => sub.once('connect', resolve));
  sub.start();
  await connected;
  const arrived = new Promise((resolve) => (pinged = resolve));
  t.mock.timers.tick(5_000);
  await arrived;
  assert.deepEqual(errors, [], 'the injected clock has not moved, so the broker is not silent');
  const closed = new Promise((resolve) => sub.once('close', resolve));
  clock += 15_001;
  t.mock.timers.tick(5_000);
  await closed;
  assert.deepEqual(errors, ['broker stopped responding']);
});
