// Owner: server-phone. A Node client that joins as a phone and plays a fixture. See SPEC.md section 4.7.
//
//   node tools/fake-phone.mjs --code K7QP --name Ann --id fixed-id-1 --fixture driver-straight [--drop-after-ms 3000] [--url https://localhost:8443]
//
// It uses the same link code as the real phone page (public/js/phone/phone-link.js),
// over the real WebSocket, with rejectUnauthorized: false for the self-signed certificate.

import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

import { BUTTON, SCREEN, TIMING, WS_PATH } from '../public/js/shared/protocol.js';
import { PORT } from '../public/js/shared/constants.js';
import { createPhoneLink } from '../public/js/phone/phone-link.js';

export function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { rejectUnauthorized: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (err) { reject(err); }
      });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('timeout')));
  });
}

// Used when the named fixture does not exist yet. A still address, then a crude swing.
// Good enough to test the relay. Not a realistic swing.
export function builtinSwing({ rateHz = 60 } = {}) {
  const out = [];
  const dt = 1000 / rateHz;
  const r4 = (v) => Math.round(v * 1e4) / 1e4;
  for (let t = 0; t <= 2500; t += dt) {
    let wz = 0;
    if (t > 1000 && t <= 1750) wz = -5 * Math.sin(((t - 1000) / 750) * Math.PI);
    else if (t > 1750 && t <= 2000) wz = 28 * Math.sin(((t - 1750) / 250) * (Math.PI / 2));
    else if (t > 2000) wz = 28 * Math.cos(((t - 2000) / 500) * (Math.PI / 2));
    out.push([r4(t), 0, -9.81, 0, 0, 0, r4(wz)]);     // top edge down: gravity reads on -y
  }
  return out;
}

export async function loadFixture(baseUrl, name) {
  if (!name) return { name: 'builtin', rateHz: 60, samples: builtinSwing() };
  const file = name.endsWith('.json') ? name : `${name}.json`;
  try {
    const fx = await getJson(`${baseUrl}/fixtures/swings/${file}`);
    if (Array.isArray(fx.samples) && fx.samples.length) return { name: fx.name || name, rateHz: fx.rateHz || 60, samples: fx.samples };
  } catch { /* fall through */ }
  return { name: 'builtin', rateHz: 60, samples: builtinSwing(), missing: name };
}

