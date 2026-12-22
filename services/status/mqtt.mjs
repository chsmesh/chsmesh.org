// Minimal MQTT 3.1.1 subscriber: connect (TCP or TLS), authenticate, subscribe
// to one or more topic filters at QoS 0, receive PUBLISH packets, keep the connection
// alive and reconnect with backoff. That is all the status service needs, so
// it carries no dependencies.
//
// The broker is not trusted with memory or credentials: a packet declaring
// more than maxPacketBytes is never buffered (its bytes are dropped as they
// arrive and the connection carries on), and the login is only ever sent over
// TLS unless plaintext is asked for.

import net from 'node:net';
import tls from 'node:tls';
import { EventEmitter } from 'node:events';

const TYPE = { CONNECT: 1, CONNACK: 2, PUBLISH: 3, PUBACK: 4, SUBSCRIBE: 8, SUBACK: 9, PINGREQ: 12, PINGRESP: 13, DISCONNECT: 14 };

// ServiceEnvelopes are under 1 KB, but a feeder nodedb report lists up to
// 1000 nodes (the most the store reads) as JSON, a few hundred bytes each, so
// the limit leaves room for that. The largest allowed MQTT packet is 268 MB.
export const DEFAULT_MAX_PACKET_BYTES = 1024 * 1024;

// An MQTT string (a topic filter, for one) carries a 16-bit length.
const MAX_STRING_BYTES = 0xffff;
// A connection that gets no CONNACK in this time is abandoned and retried.
const CONNACK_TIMEOUT_MS = 20_000;
// The keepalive is in seconds. A PINGREQ goes out every half keepalive, and a
// broker silent for 1.5 keepalives is given up on: the same grace an MQTT
// 3.1.1 broker gives a silent client.
const MS_PER_SECOND = 1000;
const PING_EVERY_KEEPALIVES = 0.5;
const SILENCE_LIMIT_KEEPALIVES = 1.5;

/** @type {Record<number, string>} */
const CONNACK_ERRORS = {
  1: 'unacceptable protocol version',
  2: 'client identifier rejected',
  3: 'server unavailable',
  4: 'bad user name or password',
  5: 'not authorized',
};

/**
 * One MQTT packet off the wire: its type and flags (the first byte's two
 * halves) and its body.
 * @typedef {{ type: number, flags: number, body: Buffer }} MqttPacket
 */

/** @param {number} n */
function encodeLength(n) {
  const out = [];
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 0x80;
    out.push(byte);
  } while (n > 0);
  return Buffer.from(out);
}

/** @param {string} s */
function encodeString(s) {
  const body = Buffer.from(s, 'utf8');
  const len = Buffer.alloc(2);
  len.writeUInt16BE(body.length, 0);
  return Buffer.concat([len, body]);
}

/**
 * @param {number} firstByte
 * @param {...Buffer} parts
 */
function packet(firstByte, ...parts) {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([firstByte]), encodeLength(body.length), body]);
}

/** @param {{ clientId: string, username?: string, password?: string, keepalive: number }} options */
export function connectPacket({ clientId, username, password, keepalive }) {
  let flags = 0x02; // clean session
  if (username) flags |= 0x80;
  if (password) flags |= 0x40;
  const header = Buffer.concat([encodeString('MQTT'), Buffer.from([4, flags, keepalive >> 8, keepalive & 0xff])]);
  const payload = [encodeString(clientId)];
  if (username) payload.push(encodeString(username));
  if (password) payload.push(encodeString(password));
  return packet(TYPE.CONNECT << 4, header, ...payload);
}

/**
 * @param {number} packetId
 * @param {string[]} topics
 */
export function subscribePacket(packetId, topics) {
  const id = Buffer.from([packetId >> 8, packetId & 0xff]);
  const filters = topics.flatMap((t) => [encodeString(t), Buffer.from([0])]);
  return packet((TYPE.SUBSCRIBE << 4) | 0x02, id, ...filters);
}

/**
 * Is this a well-formed MQTT topic filter? '+' and '#' must each be a whole
 * level, and '#' only the last one. A broker drops the connection on a
 * malformed filter, so check before subscribing.
 * @param {unknown} filter
 * @returns {boolean}
 */
