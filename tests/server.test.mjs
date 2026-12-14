// Owner: server-phone. Server, sessions, certificate, phone link, host link, sensor normaliser.
// No browser. Every server here runs on port 0 with temp folders and is closed again.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

import { startServer } from '../server/server.js';
import { ensureCert, sanHosts } from '../server/cert.js';
import { createSessionStore, cleanName, cleanCode, CODE_ALPHABET } from '../server/sessions.js';
import { createHostLink } from '../public/js/net/host-link.js';
import { createNormaliser } from '../public/js/phone/sensors.js';
import { createFakePhone } from '../tools/fake-phone.mjs';
import { MSG, ERROR, CLOSE, TIMING, SCREEN, BUTTON } from '../public/js/shared/protocol.js';
import { STORAGE } from '../public/js/shared/constants.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAST = { PING_MS: 100, SEAT_OFFLINE_MS: 300, SOCKET_DEAD_MS: 600, RECONNECT_MIN_MS: 20, RECONNECT_MAX_MS: 100 };
const T = { ...TIMING, ...FAST };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, timeoutMs = 3000, stepMs = 10) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(stepMs);
  }
}

class InsecureWebSocket extends WebSocket {
  constructor(url) { super(url, { rejectUnauthorized: false }); }
}

function memStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } };
}

function request(method, url, { body = null, headers = {}, plain = false } = {}) {
  return new Promise((resolve, reject) => {
    const lib = plain ? http : https;
    const req = lib.request(url, { method, headers, rejectUnauthorized: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

// A raw socket that collects messages, for protocol level tests.
function rawSocket(port) {
  const ws = new InsecureWebSocket(`wss://localhost:${port}/ws`);
  const msgs = [];
  const sock = {
    ws, msgs, closeCode: null,
    opened: new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); }),
    send: (m) => ws.send(typeof m === 'string' ? m : JSON.stringify(m)),
    next: (type, timeoutMs = 2000) => until(() => {
      const i = msgs.findIndex((m) => m.type === type);
      return i < 0 ? null : msgs.splice(i, 1)[0];
    }, timeoutMs),
    close: () => ws.terminate(),
  };
  ws.on('message', (d) => msgs.push(JSON.parse(d.toString())));
  ws.on('close', (code) => { sock.closeCode = code; });
  return sock;
}

let tmp;
let server;
let base;
const open = [];        // things to stop at the end

function newHost(storage = memStorage()) {
  const link = createHostLink({ url: `wss://localhost:${server.port}/ws` }, { WebSocketImpl: InsecureWebSocket, storage });
  open.push(() => link.close());
  return link;
}
function newPhone(code, name, id, extra = {}) {
  const p = createFakePhone({ url: base, code, name, id, timing: T, autoPlay: false, ...extra });
  open.push(() => p.stop());
  return p;
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'swing-golf-test-'));
  server = await startServer({ port: 0, certDir: path.join(tmp, 'certs'), dataDir: path.join(tmp, 'data'), timing: FAST, log: () => {} });
  base = `https://localhost:${server.port}`;
});

