#!/usr/bin/env node
// Camera phone relay check. Owner: camera-phone.
//
//   node scripts/check-camera-relay.mjs                 starts server/server.js on a free port and checks it
//   node scripts/check-camera-relay.mjs --url wss://localhost:8443/ws [--code K7QP]
//                                                       checks a server that is already running
//   node scripts/check-camera-relay.mjs --self-test     checks server/camera-relay.js, cam-link.js and
//                                                       remote-capture.js against a small built-in server
//
// Exit codes: 0 pass, 1 fail, 2 relay not implemented yet.

import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class NotImplemented extends Error {}

// ---------- small test client ----------

function client(wsUrl) {
  const ws = new WebSocket(wsUrl, { rejectUnauthorized: false });
  const inbox = [];
  const waiters = [];
  let closeInfo = null;
  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    inbox.push(msg);
    for (const w of [...waiters]) w();
  });
  ws.on('close', (code) => { closeInfo = { code }; for (const w of [...waiters]) w(); });
  ws.on('error', () => {});
  return {
    ws,
    inbox,
    get closed() { return closeInfo; },
    opened: new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); }),
    send(msg) { ws.send(JSON.stringify(msg)); },
    // Resolves with the first not yet taken message that matches, or null on timeout.
    waitFor(pred, ms = 2000) {
      return new Promise((resolve) => {
        const check = () => {
          const i = inbox.findIndex(pred);
          if (i >= 0) { done(inbox.splice(i, 1)[0]); return true; }
          return false;
        };
        const done = (v) => { clearTimeout(timer); waiters.splice(waiters.indexOf(check), 1); resolve(v); };
        const timer = setTimeout(() => done(null), ms);
        waiters.push(check);
        check();
      });
    },
    waitClose(ms = 2000) {
      return new Promise((resolve) => {
        const check = () => { if (closeInfo) { clearTimeout(timer); resolve(closeInfo); } };
        const timer = setTimeout(() => resolve(null), ms);
        waiters.push(check);
        check();
      });
    },
    close() { try { ws.terminate(); } catch { /* gone */ } },
  };
}

export function syntheticFrame(t, k = 0) {
  const lm = [];
  const img = [];
  for (let i = 0; i < 33; i++) {
    lm.push([
      Math.round((Math.sin(i + k * 0.1) * 0.4) * 1e4) / 1e4,
      Math.round((0.8 - i * 0.05) * 1e4) / 1e4,
      Math.round((Math.cos(i * 0.7 + k * 0.1) * 0.2) * 1e4) / 1e4,
      0.9,
    ]);
    img.push([Math.round((0.5 + Math.sin(i) * 0.2) * 1e4) / 1e4, Math.round((0.1 + i * 0.025) * 1e4) / 1e4]);
  }
  return { t, lm, img };
}

// ---------- the relay check (fake camera, fake host) ----------

