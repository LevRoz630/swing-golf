// Owner: server-phone. Proves the fixed identity: two fake phones join, one drops and
// reconnects, and it must come back to the same seat. Also a reload, a locked screen,
// a server restart, a full session and a takeover.
//
//   node scripts/check-reconnect.mjs            real timings, about 40 s (the locked screen lasts 20 s)
//   node scripts/check-reconnect.mjs --quick    timings 10 times shorter, about 6 s
//
// Starts its own server on a free port with temp folders and stops it at the end.
// The phones use the real phone link code and the host uses the real host link code.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

import { startServer } from '../server/server.js';
import { createHostLink } from '../public/js/net/host-link.js';
import { createFakePhone } from '../tools/fake-phone.mjs';
import { TIMING, SCREEN, BUTTON, ERROR } from '../public/js/shared/protocol.js';

const quick = process.argv.includes('--quick');
const k = quick ? 0.1 : 1;
const timing = quick ? {
  PING_MS: TIMING.PING_MS * k, SEAT_OFFLINE_MS: TIMING.SEAT_OFFLINE_MS * k, SOCKET_DEAD_MS: TIMING.SOCKET_DEAD_MS * k,
  RECONNECT_MIN_MS: 25, RECONNECT_MAX_MS: 200, SAMPLE_BATCH_MS: TIMING.SAMPLE_BATCH_MS,
} : {};
const T = { ...TIMING, ...timing };
const LOCK_MS = 20000 * k;

let passed = 0;
let failed = 0;
function pass(text) { passed++; console.log(`PASS  ${text}`); }
function fail(text, detail) { failed++; console.log(`FAIL  ${text}${detail ? `\n      ${detail}` : ''}`); }
function check(ok, text, detail) { if (ok) pass(text); else fail(text, detail); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, timeoutMs, stepMs = 20) {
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'swing-golf-check-'));
const dirs = { certDir: path.join(tmp, 'certs'), dataDir: path.join(tmp, 'data') };
const serverLog = [];
let server = null;
const phones = [];
let host = null;