// createFakePhone(options) -> phone
//   phone.start()            join and keep the seat, reconnecting like a real phone
//   phone.drop()             the network drops: the socket dies without a goodbye. The link reconnects by itself
//   phone.reload()           the page reloads: everything in memory is lost, the id stays
//   phone.lock() / unlock()  the screen locks: timers stop and nothing is sent. unlock() is the return to visible
//   phone.stop()             close for good
//   phone.waitFor(event, predicate, timeoutMs)   event: 'welcome' | 'state' | 'error' | 'kicked' | 'haptic' | 'armed' | 'change'
export function createFakePhone({ url = `https://localhost:${PORT}`, code, name = 'Fake', id, fixture = null, autoPlay = true, timing = TIMING, log = () => {} } = {}) {
  if (!id) throw new Error('createFakePhone needs a fixed id');
  const wsUrl = url.replace(/^http/, 'ws') + WS_PATH;
  const welcomes = [];
  const waiters = new Set();
  let link = null;
  let rawSocket = null;
  let calibration = null;
  let streamTimer = null;
  let swingsPlayed = 0;
  let readyRev = -1;
  let fixturePromise = null;

  function notify(event, payload) {
    for (const w of [...waiters]) {
      if (w.event === event && (!w.pred || w.pred(payload))) { waiters.delete(w); clearTimeout(w.timer); w.resolve(payload); }
    }
  }

  function waitFor(event, pred = null, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const w = { event, pred, resolve };
      w.timer = setTimeout(() => { waiters.delete(w); reject(new Error(`${name}: timed out waiting for ${event}`)); }, timeoutMs);
      waiters.add(w);
    });
  }

  function makeTransport(kind, cb) {
    const ws = new WebSocket(wsUrl, { rejectUnauthorized: false, handshakeTimeout: 5000 });
    let opened = false;
    let done = false;
    rawSocket = ws;
    ws.on('open', () => { opened = true; cb.open(); });
    ws.on('message', (data) => {
      let m;
      try { m = JSON.parse(data.toString('utf8')); } catch { return; }
      cb.msg(m);
    });
    ws.on('close', (closeCode) => { if (!done) { done = true; cb.close(closeCode, opened); } });
    ws.on('error', () => { /* 'close' follows */ });
    return {
      send(obj) {
        if (ws.readyState !== WebSocket.OPEN) return false;
        ws.send(JSON.stringify(obj));
        return true;
      },
      close() { done = true; ws.terminate(); },
    };
  }

  function stopStream() {
    clearInterval(streamTimer);
    streamTimer = null;
  }

  // Play the fixture at real time, in batches, on this phone's own clock.
  async function startStream() {
    stopStream();
    if (!fixturePromise) fixturePromise = loadFixture(url, fixture);
    const fx = await fixturePromise;
    if (!link || !link.armed) return;
    if (fx.missing) log(`${name}: fixture ${fx.missing} not found, using the built-in swing`);
    const t0 = performance.now();
    const base = fx.samples[0][0];
    let i = 0;
    streamTimer = setInterval(() => {
      const elapsed = performance.now() - t0;
      const batch = [];
      while (i < fx.samples.length && fx.samples[i][0] - base <= elapsed) {
        const s = fx.samples[i++].slice();
        s[0] = Math.round((t0 + (s[0] - base)) * 1e4) / 1e4;
        batch.push(s);
      }
      if (batch.length) link.sendSamples(batch, fx.rateHz);
      if (i >= fx.samples.length) { stopStream(); swingsPlayed++; notify('played', swingsPlayed); }
    }, timing.SAMPLE_BATCH_MS);
  }

  function makeLink() {
    const l = createPhoneLink({ playerId: id, makeTransport, timing, ua: 'fake-phone' });
    l.on('welcome', (m) => { welcomes.push(m); if (m.calibration) calibration = m.calibration; log(`${name}: welcome, seat ${m.seat}, code ${m.code}`); notify('welcome', m); });
    l.on('state', (s) => {
      notify('state', s);
      if (autoPlay && s && s.screen === SCREEN.TURN && !s.armed && Array.isArray(s.buttons) && s.buttons.includes(BUTTON.READY) && s.rev !== readyRev) {
        readyRev = s.rev;
        l.press(BUTTON.READY, null);
      }
    });
    l.on('armed', (on) => { notify('armed', on); if (on && autoPlay) startStream(); else stopStream(); });
    l.on('error', (m) => { log(`${name}: error ${m.code}`); notify('error', m); });
    l.on('kicked', () => { log(`${name}: seat freed`); notify('kicked', null); });
    l.on('haptic', (m) => notify('haptic', m));
    l.on('calibration', (c) => { calibration = c; notify('calibration', c); });
    l.on('change', (st) => notify('change', st));
    l.sendSensorStatus({ motion: 'granted', hasGyro: true, rateHz: 60, wakeLock: true });
    return l;
  }

  const phone = {
    name, id, welcomes, waitFor,
    get link() { return link; },
    get seat() { const st = link ? link.status : null; return st && st.seated ? st.seat : 0; },
    get status() { return link ? link.status : null; },
    get state() { return link ? link.state : null; },
    get swingsPlayed() { return swingsPlayed; },
    start() {
      if (!link) link = makeLink();
      link.join({ code, name, calibration });
      return waitFor('welcome');
    },
    drop() { if (rawSocket) rawSocket.terminate(); },
    reload() {
      stopStream();
      if (link) link.leave();
      link = makeLink();                 // a fresh page: nothing remembered but id, name, code, calibration
      link.join({ code, name, calibration });
      return waitFor('welcome');
    },
    lock() { stopStream(); if (link) link.suspend(); },
    unlock() { if (link) link.resume(); },
    claim(seatNo) { return link.claim(seatNo); },
    press(buttonId, value = null) { return link.press(buttonId, value); },
    setCode(c) { code = c; },
    stop() { stopStream(); if (link) link.leave(); for (const w of waiters) clearTimeout(w.timer); waiters.clear(); },
  };
  return phone;
}

// ---------------------------------------------------------------- command line

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('node tools/fake-phone.mjs --code K7QP --name Ann --id fixed-id-1 --fixture driver-straight [--drop-after-ms 3000] [--url https://localhost:8443]');
    return;
  }
  const url = String(args.url || `https://localhost:${process.env.PORT || PORT}`).replace(/\/$/, '');
  let code = typeof args.code === 'string' ? args.code.toUpperCase() : null;
  if (!code) {
    const info = await getJson(`${url}/api/info`);
    code = info.code;
    if (!code) throw new Error('No game is open. Open the host page first, or pass --code.');
  }
  const name = typeof args.name === 'string' ? args.name : 'Fake';
  const id = typeof args.id === 'string' ? args.id : `fake-${name.toLowerCase().replace(/[^a-z0-9]/g, '') || 'phone'}`;
  const phone = createFakePhone({ url, code, name, id, fixture: typeof args.fixture === 'string' ? args.fixture : null, log: console.log });

  phone.link; // created on start
  process.on('SIGINT', () => { phone.stop(); process.exit(0); });
  process.on('SIGTERM', () => { phone.stop(); process.exit(0); });

  await phone.start().catch((err) => { console.error(err.message); });
  phone.link.on('change', (st) => console.log(`${name}: socket ${st.socket}, seated ${st.seated}, seat ${st.seat}, laptop ${st.hostConnected ? 'on' : 'off'}`));
  phone.link.on('state', (s) => { if (s) console.log(`${name}: screen ${s.screen}${s.armed ? ' (armed)' : ''}: ${s.title || ''}`); });

  const dropAfter = Number(args['drop-after-ms']);
  if (Number.isFinite(dropAfter) && dropAfter > 0) {
    setTimeout(() => { console.log(`${name}: dropping the socket now`); phone.drop(); }, dropAfter);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