export function isValidTopicFilter(filter) {
  if (typeof filter !== 'string' || !filter || filter.includes('\0') || Buffer.byteLength(filter) > MAX_STRING_BYTES) return false;
  const levels = filter.split('/');
  return levels.every((level, i) => {
    if (level === '#') return i === levels.length - 1;
    return level === '+' || !/[+#]/.test(level);
  });
}

/**
 * MQTT topic filter match ('+' one level, '#' the rest).
 * @param {string} filter
 * @param {string} topic
 * @returns {boolean}
 */
export function topicMatches(filter, topic) {
  const f = String(filter).split('/');
  const t = String(topic).split('/');
  for (let i = 0; i < f.length; i++) {
    if (f[i] === '#') return true;
    if (i >= t.length) return false;
    if (f[i] !== '+' && f[i] !== t[i]) return false;
  }
  return f.length === t.length;
}

/**
 * Check a broker URL and return how to connect. Only mqtts: (TLS) is accepted
 * unless plaintext was explicitly allowed, in which case mqtt: is too. Any
 * other scheme (ssl:, tls:, ws:, a typo) throws: falling back to plaintext
 * would send the password in the clear.
 * @param {string | URL} url
 * @param {{ allowPlaintext?: boolean }} [options]
 * @returns {{ secure: boolean, host: string, port: number }}
 */
export function brokerEndpoint(url, { allowPlaintext = false } = {}) {
  const u = url instanceof URL ? url : new URL(url);
  const secure = u.protocol === 'mqtts:';
  if (!secure && u.protocol !== 'mqtt:') {
    throw new Error(`unsupported MQTT URL scheme "${u.protocol}//": use mqtts:// (TLS)`);
  }
  if (!secure && !allowPlaintext) {
    throw new Error('refusing mqtt:// (plaintext, the password would be sent unencrypted): use mqtts://, or set STATUS_MQTT_ALLOW_PLAINTEXT=1 to allow it');
  }
  if (!u.hostname) throw new Error('MQTT URL has no host');
  return { secure, host: u.hostname, port: Number(u.port) || (secure ? 8883 : 1883) };
}

/**
 * Pull complete MQTT packets off the front of a buffer. Returns
 * { packets: [{ type, flags, body }], rest, need, skipped, dropBytes } where rest
 * is the unconsumed tail and need is how long rest must grow before another
 * packet can be complete.
 *
 * A packet declaring a remaining length over maxPacketBytes is left out, as
 * soon as its header is read: its declared size is added to skipped, and
 * whatever part of its body is in buf is passed over. dropBytes is how many
 * more bytes of that body are still to come; the caller must drop exactly that many
 * before parsing again (rest is then empty). Throws on a malformed length.
 * @param {Buffer} buf
 * @param {number} [maxPacketBytes]
 */
export function splitPackets(buf, maxPacketBytes = DEFAULT_MAX_PACKET_BYTES) {
  /** @type {MqttPacket[]} */
  const packets = [];
  /** @type {number[]} */
  const skipped = [];
  let dropBytes = 0;
  let pos = 0;
  let need = 2;
  while (buf.length - pos >= 2) {
    let len = 0;
    let mult = 1;
    let i = pos + 1;
    let complete = false;
    for (let n = 0; n < 4 && i < buf.length; n++, i++) {
      const byte = buf.readUInt8(i);
      len += (byte & 0x7f) * mult;
      mult *= 128;
      if ((byte & 0x80) === 0) {
        complete = true;
        i++;
        break;
      }
    }
    if (!complete) {
      if (i - pos - 1 >= 4) throw new Error('malformed remaining length');
      need = buf.length - pos + 1;
      break;
    }
    if (len > maxPacketBytes) {
      skipped.push(len);
      dropBytes = Math.max(0, i + len - buf.length);
      pos = Math.min(i + len, buf.length);
      need = 2;
      continue;
    }
    if (buf.length < i + len) {
      need = i + len - pos;
      break;
    }
    const first = buf.readUInt8(pos);
    packets.push({ type: first >> 4, flags: first & 0x0f, body: buf.subarray(i, i + len) });
    pos = i + len;
    need = 2;
  }
  return { packets, rest: buf.subarray(pos), need, skipped, dropBytes };
}

/**
 * Reassembles MQTT packets from the chunks a socket delivers. Chunks are held
 * as they arrive and joined once, when enough bytes are in for the next packet
 * to be complete: joining on every chunk would copy a large packet again for
 * each piece of it. The body of a packet over maxPacketBytes is dropped chunk
 * by chunk without being held, then reading resumes at the next packet.
 *
 * push(chunk) returns { packets, skipped } (see splitPackets). It throws on a
 * malformed length, which cannot be skipped past (the next packet boundary is
 * unknown), after dropping what was buffered; the caller should then drop the
 * connection.
 * @param {number} [maxPacketBytes]
 */
export function createPacketReader(maxPacketBytes = DEFAULT_MAX_PACKET_BYTES) {
  /** @type {Buffer[]} */
  let chunks = [];
  let pending = 0;
  let need = 2;
  let dropBytes = 0; // bytes of an oversized packet's body still to arrive
  /** @returns {{ packets: MqttPacket[], skipped: number[] }} */
  const nothing = () => ({ packets: [], skipped: [] });
  return {
    /**
     * @param {Buffer} chunk
     * @returns {{ packets: MqttPacket[], skipped: number[] }}
     */
    push(chunk) {
      if (dropBytes > 0) {
        if (chunk.length <= dropBytes) {
          dropBytes -= chunk.length;
          return nothing();
        }
        chunk = chunk.subarray(dropBytes);
        dropBytes = 0;
      }
      chunks.push(chunk);
      pending += chunk.length;
      if (pending < need) return nothing();
      let split;
      try {
        const [only] = chunks;
        // `&& only` only satisfies the type checker: with one chunk it is set.
        split = splitPackets(chunks.length === 1 && only ? only : Buffer.concat(chunks, pending), maxPacketBytes);
      } catch (err) {
        chunks = [];
        pending = 0;
        throw err;
      }
      // Copy the tail so a small remainder does not pin a large chunk.
      chunks = split.rest.length ? [Buffer.from(split.rest)] : [];
      pending = split.rest.length;
      need = split.need;
      dropBytes = split.dropBytes;
      return { packets: split.packets, skipped: split.skipped };
    },
  };
}

/**
 * Read a PUBLISH packet's body: its topic, QoS, packet id (null at QoS 0) and
 * payload. Throws a RangeError on a malformed header: a body too short for
 * the topic length, a topic running past the end, or a missing packet id.
 * @param {number} flags
 * @param {Buffer} body
 * @returns {{ topic: string, qos: number, packetId: number | null, payload: Buffer }}
 */
export function parsePublish(flags, body) {
  const qos = (flags >> 1) & 0x03;
  const topicLen = body.readUInt16BE(0);
  if (2 + topicLen > body.length) throw new RangeError('topic length past end of PUBLISH');
  const topic = body.subarray(2, 2 + topicLen).toString('utf8');
  let pos = 2 + topicLen;
  let packetId = null;
  if (qos > 0) {
    packetId = body.readUInt16BE(pos);
    pos += 2;
  }
  return { topic, qos, packetId, payload: body.subarray(pos) };
}

/**
 * What MqttSubscriber connects with: the broker, the login, and `topics`, the
 * topic filters to subscribe to (at least one).
 * @typedef {object} SubscriberOptions
 * @property {string | URL} url
 * @property {string} [username]
 * @property {string} [password]
 * @property {string[]} topics
 * @property {string} [clientId]
 * @property {number} [keepalive] seconds
 * @property {number} [minBackoffMs]
 * @property {number} [maxBackoffMs]
 * @property {tls.ConnectionOptions} [tlsOptions]
 * @property {boolean} [allowPlaintext]
 * @property {number} [maxPacketBytes]
 * @property {() => number} [now] the clock, in epoch ms, for the silence check
 * @property {typeof tls.connect} [connectTls] opens the TLS socket (tests
 *   stand in for it); defaults to tls.connect
 */

/**
 * What each event carries.
 * @typedef {{ connect: [], message: [topic: string, payload: Buffer], oversize: [bytes: number],
 *   close: [reason: string], error: [err: Error] }} SubscriberEvents
 */

/**
 * Events (see SubscriberEvents): 'connect', 'message' (topic, payload),
 * 'oversize' (declared bytes of a packet over maxPacketBytes that was dropped
 * unread), 'close' (reason) and 'error' (err).
 * 'close' means a connection, or an attempt at one, ended on its own and a
 * reconnect is scheduled; stop() closes without emitting it.
 * Connection errors are reported and followed by a reconnect. A filter the
 * broker refuses is reported only: retrying it would be refused again.
 * Attach an 'error' listener: an unhandled 'error' event throws.
 * @extends {EventEmitter<SubscriberEvents>}
 */
export class MqttSubscriber extends EventEmitter {
  // Connection settings and reconnect bookkeeping: read only by the class.
  /** @type {() => number} */
  #now;
  /** @type {typeof tls.connect} */
  #connectTls;
  /** @type {number} */
  #maxPacketBytes;
  /** @type {string} */
  #username;
  /** @type {string} */
  #password;
  /** @type {string} */
  #clientId;
  /** @type {number} */
  #keepalive;
  /** @type {number} */
  #minBackoffMs;
  /** @type {number} */
  #maxBackoffMs;
  /** @type {tls.ConnectionOptions} */
  #tlsOptions;
  /** @type {number} */
  #backoff;
  #stopped = false;
  /** @type {net.Socket | null} */
  #socket = null;
  /** @type {NodeJS.Timeout[]} */
  #timers = [];

  /**
   * Throws when the URL is not mqtts:// (or mqtt:// with allowPlaintext), so a
   * mistyped scheme fails at start-up instead of connecting without TLS, and
   * when there is no topic filter to subscribe to.
   * @param {SubscriberOptions} options
   */
  constructor({ url, username = '', password = '', topics, clientId, keepalive = 60, minBackoffMs = 2000, maxBackoffMs = 60000, tlsOptions = {}, allowPlaintext = false, maxPacketBytes = DEFAULT_MAX_PACKET_BYTES, now = () => Date.now(), connectTls = tls.connect }) {
    super();
    this.endpoint = brokerEndpoint(url, { allowPlaintext });
    this.#now = now;
    this.#connectTls = connectTls;
    this.#maxPacketBytes = Number.isInteger(maxPacketBytes) && maxPacketBytes > 0 ? maxPacketBytes : DEFAULT_MAX_PACKET_BYTES;
    this.#username = username;
    this.#password = password;
    if (!Array.isArray(topics) || !topics.length || !topics.every((t) => typeof t === 'string' && t)) {
      throw new TypeError('topics must be a non-empty list of MQTT topic filters');
    }
    this.topics = [...topics];
    this.#clientId = clientId ?? `chsmesh-status-${Math.random().toString(16).slice(2, 10)}`;
    this.#keepalive = keepalive;
    this.#minBackoffMs = minBackoffMs;
    this.#maxBackoffMs = maxBackoffMs;
    this.#tlsOptions = tlsOptions;
    this.#backoff = minBackoffMs;
    this.connected = false;
    this.messages = 0;
    this.oversized = 0; // packets over maxPacketBytes dropped unread
  }

  /** Connect, and keep reconnecting until stop(). Does nothing if already running. */
  start() {
    if (this.#socket || this.#timers.length) return this;
    this.#stopped = false;
    this.#open();
    return this;
  }

  /** Close the connection and cancel any reconnect. Emits no 'close'. */
  stop() {
    this.#stopped = true;
    this.#teardown('stopped');
  }

  #open() {
    const { secure, host, port } = this.endpoint;
    const socket = secure
      ? this.#connectTls({ host, port, servername: host, ...this.#tlsOptions })
      : net.connect({ host, port });
    this.#socket = socket;
    const reader = createPacketReader(this.#maxPacketBytes);
    let lastRx = this.#now();

    socket.once(secure ? 'secureConnect' : 'connect', () => {
      socket.write(connectPacket({ clientId: this.#clientId, username: this.#username, password: this.#password, keepalive: this.#keepalive }));
    });

    socket.on('data', (chunk) => {
      lastRx = this.#now();
      let split;
      try {
        split = reader.push(chunk);
      } catch (err) {
        // A malformed length: drop the connection and let the reconnect with
        // backoff run.
        this.emit('error', err instanceof Error ? err : new Error(String(err)));
        socket.destroy();
        return;
      }
      for (const size of split.skipped) {
        this.oversized++;
        this.emit('oversize', size);
      }
      for (const p of split.packets) {
        if (socket.destroyed) break;
        this.#handle(p, socket);
      }
    });

    socket.on('error', (err) => this.emit('error', err));
    socket.on('close', () => {
      if (this.#socket === socket) this.#teardown('connection closed');
    });

    this.#timers = this.#watch(socket, () => lastRx);
  }

  // Timers for one connection: PINGREQ at half the keepalive, giving up if the
  // broker goes silent, and giving up if the CONNACK never comes.
  /**
   * @param {net.Socket} socket
   * @param {() => number} lastRx
   * @returns {NodeJS.Timeout[]}
   */
  #watch(socket, lastRx) {
    const keepaliveMs = this.#keepalive * MS_PER_SECOND;
    const silenceLimitMs = keepaliveMs * SILENCE_LIMIT_KEEPALIVES;
    const ping = setInterval(() => {
      if (!this.connected) return;
      if (this.#now() - lastRx() > silenceLimitMs) {
        this.emit('error', new Error('broker stopped responding'));
        socket.destroy();
        return;
      }
      socket.write(Buffer.from([TYPE.PINGREQ << 4, 0]));
    }, keepaliveMs * PING_EVERY_KEEPALIVES);
    ping.unref();
    const connectTimeout = setTimeout(() => {
      if (!this.connected) {
        this.emit('error', new Error('timed out waiting for CONNACK'));
        socket.destroy();
      }
    }, CONNACK_TIMEOUT_MS);
    connectTimeout.unref();
    return [ping, connectTimeout];
  }

  /**
   * @param {MqttPacket} packet
   * @param {net.Socket} socket
   */
  #handle({ type, flags, body }, socket) {
    if (type === TYPE.CONNACK) {
      const rc = body[1];
      if (rc !== 0) {
        this.emit('error', new Error(`broker refused connection: ${(rc !== undefined && CONNACK_ERRORS[rc]) || `code ${rc}`}`));
        socket.destroy();
        return;
      }
      this.connected = true;
      this.#backoff = this.#minBackoffMs;
      socket.write(subscribePacket(1, this.topics));
      this.emit('connect');
    } else if (type === TYPE.SUBACK) {
      // One return code per filter, in the order they were requested.
      body.subarray(2).forEach((code, i) => {
        if (code === 0x80) this.emit('error', new Error(`subscription to ${this.topics[i]} was refused`));
      });
    } else if (type === TYPE.PUBLISH) {
      let msg;
      try {
        msg = parsePublish(flags, body);
      } catch (err) {
        // A PUBLISH whose header does not fit its body: drop the connection
        // and reconnect instead of throwing out of the socket's data handler.
        this.emit('error', new Error(`malformed PUBLISH from broker: ${err instanceof Error ? err.message : String(err)}`));
        socket.destroy();
        return;
      }
      if (msg.qos === 1 && msg.packetId !== null) socket.write(Buffer.from([TYPE.PUBACK << 4, 2, msg.packetId >> 8, msg.packetId & 0xff]));
      this.messages++;
      this.emit('message', msg.topic, msg.payload);
    }
  }

  /**
   * Close the current connection and cancel its timers, then, unless stopped,
   * schedule a reconnect and emit 'close'.
   * @param {string} reason
   */
  #teardown(reason) {
    // In Node clearTimeout cancels an interval too (the ping timer).
    for (const t of this.#timers) clearTimeout(t);
    this.#timers = [];
    const wasConnected = this.connected;
    this.connected = false;
    const socket = this.#socket;
    this.#socket = null;
    if (socket && !socket.destroyed) {
      try {
        if (wasConnected) socket.write(Buffer.from([TYPE.DISCONNECT << 4, 0]));
      } catch {
        // A courtesy DISCONNECT on a socket that is being destroyed anyway:
        // if it cannot be written there is nothing to do.
      }
      socket.destroy();
    }
    if (this.#stopped) return;
    const delay = this.#backoff;
    this.#backoff = Math.min(this.#backoff * 2, this.#maxBackoffMs);
    const retry = setTimeout(() => this.#open(), delay);
    retry.unref();
    this.#timers.push(retry);
    // After the retry is scheduled, so a listener's stop() cancels it and its
    // start() finds the subscriber already running.
    this.emit('close', reason);
  }
}