export async function checkRelay({ wsUrl, code = null, log = console.log }) {
  const made = [];
  const mk = async () => { const c = client(wsUrl); made.push(c); await c.opened; return c; };
  const step = (name) => log(`  ok  ${name}`);
  try {
    if (!code) {
      const host = await mk();
      host.send({ type: 'host_hello', v: 1, hostId: `check-host-${Date.now()}`, code: null });
      const session = await host.waitFor((m) => m.type === 'session', 3000);
      if (!session) throw new NotImplemented('the server did not answer host_hello with a session');
      code = session.code;
      step(`fake host got session ${code}`);
    }

    const watcher = await mk();
    watcher.send({ type: 'cam_watch', v: 1, code });
    const first = await watcher.waitFor((m) => m.type === 'cam_state' || m.type === 'error', 1500);
    if (!first || (first.type === 'error' && first.code !== 'no_session')) {
      throw new NotImplemented('cam_watch got no cam_state');
    }
    assert.equal(first.type, 'cam_state', `cam_watch answered with error ${first.code}`);
    step('fake host watches the camera (cam_watch -> cam_state)');

    const cameraId = `check-camera-${Date.now()}`;
    const cam = await mk();
    cam.send({ type: 'cam_hello', v: 1, code, cameraId, name: 'Check camera', ua: 'check-camera-relay' });
    const welcome = await cam.waitFor((m) => m.type === 'cam_welcome' || m.type === 'error', 1500);
    if (!welcome || welcome.type === 'error') throw new NotImplemented('cam_hello got no cam_welcome');
    assert.equal(welcome.code, code);
    assert.equal(welcome.cameraId, cameraId);
    assert.equal(welcome.watching, true, 'cam_welcome.watching must be true while a watcher is connected');
    step('fake camera joined (cam_hello -> cam_welcome)');

    const up = await watcher.waitFor((m) => m.type === 'cam_state' && m.connected === true);
    assert.ok(up, 'watcher did not get cam_state connected: true');
    assert.equal(up.cameraId, cameraId);
    step('host told that the camera is connected');

    const tPing = 12345.678;
    const before = Date.now();
    cam.send({ type: 'ping', t: tPing });
    const pong = await cam.waitFor((m) => m.type === 'pong');
    assert.ok(pong, 'no pong for the camera ping');
    assert.equal(pong.t, tPing, 'pong must echo t');
    assert.ok(Number.isFinite(pong.serverT) && Math.abs(pong.serverT - before) < 5000, 'pong.serverT must be server epoch ms');
    step('ping -> pong with t echo and serverT (clock sync source)');

    const sentBatches = [];
    const base = Date.now() + 0.37;
    for (let seq = 0; seq < 5; seq++) {
      const f = [0, 1, 2].map((j) => syntheticFrame(Math.round((base + seq * 50 + j * 16.67) * 100) / 100, seq * 3 + j));
      const batch = { type: 'pose', seq, tSend: Math.round((base + seq * 50 + 40) * 100) / 100, f };
      sentBatches.push(batch);
      cam.send(batch);
    }
    for (const sent of sentBatches) {
      const got = await watcher.waitFor((m) => m.type === 'pose' && m.seq === sent.seq);
      assert.ok(got, `pose batch ${sent.seq} was not relayed to the host`);
      assert.equal(got.tSend, sent.tSend, 'tSend changed in the relay');
      assert.deepEqual(got.f.map((x) => x.t), sent.f.map((x) => x.t), 'frame time stamps changed in the relay');
      assert.deepEqual(got.f, sent.f, 'pose frames changed in the relay');
    }
    step('5 pose batches (15 frames) relayed to the host, time stamps and landmarks intact');

    cam.send({ type: 'cam_status', camFps: 60, trackFps: 42.5, framing: 'ok', view: 'face_on' });
    const status = await watcher.waitFor((m) => m.type === 'cam_status');
    assert.ok(status && status.camFps === 60 && status.trackFps === 42.5, 'cam_status was not relayed as is');
    step('cam_status relayed');

    watcher.send({ type: 'cam_ctl', active: false });
    const ctl = await cam.waitFor((m) => m.type === 'cam_ctl' && m.active === false);
    assert.ok(ctl, 'cam_ctl active: false did not reach the camera');
    step('cam_ctl relayed from the host to the camera');

    cam.close();
    const down = await watcher.waitFor((m) => m.type === 'cam_state' && m.connected === false, 3000);
    assert.ok(down, 'watcher did not get cam_state connected: false after the camera dropped');
    step('camera drop reported to the host');

    const cam2 = await mk();
    cam2.send({ type: 'cam_hello', v: 1, code, cameraId, name: 'Check camera', ua: 'check-camera-relay' });
    const again = await cam2.waitFor((m) => m.type === 'cam_welcome');
    assert.ok(again, 'no cam_welcome on reconnect');
    assert.equal(again.active, false, 'cam_welcome.active must repeat the last cam_ctl');
    const back = await watcher.waitFor((m) => m.type === 'cam_state' && m.connected === true);
    assert.ok(back && back.cameraId === cameraId, 'reconnect with the same cameraId was not reported');
    step('reconnect with the same cameraId resumes, last cam_ctl repeated');

    const cam3 = await mk();
    cam3.send({ type: 'cam_hello', v: 1, code, cameraId: `${cameraId}-other`, name: 'Second camera', ua: 'check' });
    assert.ok(await cam3.waitFor((m) => m.type === 'cam_welcome'), 'second camera got no cam_welcome');
    const closed = await cam2.waitClose(2000);
    assert.ok(closed, 'the older camera socket was not closed when a new camera joined');
    assert.equal(closed.code, 4001, 'the older camera socket must be closed with CLOSE.REPLACED (4001)');
    step('a newer camera replaces the older one (close 4001)');

    return { ok: true, code };
  } finally {
    for (const c of made) c.close();
  }
}