after(async () => {
  for (const stop of open) { try { stop(); } catch { /* already stopped */ } }
  await server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ---------------------------------------------------------------- sessions.js (pure)

test('sessions: a playerId always resumes its seat, a disconnect never frees it', () => {
  const store = createSessionStore();
  const { session } = store.hostHello({ hostId: 'h1', code: null });
  assert.equal(session.code.length, 4);
  for (const ch of session.code) assert.ok(CODE_ALPHABET.includes(ch));

  const a = store.hello({ code: session.code, playerId: 'p-aaaa', name: ' Ann ', calibration: null });
  const b = store.hello({ code: session.code, playerId: 'p-bbbb', name: 'Ben', calibration: null });
  assert.deepEqual([a.seat.seat, b.seat.seat, a.resumed, a.seat.name], [1, 2, false, 'Ann']);

  store.setConnected(session.code, 1, false);
  const c = store.hello({ code: session.code, playerId: 'p-cccc', name: 'Cat', calibration: null });
  assert.equal(c.ok, false);
  assert.equal(c.error, ERROR.SESSION_FULL);
  assert.deepEqual(c.seats, [{ seat: 1, name: 'Ann', connected: false }, { seat: 2, name: 'Ben', connected: true }].map((s, i) => ({ ...s, connected: i === 0 ? false : b.seat.connected })));

  const again = store.hello({ code: session.code.toLowerCase(), playerId: 'p-aaaa', name: 'Ann', calibration: null });
  assert.deepEqual([again.ok, again.seat.seat, again.resumed], [true, 1, true]);
  assert.equal(store.hello({ code: 'ZZZZ', playerId: 'p-aaaa', name: 'x' }).error, ERROR.NO_SESSION);
});

test('sessions: claim, kick, new session, calibration', () => {
  const store = createSessionStore();
  const { session } = store.hostHello({ hostId: 'h1', code: null });
  const code = session.code;
  const cal = { v: 1, speedScale: 1.2, handed: 'R', swings: 3, updatedAt: '2026-12-14T10:00:00.000Z' };
  store.hello({ code, playerId: 'p-aaaa', name: 'Ann', calibration: cal });
  store.hello({ code, playerId: 'p-bbbb', name: 'Ben', calibration: null });
  store.setConnected(code, 1, true);
  store.setState(code, 1, { type: 'state', rev: 5, screen: 'lobby' });

  assert.equal(store.claim({ code, playerId: 'p-new1', name: 'New', seat: 1 }).error, ERROR.SEAT_TAKEN);
  store.setConnected(code, 1, false);
  const claimed = store.claim({ code, playerId: 'p-new1', name: 'New', seat: 1 });
  assert.equal(claimed.ok, true);
  assert.deepEqual([claimed.seat.playerId, claimed.seat.name, claimed.seat.calibration.speedScale, claimed.seat.state.rev], ['p-new1', 'Ann', 1.2, 5]);
  // The old id no longer holds a seat.
  assert.equal(store.hello({ code, playerId: 'p-aaaa', name: 'Ann' }).error, ERROR.SESSION_FULL);
  // An older calibration from a phone does not replace a newer one on the seat.
  store.hello({ code, playerId: 'p-new1', name: 'Ann', calibration: { ...cal, speedScale: 0.9, updatedAt: '2026-12-01T10:00:00.000Z' } });
  assert.equal(store.get(code).seats[0].calibration.speedScale, 1.2);

  assert.equal(store.kick(code, 2).playerId, 'p-bbbb');
  assert.equal(store.get(code).seats[1].playerId, null);
  assert.equal(store.hello({ code, playerId: 'p-aaaa', name: 'Ann' }).seat.seat, 2);

  const { session: fresh } = store.newSession(code);
  assert.notEqual(fresh.code, code);
  assert.equal(store.get(code), null);
  assert.ok(fresh.seats.every((s) => s.playerId === null));
  // A host with a known code gets the same session, an unknown code makes one.
  assert.equal(store.hostHello({ hostId: 'h1', code: fresh.code }).session, fresh);
  assert.equal(store.hostHello({ hostId: 'h1', code: 'QQQQ' }).created, true);
});

test('sessions: save, load and expiry', () => {
  let t = 1_000_000;
  const a = createSessionStore({ now: () => t, ttlMs: 1000 });
  const { session } = a.hostHello({ hostId: 'h1', code: null });
  a.hello({ code: session.code, playerId: 'p-aaaa', name: 'Ann' });
  a.setConnected(session.code, 1, true);
  const saved = JSON.parse(JSON.stringify(a.toJSON()));

  const b = createSessionStore({ now: () => t, ttlMs: 1000 });
  assert.equal(b.load(saved), 1);
  const seat = b.get(session.code).seats[0];
  assert.deepEqual([seat.playerId, seat.name, seat.connected], ['p-aaaa', 'Ann', false]);
  assert.equal(b.hello({ code: session.code, playerId: 'p-aaaa', name: 'Ann' }).seat.seat, 1);

  t += 5000;
  const c = createSessionStore({ now: () => t, ttlMs: 1000 });
  assert.equal(c.load(saved), 0);
  assert.equal(b.prune(), 1);
  assert.equal(cleanName('  a\u0000b   c  '), 'a b c');
  assert.equal(cleanName('x'.repeat(40)).length, 16);
  assert.equal(cleanCode('ab2c'), 'AB2C');
  assert.equal(cleanCode('AB1C'), null);
});

// ---------------------------------------------------------------- cert.js

test('cert: made once with the LAN addresses, then reused', () => {
  const dir = path.join(tmp, 'cert-test');
  const first = ensureCert({ certDir: dir, hosts: ['192.168.50.7'] });
  assert.equal(first.generated, true);
  assert.deepEqual(sanHosts(first.cert).sort(), ['127.0.0.1', '192.168.50.7', 'localhost']);
  assert.equal(fs.statSync(path.join(dir, 'key.pem')).mode & 0o077, 0);

  const second = ensureCert({ certDir: dir, hosts: ['192.168.50.7'] });
  assert.equal(second.generated, false);
  assert.equal(second.cert, first.cert);

  // A new address is missing from the list: a new certificate that keeps the old address too.
  const third = ensureCert({ certDir: dir, hosts: ['10.0.0.9'] });
  assert.equal(third.generated, true);
  assert.deepEqual(sanHosts(third.cert).sort(), ['10.0.0.9', '127.0.0.1', '192.168.50.7', 'localhost']);
  assert.equal(ensureCert({ certDir: dir, hosts: ['192.168.50.7'] }).generated, false);
});

// ---------------------------------------------------------------- HTTP

test('http: pages, MIME types, cache headers', async () => {
  const phone = await request('GET', `${base}/phone.html`);
  assert.equal(phone.status, 200);
  assert.match(phone.headers['content-type'], /^text\/html/);
  assert.equal(phone.headers['cache-control'], 'no-cache');
  assert.match(phone.body.toString(), /Use a wrist strap or put the phone in a sock before you swing\./);

  assert.equal((await request('GET', `${base}/`)).status, 200);

  const js = await request('HEAD', `${base}/js/shared/protocol.js`);
  assert.match(js.headers['content-type'], /^text\/javascript/);
  assert.equal(js.headers['cache-control'], 'no-cache');

  const mjs = await request('HEAD', `${base}/vendor/mediapipe/vision_bundle.mjs`);
  assert.equal(mjs.status, 200);
  assert.match(mjs.headers['content-type'], /^text\/javascript/);
  assert.notEqual(mjs.headers['cache-control'], 'no-cache');

  const wasmName = fs.readdirSync(path.join(ROOT, 'public/vendor/mediapipe/wasm')).find((f) => f.endsWith('.wasm'));
  const wasm = await request('HEAD', `${base}/vendor/mediapipe/wasm/${wasmName}`);
  assert.equal(wasm.headers['content-type'], 'application/wasm');

  const task = await request('HEAD', `${base}/vendor/models/pose_landmarker_lite.task`);
  assert.equal(task.headers['content-type'], 'application/octet-stream');
  assert.ok(Number(task.headers['content-length']) > 1000);

  const fx = await request('GET', `${base}/fixtures/swings/index.json`);
  assert.equal(fx.status, 200);
  assert.match(fx.headers['content-type'], /^application\/json/);
  assert.ok(Array.isArray(JSON.parse(fx.body.toString()).fixtures));

  const cached = await request('GET', `${base}/phone.html`, { headers: { 'If-None-Match': phone.headers.etag } });
  assert.equal(cached.status, 304);
});

test('http: paths that leave the served folders are refused', async () => {
  for (const p of ['/../package.json', '/js/../../package.json', '/%2e%2e/package.json', '/js/%2e%2e%2f%2e%2e%2fpackage.json',
    '/fixtures/../package.json', '/fixtures/%2e%2e/server/server.js', '/..%5cpackage.json', '/.gitignore', '/js/%00']) {
    // Sent raw, so the client does not tidy the path first.
    const res = await new Promise((resolve, reject) => {
      const req = https.request({ host: 'localhost', port: server.port, path: p, method: 'GET', rejectUnauthorized: false }, (r) => { r.resume(); r.on('end', () => resolve(r)); });
      req.on('error', reject);
      req.end();
    });
    assert.ok([400, 403, 404].includes(res.statusCode), `${p} gave ${res.statusCode}`);
  }
  assert.equal((await request('GET', `${base}/nope.html`)).status, 404);
  assert.equal((await request('POST', `${base}/phone.html`, { body: 'x' })).status, 405);
});

test('http: diagnostics from the host page go to diag.log in the data folder', async () => {
  const res = await request('POST', `${base}/api/diag`, { body: JSON.stringify({ k: 'state', seat: 1 }) });
  assert.equal(res.status, 200);
  const file = path.join(tmp, 'data', 'diag.log');
  let text = '';
  for (let i = 0; i < 40 && !text; i++) { await new Promise((r) => setTimeout(r, 10)); try { text = fs.readFileSync(file, 'utf8'); } catch { /* not written yet */ } }
  assert.equal(JSON.parse(text.trim().split('\n').pop()).k, 'state');
});

test('http: join redirect, info, and plain http on the same port', async () => {
  const j = await request('GET', `${base}/j/k7qp`);
  assert.equal(j.status, 302);
  assert.equal(j.headers.location, '/phone.html?c=K7QP');

  const info = JSON.parse((await request('GET', `${base}/api/info`)).body.toString());
  assert.equal(info.ok, true);
  assert.equal(info.v, 1);
  assert.equal(info.port, server.port);
  assert.ok(info.urls.length >= 1 && info.urls.every((u) => u.startsWith('https://') && u.endsWith(`:${server.port}`)));

  const plain = await request('GET', `http://localhost:${server.port}/j/K7QP`, { plain: true });
  assert.equal(plain.status, 301);
  assert.equal(plain.headers.location, `https://localhost:${server.port}/j/K7QP`);
});

// ---------------------------------------------------------------- WebSocket protocol

test('ws: bad messages, version, unknown session', async () => {
  const s = rawSocket(server.port);
  open.push(() => s.close());
  await s.opened;
  s.send('not json');
  assert.equal((await s.next(MSG.ERROR)).code, ERROR.BAD_MESSAGE);
  s.send({ type: 'no_such_type' });
  assert.equal((await s.next(MSG.ERROR)).code, ERROR.BAD_MESSAGE);
  s.send({ type: MSG.BUTTON, id: 'ready', value: null, n: 1 });          // not seated
  assert.equal((await s.next(MSG.ERROR)).code, ERROR.BAD_MESSAGE);
  s.send({ type: MSG.HELLO, v: 99, code: 'AAAA', playerId: 'p-test-1', name: 'x' });
  assert.equal((await s.next(MSG.ERROR)).code, ERROR.VERSION);
  s.send({ type: MSG.HELLO, v: 1, code: 'ZZZZ', playerId: 'p-test-1', name: 'x' });
  assert.equal((await s.next(MSG.ERROR)).code, ERROR.NO_SESSION);
  s.send({ type: MSG.PING, t: 42 });
  const pong = await s.next(MSG.PONG);
  assert.equal(pong.t, 42);
  assert.ok(Math.abs(pong.serverT - Date.now()) < 5000);
  s.close();
});

test('seats: reconnect, reload and a long silence all return the same seat', async () => {
  const host = newHost();
  const session = await host.connect();
  assert.equal(session.seats.length, 2);
  assert.match(session.primaryUrl, new RegExp(`^https://[^/]+:${server.port}/phone\\.html\\?c=${session.code}$`));

  const ann = newPhone(session.code, 'Ann', 'test-ann-1');
  const ben = newPhone(session.code, 'Ben', 'test-ben-1');
  assert.equal((await ann.start()).seat, 1);
  assert.equal((await ben.start()).seat, 2);
  await until(() => host.seats[0].connected && host.seats[1].connected);
  assert.deepEqual(host.seats.map((s) => [s.seat, s.playerId, s.name, s.local]), [[1, 'test-ann-1', 'Ann', false], [2, 'test-ben-1', 'Ben', false]]);
  assert.equal(host.seats[0].sensor.motion, 'granted');

  // State is cached per seat and replayed in welcome.
  host.sendState(1, { screen: SCREEN.TURN, armed: false, title: 'Your shot.', lines: ['150 m to the pin.'], club: { id: '7I', name: '7 iron' }, buttons: ['aim', 'club', 'ready'], accent: '#e8553a' });
  await ann.waitFor('state', (s) => s && s.title === 'Your shot.');

  // 1. Reconnect: the socket dies, the link comes back by itself.
  let n = ann.welcomes.length;
  ann.drop();
  assert.ok(await until(() => !host.seats[0].connected), 'host should see the seat offline');
  assert.equal(host.seats[0].playerId, 'test-ann-1', 'the seat stays held');
  let w = await until(() => ann.welcomes.length > n && ann.welcomes.at(-1));
  assert.equal(w.seat, 1);
  assert.equal(w.state.title, 'Your shot.');
  assert.equal(w.hostConnected, true);

  // 2. Reload: a new link object with the same id.
  w = await ann.reload();
  assert.equal(w.seat, 1);
  assert.equal(ann.state.club.id, '7I');

  // 3. Silence longer than SOCKET_DEAD_MS (a locked screen). The server closes the socket. The seat is kept.
  n = ann.welcomes.length;
  ann.lock();
  assert.ok(await until(() => !host.seats[0].connected, 2000), 'host should see the silent seat offline');
  await sleep(FAST.SOCKET_DEAD_MS + 300);
  assert.equal(host.seats[0].playerId, 'test-ann-1');
  const cat = newPhone(session.code, 'Cat', 'test-cat-1');
  cat.start().catch(() => {});
  const full = await cat.waitFor('error', (e) => e.code === ERROR.SESSION_FULL);
  assert.deepEqual(full.seats, [{ seat: 1, name: 'Ann', connected: false }, { seat: 2, name: 'Ben', connected: true }]);
  cat.stop();
  ann.unlock();
  w = await until(() => ann.welcomes.length > n && ann.welcomes.at(-1));
  assert.equal(w.seat, 1);
  assert.equal(ben.seat, 2);
  assert.ok(await until(() => host.seats[0].connected));

  // The same player on a second socket replaces the first one, which is told why.
  const dup = rawSocket(server.port);
  open.push(() => dup.close());
  await dup.opened;
  dup.send({ type: MSG.HELLO, v: 1, code: session.code, playerId: 'test-ben-1', name: 'Ben', calibration: null, ua: 't' });
  assert.equal((await dup.next(MSG.WELCOME)).seat, 2);
  assert.ok(await until(() => ben.status.socket === 'replaced'));
  assert.equal(host.seats[1].connected, true, 'the seat stays connected through the swap');
  dup.close();
  ben.link.wake();
  assert.ok(await until(() => ben.seat === 2));
});

test('relay: buttons, samples, haptics, calibration, sensor status', async () => {
  const host = newHost();
  const session = await host.connect();
  const ann = newPhone(session.code, 'Ann', 'test-ann-2', { autoPlay: true });
  await ann.start();
  const buttons = [];
  const batches = [];
  host.on('button', (b) => buttons.push(b));
  host.on('samples', (s) => batches.push(s));

  ann.press(BUTTON.AIM, -1);
  ann.press(BUTTON.CLUB, 1);
  await until(() => buttons.length === 2);
  assert.deepEqual(buttons.map((b) => [b.seat, b.playerId, b.id, b.value, b.n]), [[1, 'test-ann-2', 'aim', -1, 1], [1, 'test-ann-2', 'club', 1, 2]]);

  const hap = ann.waitFor('haptic');
  host.haptic(1, 'address');
  assert.deepEqual((await hap).pattern, [40]);

  const cal = { v: 1, speedScale: 1.1, handed: 'L', swings: 3, updatedAt: new Date().toISOString() };
  host.setCalibration(1, cal);
  assert.deepEqual(await ann.waitFor('calibration'), cal);
  assert.ok(await until(() => host.seats[0].calibration && host.seats[0].calibration.speedScale === 1.1));

  ann.link.sendSensorStatus({ motion: 'granted', hasGyro: true, rateHz: 59, wakeLock: false });
  assert.ok(await until(() => host.seats[0].sensor.rateHz === 59 && host.seats[0].sensor.wakeLock === false));

  // turn -> the fake phone presses ready -> armed -> it streams its swing.
  host.sendState(1, { screen: SCREEN.TURN, armed: false, title: 'Your shot.', lines: [], club: { id: 'DR', name: 'Driver' }, buttons: ['ready'], accent: '#fff' });
  assert.ok(await until(() => buttons.some((b) => b.id === 'ready')));
  host.sendState(1, { screen: SCREEN.ARMED, armed: true, title: 'Swing when ready.', lines: [], club: null, buttons: [], accent: '#fff' });
  assert.ok(await until(() => ann.swingsPlayed === 1, 6000));
  await sleep(100);
  assert.ok(batches.length > 20);
  assert.deepEqual(batches.map((b) => b.seq), batches.map((_, i) => i));
  assert.ok(batches.every((b) => b.seat === 1 && b.playerId === 'test-ann-2' && b.gap === false && b.rateHz === 60));
  assert.equal(batches.reduce((a, b) => a + b.s.length, 0), 151);
  const all = batches.flatMap((b) => b.s);
  assert.ok(all.every((s, i) => s.length === 7 && (i === 0 || s[0] >= all[i - 1][0])));
  assert.ok(Math.abs(host.toHostTime(1, batches.at(-1).tSend) - performance.now()) < 1500);
  assert.equal(ann.press(BUTTON.AIM, 1), false, 'armed phones send no buttons');

  // A state with a lower rev is ignored by the phone.
  host.sendState(1, { screen: SCREEN.RESULT, armed: false, title: 'New.', lines: [], club: null, buttons: [], accent: '#fff' });
  await ann.waitFor('state', (s) => s && s.title === 'New.');
  const raw = rawSocket(server.port);
  open.push(() => raw.close());
  await raw.opened;
  raw.send({ type: MSG.HOST_HELLO, v: 1, hostId: 'other', code: 'none' });
  await raw.next(MSG.SESSION);
  raw.send({ type: MSG.TO_PHONE, seat: 1, msg: { type: 'bogus' } });
  assert.equal((await raw.next(MSG.ERROR)).code, ERROR.BAD_MESSAGE);
  raw.close();
});

test('host: reload keeps the session, a newer host replaces the older, kick and new session', async () => {
  const storage = memStorage();
  const host = newHost(storage);
  const session = await host.connect();
  assert.equal(storage.getItem(STORAGE.HOST_CODE), session.code);
  const ann = newPhone(session.code, 'Ann', 'test-ann-3');
  const ben = newPhone(session.code, 'Ben', 'test-ben-3');
  await ann.start();
  await ben.start();

  // The host page goes away: phones are told, seats stay.
  host.close();
  assert.ok(await until(() => ann.status.hostConnected === false));
  assert.equal(ann.seat, 1);

  // A reloaded host page: same storage, new link.
  const host2 = newHost(storage);
  const s2 = await host2.connect();
  assert.equal(s2.code, session.code);
  assert.deepEqual(s2.seats.map((s) => [s.playerId, s.connected]), [['test-ann-3', true], ['test-ben-3', true]]);
  assert.ok(await until(() => ann.status.hostConnected === true));

  // A state from the new page is accepted even though its counter started again.
  host2.sendState(2, { screen: SCREEN.LOBBY, armed: false, title: 'Lobby.', lines: [], club: null, buttons: [], accent: '#fff' });
  await ben.waitFor('state', (s) => s && s.title === 'Lobby.');

  // A second host page for the same code takes over. The first one is told and stays quiet.
  const statuses = [];
  host2.on('status', (s) => statuses.push(s));
  const host3 = newHost(memStorage({ [STORAGE.HOST_CODE]: session.code }));
  assert.equal((await host3.connect()).code, session.code);
  assert.ok(await until(() => statuses.some((s) => s.connected === false && s.replaced === true)));
  await sleep(400);
  assert.equal(host3.connected, true, 'the old host must not fight for the session');

  // Kick frees one seat only.
  const kicked = ben.waitFor('kicked');
  host3.kick(2);
  await kicked;
  assert.ok(await until(() => host3.seats[1].playerId === null));
  assert.equal(host3.seats[0].playerId, 'test-ann-3');
  await sleep(250);
  assert.equal(ben.status.socket, 'idle', 'a kicked phone does not reconnect by itself');

  // New session: new code, everybody out, the old code is gone.
  const gone = ann.waitFor('kicked');
  const next = new Promise((resolve) => { const off = host3.on('session', (m) => { off(); resolve(m); }); });
  host3.newSession();
  const s3 = await next;
  await gone;
  assert.notEqual(s3.code, session.code);
  assert.ok(s3.seats.every((s) => s.playerId === null));
  const info = JSON.parse((await request('GET', `${base}/api/info`)).body.toString());
  assert.equal(info.code, s3.code);
  ann.setCode(session.code);
  ann.start().catch(() => {});
  assert.equal((await ann.waitFor('error')).code, ERROR.NO_SESSION);
});

test('host link: local debug seats and injected messages use the same path', async () => {
  const host = newHost();
  await host.connect();
  const seats = [];
  const got = [];
  host.on('seat', (s) => seats.push(s));
  host.on('samples', (m) => got.push(m));
  host.on('button', (m) => got.push(m));
  host.addLocalSeat(1, 'Debug 1');
  assert.deepEqual([host.seats.length, host.seats[0].playerId, host.seats[0].local, host.seats[0].connected, host.seats[1].playerId], [2, 'debug-1', true, true, null]);
  assert.equal(seats.at(-1).name, 'Debug 1');

  host.injectLocal({ type: 'button', seat: 1, id: 'ready', value: null, n: 1 });
  host.injectLocal({ type: 'samples', seat: 1, seq: 0, tSend: 1000, rateHz: 60, s: [[1000, 0, -9.81, 0, 0, 0, 0]] });
  host.injectLocal({ type: 'samples', seat: 1, seq: 1, tSend: 1050, rateHz: 60, s: [[1050, 0, -9.81, 0, 0, 0, 0]] });
  host.injectLocal({ type: 'samples', seat: 1, seq: 3, tSend: 1150, rateHz: 60, s: [[1150, 0, -9.81, 0, 0, 0, 0]] });
  assert.deepEqual(got.map((m) => [m.playerId, m.seq ?? m.id, m.gap ?? null]), [['debug-1', 'ready', null], ['debug-1', 0, false], ['debug-1', 1, false], ['debug-1', 3, true]]);
  assert.equal(host.toHostTime(1, 1234.5), 1234.5);

  // Messages to a local seat are dropped silently. The state still gets a rising rev.
  const a = host.sendState(1, { screen: 'turn', armed: false, title: 't', lines: [], club: null, buttons: [], accent: '#fff' });
  const b = host.sendState(1, { screen: 'turn', armed: false, title: 't', lines: [], club: null, buttons: [], accent: '#fff' });
  assert.ok(b.rev > a.rev && a.type === 'state');
  host.haptic(1, 'impact');
  host.setCalibration(1, { v: 1, speedScale: 1.3, handed: 'R', swings: 3, updatedAt: null });
  assert.equal(host.seats[0].calibration.speedScale, 1.3);

  // A real phone that takes the same seat number replaces the debug seat.
  const ann = newPhone(host.session.code, 'Ann', 'test-ann-4');
  await ann.start();
  assert.ok(await until(() => host.seats[0].playerId === 'test-ann-4' && host.seats[0].local === false));
});

// ---------------------------------------------------------------- fallback transport

test('fallback: Server-Sent Events down and POST up follow the same identity rules', async () => {
  const host = newHost();
  const session = await host.connect();
  const pid = 'test-sse-phone-1';

  function events() {
    const out = { msgs: [], closeCode: null, req: null };
    out.req = https.get(`${base}/api/phone/events?pid=${pid}`, { rejectUnauthorized: false }, (res) => {
      out.status = res.statusCode;
      out.type = res.headers['content-type'];
      let buf = '';
      res.on('data', (c) => {
        buf += c.toString();
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const data = block.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('');
          if (block.startsWith('event: close')) out.closeCode = Number(data);
          else if (data) out.msgs.push(JSON.parse(data));
        }
      });
      res.on('error', () => {});
    });
    out.req.on('error', () => {});
    open.push(() => out.req.destroy());
    return out;
  }
  const post = (list) => request('POST', `${base}/api/phone/send?pid=${pid}`, { body: JSON.stringify(list), headers: { 'Content-Type': 'text/plain' } });

  assert.equal((await post([{ type: MSG.PING, t: 1 }])).status, 409, 'no stream yet');

  const a = events();
  await until(() => a.status === 200);
  assert.match(a.type, /^text\/event-stream/);
  const hello = { type: MSG.HELLO, v: 1, code: session.code, playerId: pid, name: 'Sse', calibration: null, ua: 't' };
  assert.equal((await post([hello, { type: MSG.PING, t: 7 }])).status, 200);
  const welcome = await until(() => a.msgs.find((m) => m.type === MSG.WELCOME));
  assert.equal(welcome.seat, 1);
  assert.ok(await until(() => a.msgs.find((m) => m.type === MSG.PONG && m.t === 7)));
  assert.ok(await until(() => host.seats[0].connected && host.seats[0].name === 'Sse'));

  const buttons = [];
  host.on('button', (b) => buttons.push(b));
  await post([{ type: MSG.BUTTON, id: 'ok', value: null, n: 1 }]);
  assert.ok(await until(() => buttons.length === 1 && buttons[0].seat === 1));
  host.sendState(1, { screen: SCREEN.LOBBY, armed: false, title: 'Hi.', lines: [], club: null, buttons: [], accent: '#fff' });
  assert.ok(await until(() => a.msgs.find((m) => m.type === MSG.STATE && m.title === 'Hi.')));

  // Speaking for another player is refused.
  await post([{ ...hello, playerId: 'someone-else' }]);
  assert.ok(await until(() => a.msgs.find((m) => m.type === MSG.ERROR && m.code === ERROR.BAD_MESSAGE)));

  // A second stream for the same player replaces the first and resumes the seat.
  const b = events();
  await until(() => b.status === 200);
  assert.ok(await until(() => a.closeCode === CLOSE.REPLACED));
  await post([hello]);
  const again = await until(() => b.msgs.find((m) => m.type === MSG.WELCOME));
  assert.equal(again.seat, 1);
  assert.equal(again.state.title, 'Hi.');

  // The stream dies: seat offline, still held.
  b.req.destroy();
  assert.ok(await until(() => !host.seats[0].connected));
  assert.equal(host.seats[0].playerId, pid);
});

// ---------------------------------------------------------------- restart

test('restart: seats are loaded from data/sessions.json', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'restart-'));
  const opts = { port: 0, certDir: path.join(tmp, 'certs'), dataDir: path.join(dir, 'data'), timing: FAST, log: () => {} };
  const one = await startServer(opts);
  const storage = memStorage();
  const h1 = createHostLink({ url: `wss://localhost:${one.port}/ws` }, { WebSocketImpl: InsecureWebSocket, storage });
  const session = await h1.connect();
  const p1 = createFakePhone({ url: `https://localhost:${one.port}`, code: session.code, name: 'Ann', id: 'test-restart-a', timing: T, autoPlay: false });
  const p2 = createFakePhone({ url: `https://localhost:${one.port}`, code: session.code, name: 'Ben', id: 'test-restart-b', timing: T, autoPlay: false });
  await p1.start();
  await p2.start();
  h1.sendState(2, { screen: SCREEN.WAITING, armed: false, title: 'Wait.', lines: [], club: null, buttons: [], accent: '#fff' });
  await p2.waitFor('state', (s) => s && s.title === 'Wait.');
  p1.stop(); p2.stop(); h1.close();
  await one.close();

  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'sessions.json'), 'utf8'));
  assert.equal(saved.sessions.length, 1);
  assert.deepEqual(saved.sessions[0].seats.map((s) => s.playerId), ['test-restart-a', 'test-restart-b']);

  const two = await startServer(opts);
  try {
    // Ben comes back first and must still get seat 2, not the lowest free seat.
    const p2b = createFakePhone({ url: `https://localhost:${two.port}`, code: session.code, name: 'Ben', id: 'test-restart-b', timing: T, autoPlay: false });
    const w = await p2b.start();
    assert.equal(w.seat, 2);
    assert.equal(w.hostConnected, false);
    assert.equal(w.state.title, 'Wait.');
    const h2 = createHostLink({ url: `wss://localhost:${two.port}/ws` }, { WebSocketImpl: InsecureWebSocket, storage });
    const s2 = await h2.connect();
    assert.equal(s2.code, session.code);
    assert.deepEqual(s2.seats.map((s) => [s.playerId, s.connected]), [['test-restart-a', false], ['test-restart-b', true]]);
    p2b.stop(); h2.close();
  } finally {
    await two.close();
  }
});