async function main() {
  server = await startServer({ port: 0, ...dirs, timing, log: (m) => serverLog.push(m) });
  const url = `https://localhost:${server.port}`;
  console.log(`Server on ${url}${quick ? ' (quick timings)' : ''}`);

  // The real host link, with the same WebSocket API the browser has.
  host = createHostLink({ url: `wss://localhost:${server.port}/ws` }, { WebSocketImpl: InsecureWebSocket });
  const seatLog = [];
  const samples = [];
  const buttons = [];
  host.on('seat', (s) => seatLog.push({ seat: s.seat, playerId: s.playerId, connected: s.connected, name: s.name }));
  host.on('samples', (m) => samples.push(m));
  host.on('button', (m) => buttons.push(m));
  const session = await host.connect();
  const code = session.code;
  check(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/.test(code), `host got a session with code ${code}`);
  check(session.primaryUrl.endsWith(`/phone.html?c=${code}`), `join link is ${session.primaryUrl}`);

  const mk = (name, id) => { const p = createFakePhone({ url, code, name, id, timing: T }); phones.push(p); return p; };
  const ann = mk('Ann', 'check-phone-ann');
  const ben = mk('Ben', 'check-phone-ben');
  const seatOf = (n) => host.seats[n - 1];

  // 1. two phones join
  const wa = await ann.start();
  const wb = await ben.start();
  check(wa.seat === 1 && wb.seat === 2, `two phones joined: Ann seat ${wa.seat}, Ben seat ${wb.seat}`);
  await until(() => seatOf(1).connected && seatOf(2).connected, 2000);
  check(seatOf(1).playerId === ann.id && seatOf(2).playerId === ben.id, 'host sees both seats with the right player ids');

  // 2. the host puts a screen on Ann's phone
  host.sendState(1, { screen: SCREEN.WAITING, armed: false, title: 'Ben is playing.', lines: [], club: null, buttons: [], accent: '#e8553a' });
  await ann.waitFor('state', (s) => s && s.title === 'Ben is playing.');
  pass('host state reached seat 1');

  // 3. Ann's socket drops with no goodbye. She must come back as seat 1.
  const before = ann.welcomes.length;
  ann.drop();
  const sawOffline = await until(() => seatLog.some((s) => s.seat === 1 && s.connected === false), 3000);
  check(!!sawOffline, 'host was told seat 1 went offline');
  check(seatOf(1).playerId === ann.id || !!(await until(() => seatOf(1).playerId === ann.id, 500)), 'seat 1 is still held by Ann while she is offline');
  const w2 = await until(() => ann.welcomes.length > before && ann.welcomes[ann.welcomes.length - 1], 5000);
  check(!!w2 && w2.seat === 1, `Ann dropped and reconnected: seat ${w2 ? w2.seat : 'none'} (must be 1)`);
  check(!!w2 && w2.state && w2.state.title === 'Ben is playing.', 'the welcome after the reconnect carried the cached screen');
  check(ben.seat === 2, 'Ben stayed in seat 2');
  await until(() => seatOf(1).connected, 2000);
  check(seatOf(1).connected && seatOf(1).name === 'Ann', 'host sees seat 1 connected again as Ann');

  // 4. Ben's page reloads: a new socket and nothing in memory but the id.
  const wr = await ben.reload();
  check(wr.seat === 2, `Ben reloaded the page: seat ${wr.seat} (must be 2)`);

  // 5. Five quick drops in a row.
  let allSame = true;
  for (let i = 0; i < 5; i++) {
    const n = ann.welcomes.length;
    ann.drop();
    const w = await until(() => ann.welcomes.length > n && ann.welcomes[ann.welcomes.length - 1], 5000);
    if (!w || w.seat !== 1) allSame = false;
  }
  check(allSame, 'five drops in a row: seat 1 every time');

  // 6. A third phone cannot take a seat that is held.
  const cat = mk('Cat', 'check-phone-cat');
  cat.start().catch(() => {});
  const full = await cat.waitFor('error', (e) => e.code === ERROR.SESSION_FULL, 3000).catch(() => null);
  check(!!full && full.seats.length === 2, 'a third phone gets session_full with the seat list');

  // 7. Ann's screen locks: silence. The seat goes offline but is never freed.
  const tLock = Date.now();
  ann.lock();
  console.log(`      Ann's screen is locked for ${LOCK_MS / 1000} s ...`);
  const off = await until(() => !seatOf(1).connected, T.SOCKET_DEAD_MS + 2000);
  check(!!off, `seat 1 shown offline after ${((Date.now() - tLock) / 1000).toFixed(1)} s of silence (limit ${T.SEAT_OFFLINE_MS / 1000} s)`);
  cat.link.hello();
  const still = await cat.waitFor('error', (e) => e.code === ERROR.SESSION_FULL, 3000).catch(() => null);
  check(!!still && seatOf(1).playerId === ann.id, 'while Ann is silent her seat is still held, the third phone is still refused');
  await sleep(Math.max(0, LOCK_MS - (Date.now() - tLock)));
  const n7 = ann.welcomes.length;
  ann.unlock();
  const w7 = await until(() => ann.welcomes.length > n7 && ann.welcomes[ann.welcomes.length - 1], 5000);
  check(!!w7 && w7.seat === 1, `Ann unlocked after ${((Date.now() - tLock) / 1000).toFixed(1)} s: seat ${w7 ? w7.seat : 'none'} (must be 1)`);

  // 8. A swing: ready button, armed, samples reach the host with the right seat. A drop in the middle keeps the seat.
  host.sendState(1, { screen: SCREEN.TURN, armed: false, title: 'Your shot.', lines: [], club: { id: 'DR', name: 'Driver' }, buttons: ['aim', 'club', 'ready'], accent: '#e8553a' });
  const ready = await until(() => buttons.find((b) => b.id === BUTTON.READY && b.seat === 1), 3000);
  check(!!ready && ready.playerId === ann.id, 'the ready button reached the host from seat 1');
  host.sendState(1, { screen: SCREEN.ARMED, armed: true, title: 'Swing when ready.', lines: [], club: { id: 'DR', name: 'Driver' }, buttons: [], accent: '#e8553a' });
  await until(() => samples.length >= 8, 3000);
  const n8 = ann.welcomes.length;
  ann.drop();
  await until(() => ann.welcomes.length > n8, 5000);
  await until(() => ann.swingsPlayed >= 1, 6000);
  await sleep(200);
  const count = samples.reduce((a, m) => a + m.s.length, 0);
  const seqOk = samples.every((m, i) => m.seq === i);
  check(samples.length > 20 && samples.every((m) => m.seat === 1 && m.playerId === ann.id), `swing samples reached the host for seat 1 (${samples.length} batches, ${count} samples)`);
  check(seqOk && !samples.some((m) => m.gap) && count === 151, 'a drop in the middle of the swing lost no samples (kept and sent after the reconnect)',
    `batches ${samples.length}, samples ${count} of 151, gaps ${samples.filter((m) => m.gap).length}`);
  const ht = host.toHostTime(1, samples[samples.length - 1].tSend);
  check(Math.abs(ht - performance.now()) < 2000, 'phone time converts to host time');
  host.sendState(1, { screen: SCREEN.RESULT, armed: false, title: 'Nice shot.', lines: [], club: null, buttons: ['ok'], accent: '#e8553a' });
  await ann.waitFor('state', (s) => s && s.screen === SCREEN.RESULT);

  // 9. The server restarts. Seats come back from data/sessions.json.
  cat.stop();
  await sleep(300);                              // let the debounced save run
  const port = server.port;
  await server.close();
  await sleep(300);
  server = await startServer({ port, ...dirs, timing, log: (m) => serverLog.push(m) });
  const backA = await until(() => ann.seat === 1 && ann.status.hostConnected, 8000);
  const backB = await until(() => ben.seat === 2, 8000);
  check(!!backA && !!backB, `server restarted: Ann seat ${ann.seat}, Ben seat ${ben.seat} (must be 1 and 2)`);
  check(host.session.code === code, `the host got the same session back (${host.session.code})`);
  check(ann.state && ann.state.screen === SCREEN.RESULT, 'the cached screen survived the restart');

  // 10. Takeover: Ben's phone lost its storage. A new id may take the seat only while it is offline.
  const ben2 = mk('Ben new', 'check-phone-ben-2');
  ben2.start().catch(() => {});
  await ben2.waitFor('error', (e) => e.code === ERROR.SESSION_FULL, 3000);
  ben2.claim(2);
  const taken = await ben2.waitFor('error', (e) => e.code === ERROR.SEAT_TAKEN, 3000).catch(() => null);
  check(!!taken, 'a connected seat cannot be claimed (seat_taken)');
  ben.stop();
  await until(() => !seatOf(2).connected, 3000);
  ben2.claim(2);
  const wc = await ben2.waitFor('welcome', null, 3000).catch(() => null);
  check(!!wc && wc.seat === 2 && wc.name === 'Ben', `takeover of the offline seat: seat ${wc ? wc.seat : 'none'}, name kept as "${wc ? wc.name : ''}"`);

  // 11. Only the host frees a seat.
  const kicked = ann.waitFor('kicked', null, 3000).then(() => true).catch(() => false);
  host.kick(1);
  check(await kicked, 'host freed seat 1 and the phone was told');
  await until(() => seatOf(1).playerId === null, 2000);
  check(seatOf(1).playerId === null && seatOf(2).playerId === ben2.id, 'seat 1 is free, seat 2 is untouched');
}

main().catch((err) => fail('check stopped with an error', err.stack)).finally(async () => {
  for (const p of phones) p.stop();
  if (host) host.close();
  if (server) await server.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
