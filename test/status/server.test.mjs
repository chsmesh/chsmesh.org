// Starts the real service (no broker needed) and checks the HTTP side: the
// summary is served from cached bytes, and a broker URL that is not TLS never
// leads to a connection.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../../services/status/server.mjs', import.meta.url));

async function freePort() {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  return port;
}

/** Run the service with only the given STATUS_* variables set. */
async function startService(vars = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chsmesh-status-test-'));
  const port = await freePort();
  const env = { PATH: process.env.PATH, PORT: String(port), STATUS_DATA_DIR: dir, ...vars };
  const child = spawn(process.execPath, [SERVER], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  const output = new EventEmitter();
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (d) => {
      log += d;
      output.emit('data');
    });
  }
  /** Resolves once the service has logged a line matching `re`. */
  const logged = (re) =>
    new Promise((resolve) => {
      const check = () => {
        if (!re.test(log)) return;
        output.off('data', check);
        resolve();
      };
      output.on('data', check);
      check();
    });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try {
      await fetch(`${base}/healthz`);
      break;
    } catch (err) {
      if (i > 100 || child.exitCode !== null) throw new Error(`service did not start: ${err.message}\n${log}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  const stop = async ({ keepDir = false } = {}) => {
    const exited = new Promise((r) => child.once('exit', r));
    child.kill('SIGTERM');
    await exited;
    if (!keepDir) fs.rmSync(dir, { recursive: true, force: true });
  };
  return { base, dir, stop, log: () => log, logged };
}

test('the summary is served from cached bytes and keeps its public shape', async () => {
  const svc = await startService();
  try {
    const first = await fetch(`${svc.base}/api/status/summary`);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(first.headers.get('cache-control'), 'public, max-age=30');
    const body = Buffer.from(await first.arrayBuffer());
    assert.equal(Number(first.headers.get('content-length')), body.length);

    const summary = JSON.parse(body.toString('utf8'));
    for (const key of ['generatedAt', 'collectorSince', 'lastMessageAt', 'scope', 'totals', 'roles', 'hops', 'hourly', 'blockHours', 'infrastructure', 'gateways', 'nodes', 'collector']) {
      assert.ok(key in summary, `summary.${key}`);
    }
    assert.deepEqual(summary.collector, { mqtt: 'disabled', feeders: false });
    assert.equal(summary.totals.activeNodes, 0);
    assert.equal(summary.totals.nodesListed, 0);
    assert.ok(summary.infrastructure.length > 0);

    // Inside the 15 s cache window every request gets the same bytes.
    const again = await Promise.all(Array.from({ length: 20 }, () => fetch(`${svc.base}/api/status/summary`).then((r) => r.arrayBuffer())));
    for (const b of again) assert.ok(Buffer.from(b).equals(body));

    const head = await fetch(`${svc.base}/api/status/summary`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(Number(head.headers.get('content-length')), body.length);

    assert.equal((await fetch(`${svc.base}/nope`)).status, 404);
    assert.equal((await fetch(`${svc.base}/api/status/summary`, { method: 'POST' })).status, 405);
    assert.deepEqual((await (await fetch(`${svc.base}/healthz`)).json()).ok, true);
  } finally {
    await svc.stop();
  }
});

test('state is saved on shutdown, leaving no temporary file', async () => {
  const svc = await startService();
  try {
    assert.deepEqual(fs.readdirSync(svc.dir), [], 'nothing is written before the first save');
    await svc.stop({ keepDir: true });
    assert.deepEqual(fs.readdirSync(svc.dir), ['status-state.json']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(svc.dir, 'status-state.json'), 'utf8')).version, 1);
  } finally {
    fs.rmSync(svc.dir, { recursive: true, force: true });
  }
});

test('a broker URL that is not mqtts:// never connects, and the password is not sent or logged', async () => {
  // A listener standing in for the broker: nothing may ever connect to it.
  let connections = 0;
  const broker = net.createServer((sock) => {
    connections++;
    sock.destroy();
  });
  await new Promise((r) => broker.listen(0, '127.0.0.1', r));
  const { port } = broker.address();
  try {
    for (const url of [`mqtt://127.0.0.1:${port}`, `ssl://127.0.0.1:${port}`, `tls://127.0.0.1:${port}`, 'not a url']) {
      const svc = await startService({ STATUS_MQTT_URL: url, STATUS_MQTT_PASSWORD: 'hunter2-secret' });
      try {
        // The refusal is logged before the service listens; 'disabled' means
        // no client exists at all, so nothing can connect later either.
        await svc.logged(/STATUS_MQTT_URL: .*The collector will not connect/);
        const health = await (await fetch(`${svc.base}/healthz`)).json();
        assert.equal(health.mqtt, 'disabled', url);
        assert.ok(!svc.log().includes('hunter2-secret'), url);
      } finally {
        await svc.stop();
      }
    }
    assert.equal(connections, 0);

    // With the explicit opt-in, mqtt:// is used (and warned about).
    const svc = await startService({ STATUS_MQTT_URL: `mqtt://127.0.0.1:${port}`, STATUS_MQTT_PASSWORD: 'hunter2-secret', STATUS_MQTT_ALLOW_PLAINTEXT: '1' });
    try {
      for (let i = 0; i < 40 && connections === 0; i++) await new Promise((r) => setTimeout(r, 50));
      assert.ok(connections >= 1);
      assert.match(svc.log(), /STATUS_MQTT_ALLOW_PLAINTEXT=1: connecting without TLS/);
      assert.equal((await (await fetch(`${svc.base}/healthz`)).json()).mqtt, 'connecting');
    } finally {
      await svc.stop();
    }
  } finally {
    broker.close();
  }
});

test('unusable limits in the environment are ignored with a warning', async () => {
  const svc = await startService({ STATUS_MAX_NODES: 'many', STATUS_MAX_SNAPSHOT_NODES: '0', STATUS_POSITION_BOUNDS: '1,2,3', STATUS_MQTT_MAX_PACKET_BYTES: '-1' });
  try {
    assert.equal((await fetch(`${svc.base}/api/status/summary`)).status, 200);
    for (const name of ['STATUS_MAX_NODES', 'STATUS_MAX_SNAPSHOT_NODES', 'STATUS_POSITION_BOUNDS', 'STATUS_MQTT_MAX_PACKET_BYTES']) {
      assert.match(svc.log(), new RegExp(`${name}: ignoring`), name);
    }
  } finally {
    await svc.stop();
  }
});