// ---------- built-in server for --self-test ----------

export async function startReferenceServer() {
  const { createCameraRelay } = await import(pathToFileURL(path.join(ROOT, 'server/camera-relay.js')).href);
  const relay = createCameraRelay({ hasSession: (c) => c === 'TEST' });
  const server = http.createServer();
  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (ws) => {
    const conn = { send: (msg) => ws.send(JSON.stringify(msg)), close: (code) => ws.close(code) };
    ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      if (relay.handle(conn, msg)) return;
      if (msg.type === 'host_hello') conn.send({ type: 'session', code: 'TEST', primaryUrl: 'https://192.168.1.20:8443/phone.html?c=TEST', urls: [], seats: [] });
      else conn.send({ type: 'error', code: 'bad_message', message: 'unknown type' });
    });
    ws.on('close', () => relay.onClose(conn));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return {
    wsUrl: `ws://127.0.0.1:${port}/ws`,
    code: 'TEST',
    async close() {
      relay.close();
      for (const ws of wss.clients) ws.terminate();
      await new Promise((r) => wss.close(r));
      await new Promise((r) => server.close(r));
    },
  };
}

// ---------- the real browser modules, run in Node ----------

export async function checkModules({ wsUrl, code, log = console.log }) {
  const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
  const { createCamLink } = await imp('public/js/camera/cam-link.js');
  const { withCameraPhone, cameraJoinUrl } = await imp('public/js/camera/remote-capture.js');
  const step = (name) => log(`  ok  ${name}`);
  class WS extends WebSocket { constructor(u) { super(u, { rejectUnauthorized: false }); } }

  // The camera clock runs on a different origin than the host clock, as two devices do.
  const CAM_SKEW = 7654321.25;
  const hostNow = () => performance.now();
  const camNow = () => performance.now() + CAM_SKEW;

  const calls = [];
  const localFrames = new Set();
  const local = {
    status: 'off', source: null, videoEl: null,
    async start(opts) { calls.push(['start', opts.source || 'camera']); this.status = 'running'; this.source = 'camera'; return { ok: true, reason: null }; },
    stop() { calls.push(['stop']); this.status = 'off'; this.source = null; },
    setActive(on) { calls.push(['setActive', on]); },
    onFrame(cb) { localFrames.add(cb); return () => localFrames.delete(cb); },
    latest() { return null; },
    clip(t0, t1) { return { frames: [], t0, t1, fps: 0, source: 'camera' }; },
    playSynthetic() {},
  };
  const session = { code, primaryUrl: `https://192.168.1.20:8443/phone.html?c=${code}`, urls: [] };
  const fakeLink = { session, on() { return () => {}; } };
  assert.equal(cameraJoinUrl(session), `https://192.168.1.20:8443/camera.html?c=${code}`);
  step('cameraJoinUrl builds the camera link from the session');

  const capture = withCameraPhone(local, { link: fakeLink, url: wsUrl, WebSocketImpl: WS, now: hostNow });
  const cam = createCamLink({ url: wsUrl, code, cameraId: 'module-check-camera', name: 'Module check', WebSocketImpl: WS, now: camNow });
  const until = async (pred, ms, what) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (pred()) return; await sleep(20); }
    throw new Error(`timed out: ${what}`);
  };
  try {
    const r0 = await capture.start({ source: 'camera' });
    assert.equal(r0.ok, true);
    assert.equal(capture.origin, 'webcam', 'with no phone the webcam is the source');
    capture.setActive(true);
    step('no camera phone: the webcam capture is used');

    cam.connect();
    await until(() => capture.origin === 'phone', 4000, 'camera phone becomes the source');
    assert.equal(capture.status, 'running');
    assert.equal(capture.source, 'camera');
    assert.equal(capture.videoEl, null);
    assert.deepEqual(calls[calls.length - 1], ['setActive', false], 'the webcam must pause while the phone is used');
    await until(() => cam.connected && cam.watching && cam.clock.synced, 3000, 'camera link ready');
    step(`camera phone connected: preferred over the webcam (camera rtt ${cam.clock.rttMs.toFixed(2)} ms, host rtt ${capture.phone.rttMs.toFixed(2)} ms)`);

    // 30 frames at 60 fps, stamped with the camera's own clock.
    const got = [];
    capture.onFrame((f) => got.push(f));
    const sentHostT = [];
    for (let i = 0; i < 30; i++) {
      sentHostT.push(hostNow());
      cam.queueFrame(syntheticFrame(camNow(), i));
      await sleep(16);
    }
    await until(() => got.length === 30, 2000, '30 frames arrive at the host adapter');
    const errs = got.map((f, i) => f.t - sentHostT[i]);
    const worst = Math.max(...errs.map(Math.abs));
    assert.ok(worst < 8, `pose time stamps are off by ${worst.toFixed(2)} ms after clock alignment`);
    assert.equal(got[0].lm.length, 33);
    assert.equal(got[0].lm[0].length, 4);
    assert.equal(got[0].img.length, 33);
    step(`30 frames through cam-link -> relay -> adapter. Clock skew ${CAM_SKEW} ms removed, worst time error ${worst.toFixed(2)} ms`);

    const rec = capture.clip(sentHostT[5] - 1, sentHostT[24] + 1);
    assert.ok(Math.abs(rec.frames.length - 20) <= 1, `clip returned ${rec.frames.length} frames, expected about 20`);
    assert.equal(rec.source, 'camera');
    assert.ok(rec.fps > 45 && rec.fps < 75, `clip fps ${rec.fps}`);
    assert.ok(capture.latest() && capture.latest().t === got[29].t);
    step(`clip(t0, t1) returns a PoseRecording in host time (${rec.frames.length} frames, ${rec.fps.toFixed(1)} fps)`);

    cam.close();
    await until(() => capture.origin === 'webcam', 3000, 'fallback to the webcam after the phone drops');
    assert.deepEqual(calls[calls.length - 1], ['setActive', true], 'the webcam must resume with the wanted active state');
    step('camera phone dropped: fell back to the webcam');

    cam.connect();
    await until(() => capture.origin === 'phone', 4000, 'camera phone returns');
    step('camera phone reconnected with the same identity: preferred again');
  } finally {
    cam.close();
    capture.dispose();
  }
  return { ok: true };
}