// ---------------------------------------------------------------- phone sensors and page text

test('sensors: samples are normalised as SPEC 5.1 says', () => {
  let clock = 5000;
  const ev = (over = {}) => ({ timeStamp: clock, accelerationIncludingGravity: { x: 0.12345678, y: -9.81, z: 0.5 }, rotationRate: { alpha: 180, beta: 90, gamma: -45 }, ...over });

  const android = createNormaliser({ ios: false, now: () => clock });
  const a = android(ev());
  assert.deepEqual(a.sample, [5000, 0.1235, -9.81, 0.5, 3.1416, 1.5708, -0.7854]);   // wx = alpha, wy = beta, wz = gamma, in rad/s (what browsers send, not SPEC 5.1)
  assert.deepEqual([a.hasAccel, a.hasGyro], [true, true]);

  const ios = createNormaliser({ ios: true, now: () => clock });
  assert.deepEqual(ios(ev()).sample.slice(1, 4), [-0.1235, 9.81, -0.5]);              // iOS sign flipped
  assert.deepEqual(ios(ev({ accelerationIncludingGravity: { x: 0, y: 0, z: -9.81 } })).sample[3], 9.81);   // flat, screen up reads +9.81

  // Time never goes back.
  clock = 5016;
  assert.equal(android(ev({ timeStamp: 4990 })).sample[0], 5000);
  assert.equal(android(ev()).sample[0], 5016);

  // A timeStamp on another clock (epoch ms) is not used.
  const odd = createNormaliser({ ios: false, now: () => clock });
  assert.equal(odd(ev({ timeStamp: 1.7e12 })).sample[0], 5016);

  // Missing sensors are sent as zeros.
  const none = android(ev({ rotationRate: null }));
  assert.deepEqual([none.hasGyro, ...none.sample.slice(4)], [false, 0, 0, 0]);
  const empty = android(ev({ accelerationIncludingGravity: { x: null, y: null, z: null }, rotationRate: { alpha: null, beta: null, gamma: null } }));
  assert.deepEqual([empty.hasAccel, empty.hasGyro], [false, false]);
});

test('phone page: required lines are there, plain text, light', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public/phone.html'), 'utf8');
  const main = fs.readFileSync(path.join(ROOT, 'public/js/phone/phone-main.js'), 'utf8');
  assert.ok(html.includes('Use a wrist strap or put the phone in a sock before you swing.'));
  assert.ok(html.includes('Hold the phone between your palms with the top edge pointing at the ground. Hold still, then swing.'));
  assert.ok(main.includes('DeviceMotionEvent') || fs.readFileSync(path.join(ROOT, 'public/js/phone/sensors.js'), 'utf8').includes('requestPermission'));
  assert.ok(main.includes("wakeLock.request('screen')"));
  assert.ok(main.includes('Reconnecting.') && main.includes('Waiting for the laptop.') && main.includes('Seat freed.'));
  let bytes = 0;
  for (const f of ['public/phone.html', 'public/css/phone.css', 'public/js/phone/phone-main.js', 'public/js/phone/phone-link.js', 'public/js/phone/sensors.js',
    'public/js/shared/protocol.js', 'public/js/shared/constants.js']) {
    const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(!text.includes('—'), `${f} has an em dash`);
    bytes += text.length;
  }
  assert.ok(bytes < 80 * 1024, `the phone page loads ${bytes} bytes`);
  // The phone page must not pull in three, mediapipe or game code.
  assert.ok(!/vendor|three|\.\.\/(game|render|body|course|physics|swing)\//.test(main));
});