// ---------- main ----------

async function main() {
  const args = process.argv.slice(2);
  const arg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
  let stop = async () => {};
  let wsUrl = arg('--url') || process.env.SWING_WS_URL || null;
  let code = arg('--code');
  const selfTest = args.includes('--self-test');
  let exit = 0;
  try {
    if (selfTest) {
      console.log('Self test: server/camera-relay.js behind a built-in server.');
      const ref = await startReferenceServer();
      stop = ref.close;
      await checkRelay({ wsUrl: ref.wsUrl, code: null });
      console.log('Self test: cam-link.js and remote-capture.js through the same relay.');
      await checkModules({ wsUrl: ref.wsUrl, code: ref.code });
      console.log('PASS (self test). This does not test server/server.js.');
    } else {
      if (!wsUrl) {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'swing-cam-check-'));
        let srv;
        try {
          const mod = await import(pathToFileURL(path.join(ROOT, 'server/server.js')).href);
          srv = await mod.startServer({ port: 0, certDir: path.join(tmp, 'certs'), dataDir: path.join(tmp, 'data'), log: () => {} });
        } catch (err) {
          fs.rmSync(tmp, { recursive: true, force: true });
          if (/not implemented/i.test(String(err && err.message))) throw new NotImplemented('server/server.js is still a stub');
          throw err;
        }
        stop = async () => { await srv.close(); fs.rmSync(tmp, { recursive: true, force: true }); };
        wsUrl = `wss://localhost:${srv.port}/ws`;
        console.log(`Started server/server.js on port ${srv.port}.`);
      } else {
        console.log(`Checking ${wsUrl}.`);
      }
      await checkRelay({ wsUrl, code });
      console.log('PASS. The server relays camera pose frames to the host with time stamps intact.');
    }
  } catch (err) {
    if (err instanceof NotImplemented) {
      console.log(`relay not implemented yet (${err.message}). See SPEC-NOTES.md, section "camera-phone part".`);
      exit = 2;
    } else {
      console.log(`FAIL: ${err && err.message ? err.message : err}`);
      exit = 1;
    }
  }
  await Promise.race([stop().catch(() => {}), sleep(3000)]);
  process.exit(exit);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main();
}
