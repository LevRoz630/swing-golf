// Owner: server-phone. HTTPS static files, WebSocket, fallback transport. See SPEC.md section 4.
//
// Layout of this file:
//   1. static files and small HTTP API
//   2. Connection objects (WebSocket or SSE + POST), so the transport is swappable
//   3. message handling: identity, seats, relay
//   4. heartbeat, saving, start and stop

import fs from 'node:fs';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

import { PORT } from '../public/js/shared/constants.js';
import { MSG, BUTTON, ERROR, CLOSE, TIMING, PROTOCOL_VERSION, WS_PATH } from '../public/js/shared/protocol.js';
import { ensureCert } from './cert.js';
import { createCameraRelay } from './camera-relay.js';
import { orderedLanIps } from './lan.js';
import { createSessionStore, publicSeat, cleanCode, cleanPlayerId, cleanCalibration } from './sessions.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

const BUTTON_IDS = new Set(Object.values(BUTTON));
const TO_PHONE_TYPES = new Set([MSG.STATE, MSG.HAPTIC, MSG.CALIBRATION]);
const MAX_WS_PAYLOAD = 256 * 1024;
const MAX_POST_BYTES = 256 * 1024;
const MAX_SAMPLES_PER_BATCH = 600;
const SAVE_DEBOUNCE_MS = 200;
const DIAG_MAX_BYTES = 5_000_000;   // data/diag.log is rotated to diag.log.1 at this size

const ERROR_TEXT = {
  [ERROR.NO_SESSION]: 'No game with that code.',
  [ERROR.SESSION_FULL]: 'Both seats are taken.',
  [ERROR.SEAT_TAKEN]: 'That seat is in use.',
  [ERROR.BAD_MESSAGE]: 'Message not understood.',
  [ERROR.VERSION]: 'Reload the page. The game was updated.',
};

export async function startServer({
  port = Number(process.env.PORT) || PORT,
  publicDir = path.join(ROOT, 'public'),
  fixturesDir = path.join(ROOT, 'fixtures'),
  certDir = path.join(ROOT, 'certs'),
  dataDir = path.join(ROOT, 'data'),
  log = console.log,
  timing = {},          // test hook: override TIMING values (see SPEC-NOTES)
} = {}) {
  const T = { ...TIMING, ...timing };
  publicDir = path.resolve(publicDir);
  fixturesDir = path.resolve(fixturesDir);
  let listenPort = port;
  let closed = false;

  // ---------------------------------------------------------------- network identity

  let lanIps = await orderedLanIps();
  let tls = ensureCert({ certDir, hosts: lanIps });
  if (tls.generated) log('Made a new certificate. Phones must accept the warning once.');
  let lastNetCheck = Date.now();

  function baseUrls() {
    const hosts = lanIps.length ? lanIps : ['localhost'];
    return hosts.map((h) => `https://${h}:${listenPort}`);
  }

  // The laptop can change network while the server runs. Check now and then,
  // and swap in a certificate that covers the new address.
  async function refreshNetwork() {
    if (Date.now() - lastNetCheck < 5000) return;
    lastNetCheck = Date.now();
    try {
      const ips = await orderedLanIps();
      if (ips.join() === lanIps.join()) return;
      lanIps = ips;
      const next = ensureCert({ certDir, hosts: ips });
      if (next.generated) {
        tls = next;
        tlsServer.setSecureContext({ key: tls.key, cert: tls.cert });
        log('The network changed. Made a new certificate. Phones must accept the warning once.');
      }
    } catch (err) {
      log(`Network check failed. ${err.message}`);
    }
  }

  // ---------------------------------------------------------------- sessions and saving

  const dataFile = path.join(dataDir, 'sessions.json');
  let saveTimer = null;
  let saving = Promise.resolve();

  const store = createSessionStore({ ttlMs: T.SESSION_TTL_MS, onChange: scheduleSave });
  const cameraRelay = createCameraRelay({ hasSession: (code) => !!store.get(code) });
  try {
    const n = store.load(JSON.parse(fs.readFileSync(dataFile, 'utf8')));
    if (n) log(`Loaded ${n} saved session${n === 1 ? '' : 's'}. Seats are kept.`);
  } catch (err) {
    if (err.code !== 'ENOENT') log(`Could not read saved sessions. Starting fresh. ${err.message}`);
  }

  function scheduleSave() {
    if (closed || saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      const json = JSON.stringify(store.toJSON());
      saving = saving.then(async () => {
        const tmp = `${dataFile}.${process.pid}.tmp`;
        await fs.promises.mkdir(dataDir, { recursive: true });
        await fs.promises.writeFile(tmp, json);
        await fs.promises.rename(tmp, dataFile);
      }).catch((err) => log(`Could not save sessions. ${err.message}`));
    }, SAVE_DEBOUNCE_MS);
  }

  function saveNow() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const tmp = `${dataFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(store.toJSON()));
      fs.renameSync(tmp, dataFile);
    } catch (err) {
      log(`Could not save sessions. ${err.message}`);
    }
  }

  // ---------------------------------------------------------------- 1. HTTP

  function sendJson(res, status, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(status, { 'Content-Type': MIME['.json'], 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
    res.end(body);
  }

  function sendText(res, status, text) {
    res.writeHead(status, { 'Content-Type': MIME['.txt'], 'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'no-store' });
    res.end(text);
  }

  // URL path -> file path, or a status code when the path is not allowed.
  function resolveStatic(urlPath) {
    let p;
    try { p = decodeURIComponent(urlPath); } catch { return 400; }
    if (p.includes('\0') || p.includes('\\')) return 400;
    if (p === '/') p = '/index.html';
    let root = publicDir;
    if (p === '/fixtures' || p.startsWith('/fixtures/')) { root = fixturesDir; p = p.slice('/fixtures'.length); }
    const segs = p.split('/').filter(Boolean);
    if (segs.some((s) => s === '..' || s.startsWith('.'))) return 403;
    const file = path.join(root, ...segs);
    if (file !== root && !file.startsWith(root + path.sep)) return 403;
    return file;
  }

  function serveStatic(req, res, urlPath) {
    const file = resolveStatic(urlPath);
    if (typeof file === 'number') return sendText(res, file, file === 403 ? 'Forbidden' : 'Bad request');
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) return sendText(res, 404, 'Not found');
      const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
      const etag = `W/"${st.size.toString(16)}-${Math.round(st.mtimeMs).toString(16)}"`;
      const vendor = urlPath.startsWith('/vendor/');
      const headers = {
        'Content-Type': type,
        'Cache-Control': vendor ? 'public, max-age=604800' : 'no-cache',
        ETag: etag,
        'X-Content-Type-Options': 'nosniff',
      };
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
      headers['Content-Length'] = st.size;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      const stream = fs.createReadStream(file);
      stream.on('error', () => res.destroy());
      stream.pipe(res);
    });
  }

  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > limit) { reject(new Error('too large')); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  async function onRequest(req, res) {
    const q = req.url.indexOf('?');
    const urlPath = q < 0 ? req.url : req.url.slice(0, q);
    const query = new URLSearchParams(q < 0 ? '' : req.url.slice(q + 1));

    if (urlPath === '/api/info') {
      await refreshNetwork();
      return sendJson(res, 200, { ok: true, v: PROTOCOL_VERSION, port: listenPort, urls: baseUrls(), code: newestCode() });
    }
    if (urlPath === '/api/phone/events') return req.method === 'GET' ? openSse(req, res, query) : sendText(res, 405, 'Method not allowed');
    if (urlPath === '/api/phone/send') return req.method === 'POST' ? onSsePost(req, res, query) : sendText(res, 405, 'Method not allowed');
    // Diagnostics from the host page (what the detector sees from a real phone). Appended to data/diag.log.
    if (urlPath === '/api/diag' && req.method === 'POST') {
      try {
        const body = await readBody(req, 4_000_000);
        appendDiag(body.replace(/\n/g, ' ') + '\n');
      } catch { /* diagnostics only */ }
      return sendJson(res, 200, { ok: true });
    }
    if (urlPath.startsWith('/api/')) return sendJson(res, 404, { ok: false });

    if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, 'Method not allowed');

    if (urlPath.startsWith('/j/') || urlPath === '/j') {
      const code = cleanCode(urlPath.slice(3).replace(/\/$/, ''));
      res.writeHead(302, { Location: code ? `/phone.html?c=${code}` : '/phone.html', 'Cache-Control': 'no-store' });
      return res.end();
    }
    return serveStatic(req, res, urlPath);
  }

  // ---------------------------------------------------------------- 2. connections

  const conns = new Set();
  const rt = new Map();          // code -> { host: conn | null, phones: Map<seatNo, conn> }
  const sseByPid = new Map();    // playerId -> conn (fallback transport)
  let connSeq = 0;

  function runtime(code) {
    let r = rt.get(code);
    if (!r) { r = { host: null, phones: new Map() }; rt.set(code, r); }
    return r;
  }

  // The log lives in dataDir with the sessions (a test server with a temp dataDir writes nothing into the repo)
  // and is kept under DIAG_MAX_BYTES: when it is full it becomes diag.log.1 and a new file starts.
  const diagFile = path.join(dataDir, 'diag.log');
  let diagBytes = -1;
  function appendDiag(line) {
    try {
      if (diagBytes < 0) { try { diagBytes = fs.statSync(diagFile).size; } catch { diagBytes = 0; } }
      if (diagBytes + line.length > DIAG_MAX_BYTES) {
        try { fs.renameSync(diagFile, `${diagFile}.1`); } catch { /* nothing to rotate */ }
        diagBytes = 0;
      }
      fs.mkdirSync(dataDir, { recursive: true });
      diagBytes += Buffer.byteLength(line);
      fs.appendFile(diagFile, line, () => {});
    } catch { /* diagnostics only */ }
  }

  // Prefer the session whose host is connected now, else the one a host used last.
  // Hosts that are all connected get the same hostSeenAt from the heartbeat, so a tie goes to the newer session.
  function newestCode() {
    let best = null;
    for (const [code, r] of rt) {
      const s = r.host && store.get(code);
      if (s && (!best || s.hostSeenAt > best.hostSeenAt || (s.hostSeenAt === best.hostSeenAt && s.createdAt > best.createdAt))) best = s;
    }
    return best ? best.code : store.newestCode();
  }

  // A Connection hides the transport: send(msg), close(code), and the server calls
  // handleMessage(conn, msg) and connectionLost(conn) for it.
  function makeConn(kind, rawSend, rawClose) {
    const conn = {
      id: ++connSeq, kind, open: true,
      role: null,            // null | 'phone' | 'host'
      code: null, seat: 0, playerId: null,
      lastSeen: Date.now(), lastPong: Date.now(),
      send(msg) {
        if (!conn.open) return;
        try { rawSend(JSON.stringify(msg)); } catch { /* the close handler cleans up */ }
      },
      close(code) {
        if (!conn.open) return;
        cameraRelay.onClose(conn);
        unbind(conn);
        conn.open = false;
        conns.delete(conn);
        try { rawClose(code); } catch { /* already gone */ }
      },
    };
    conns.add(conn);
    return conn;
  }

  function connectionLost(conn) {
    if (!conn.open) return;
    conn.open = false;
    conns.delete(conn);
    unbind(conn);
    cameraRelay.onClose(conn);
  }

  // --- WebSocket transport

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD });

  function onWebSocket(ws) {
    const conn = makeConn('ws',
      (text) => { if (ws.readyState === 1) ws.send(text); },
      (code) => {
        ws.close(code || 1000);
        const t = setTimeout(() => ws.terminate(), 1000);   // do not wait on a dead peer
        t.unref();
      });
    conn.ping = () => { if (ws.readyState === 1) ws.ping(); };
    conn.kill = () => ws.terminate();
    ws.on('pong', () => { conn.lastPong = Date.now(); });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return sendError(conn, ERROR.BAD_MESSAGE);
      let msg;
      try { msg = JSON.parse(data.toString('utf8')); } catch { return sendError(conn, ERROR.BAD_MESSAGE); }
      handleMessage(conn, msg);
    });
    ws.on('close', () => connectionLost(conn));
    ws.on('error', () => { /* 'close' follows */ });
  }

  // --- Fallback transport: Server-Sent Events down, POST up (SPEC 4.5)

  function openSse(req, res, query) {
    const pid = cleanPlayerId(query.get('pid'));
    if (!pid) return sendJson(res, 400, { ok: false });
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': open\n\n');
    req.socket.setNoDelay(true);
    const conn = makeConn('sse',
      (text) => res.write(`data: ${text}\n\n`),
      (code) => { res.write(`event: close\ndata: ${code || 1000}\n\n`); res.end(); });
    conn.kill = () => res.destroy();
    const old = sseByPid.get(pid);
    sseByPid.set(pid, conn);
    conn.ssePid = pid;
    if (old) old.close(CLOSE.REPLACED);
    req.on('close', () => {
      if (sseByPid.get(pid) === conn) sseByPid.delete(pid);
      connectionLost(conn);
    });
  }

  async function onSsePost(req, res, query) {
    const pid = cleanPlayerId(query.get('pid'));
    const conn = pid && sseByPid.get(pid);
    if (!conn || !conn.open) return sendJson(res, 409, { ok: false, error: 'no_stream' });
    let list;
    try { list = JSON.parse(await readBody(req, MAX_POST_BYTES)); } catch { return sendJson(res, 400, { ok: false }); }
    if (!Array.isArray(list)) return sendJson(res, 400, { ok: false });
    for (const msg of list) {
      // A phone on this transport can only speak for its own playerId.
      if (msg && (msg.type === MSG.HELLO || msg.type === MSG.CLAIM) && msg.playerId !== pid) { sendError(conn, ERROR.BAD_MESSAGE); continue; }
      handleMessage(conn, msg);
    }
    sendJson(res, 200, { ok: true });
  }

  // ---------------------------------------------------------------- 3. messages

  function sendError(conn, code, extra = {}) {
    conn.send({ type: MSG.ERROR, code, message: ERROR_TEXT[code] || code, ...extra });
  }

  function sendToHost(code, msg) {
    const r = rt.get(code);
    if (r && r.host) r.host.send(msg);
  }

  function notifySeat(code, seatNo) {
    const session = store.get(code);
    const seat = session && session.seats.find((s) => s.seat === seatNo);
    if (seat) sendToHost(code, { type: MSG.SEAT, seat: publicSeat(seat) });
  }

  function sessionMessage(session) {
    const urls = baseUrls();
    return { type: MSG.SESSION, code: session.code, primaryUrl: `${urls[0]}/phone.html?c=${session.code}`, urls, seats: session.seats.map(publicSeat) };
  }

  // Take a connection out of whatever seat or host slot it holds.
  // The seat itself stays held: only its "connected" flag goes off.
  function unbind(conn) {
    const { role, code, seat } = conn;
    conn.role = null;
    const r = code && rt.get(code);
    if (!r) return;
    if (role === 'phone') {
      if (r.phones.get(seat) !== conn) return;      // a newer socket already took over
      r.phones.delete(seat);
      if (store.setConnected(code, seat, false)) notifySeat(code, seat);
    } else if (role === 'host') {
      if (r.host !== conn) return;
      r.host = null;
      for (const p of r.phones.values()) p.send({ type: MSG.HOST_STATUS, connected: false });
    }
  }

  function bindPhone(conn, session, seat) {
    if (conn.role && (conn.code !== session.code || conn.seat !== seat.seat || conn.role !== 'phone')) unbind(conn);
    const r = runtime(session.code);
    const old = r.phones.get(seat.seat);
    conn.role = 'phone';
    conn.code = session.code;
    conn.seat = seat.seat;
    conn.playerId = seat.playerId;
    r.phones.set(seat.seat, conn);          // set first, so closing the old socket cannot mark the seat offline
    if (old && old !== conn) old.close(CLOSE.REPLACED);
    store.setConnected(session.code, seat.seat, true);
    conn.send({ type: MSG.WELCOME, seat: seat.seat, playerId: seat.playerId, name: seat.name, code: session.code,
      hostConnected: !!r.host, state: seat.state, calibration: seat.calibration });
    notifySeat(session.code, seat.seat);
  }

  function onHello(conn, msg, claim) {
    if (msg.v !== PROTOCOL_VERSION) return sendError(conn, ERROR.VERSION);
    const playerId = cleanPlayerId(msg.playerId);
    if (!playerId) return sendError(conn, ERROR.BAD_MESSAGE);
    const res = claim
      ? store.claim({ code: msg.code, playerId, name: msg.name, seat: msg.seat })
      : store.hello({ code: msg.code, playerId, name: msg.name, calibration: msg.calibration });
    if (!res.ok) return sendError(conn, res.error, { seats: res.seats });
    bindPhone(conn, res.session, res.seat);
  }

  function onHostHello(conn, msg) {
    if (msg.v !== PROTOCOL_VERSION) return sendError(conn, ERROR.VERSION);
    const hostId = typeof msg.hostId === 'string' ? msg.hostId.slice(0, 80) : null;
    const { session } = store.hostHello({ hostId, code: msg.code });
    if (conn.role) unbind(conn);
    const r = runtime(session.code);
    const old = r.host;
    conn.role = 'host';
    conn.code = session.code;
    r.host = conn;
    if (old && old !== conn) old.close(CLOSE.REPLACED);
    conn.send(sessionMessage(session));
    for (const p of r.phones.values()) p.send({ type: MSG.HOST_STATUS, connected: true });
    refreshNetwork().then(() => {
      // If the address changed, give the host the new join URL.
      const s = store.get(conn.code);
      if (conn.open && conn.role === 'host' && s && conn.sentUrl !== baseUrls()[0]) { conn.sentUrl = baseUrls()[0]; conn.send(sessionMessage(s)); }
    });
    conn.sentUrl = baseUrls()[0];
  }

  function onToPhone(conn, msg) {
    const seatNo = Number(msg.seat);
    const inner = msg.msg;
    const session = store.get(conn.code);
    const seat = session && session.seats.find((s) => s.seat === seatNo);
    if (!seat || !inner || typeof inner !== 'object' || !TO_PHONE_TYPES.has(inner.type)) return sendError(conn, ERROR.BAD_MESSAGE);
    if (seat.playerId === null) return;                        // nobody sits there
    if (inner.type === MSG.STATE) {
      store.setState(conn.code, seatNo, inner);
    } else if (inner.type === MSG.CALIBRATION) {
      if (!store.setCalibration(conn.code, seatNo, inner.calibration)) return sendError(conn, ERROR.BAD_MESSAGE);
      inner.calibration = cleanCalibration(inner.calibration);
      notifySeat(conn.code, seatNo);
    }
    const phone = rt.get(conn.code)?.phones.get(seatNo);
    if (phone) phone.send(inner);
  }

  function onKick(conn, msg) {
    const seatNo = Number(msg.seat);
    const r = runtime(conn.code);
    const phone = r.phones.get(seatNo);
    const res = store.kick(conn.code, seatNo);
    if (!res.ok) return sendError(conn, ERROR.BAD_MESSAGE);
    if (phone) {
      r.phones.delete(seatNo);
      phone.send({ type: MSG.KICKED });
      phone.close(CLOSE.KICKED);
    }
    notifySeat(conn.code, seatNo);
  }

  function onNewSession(conn) {
    const oldCode = conn.code;
    const r = runtime(oldCode);
    for (const phone of [...r.phones.values()]) {
      phone.send({ type: MSG.KICKED });
      phone.role = null;
      phone.close(CLOSE.KICKED);
    }
    rt.delete(oldCode);
    const { session } = store.newSession(oldCode);
    conn.code = session.code;
    cameraRelay.moveSession(oldCode, session.code);
    runtime(session.code).host = conn;
    conn.send(sessionMessage(session));
  }

  function handleMessage(conn, msg) {
    if (!conn.open) return;
    conn.lastSeen = Date.now();
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return sendError(conn, ERROR.BAD_MESSAGE);
    if (cameraRelay.handle(conn, msg)) return;

    // Any message from a seated phone shows it is alive.
    if (conn.role === 'phone' && rt.get(conn.code)?.phones.get(conn.seat) === conn) {
      if (store.setConnected(conn.code, conn.seat, true)) notifySeat(conn.code, conn.seat);
    }

    switch (msg.type) {
      case MSG.PING:
        return conn.send({ type: MSG.PONG, t: msg.t, serverT: Date.now() });
      case MSG.HELLO:
        return onHello(conn, msg, false);
      case MSG.CLAIM:
        return onHello(conn, msg, true);
      case MSG.HOST_HELLO:
        return onHostHello(conn, msg);
      default:
    }

    if (conn.role === 'phone') {
      switch (msg.type) {
        case MSG.SAMPLES:
          if (!Array.isArray(msg.s) || msg.s.length > MAX_SAMPLES_PER_BATCH) return sendError(conn, ERROR.BAD_MESSAGE);
          return sendToHost(conn.code, { type: MSG.SAMPLES, seat: conn.seat, playerId: conn.playerId,
            seq: msg.seq, tSend: msg.tSend, rateHz: msg.rateHz, s: msg.s });
        case MSG.BUTTON:
          if (!BUTTON_IDS.has(msg.id)) return sendError(conn, ERROR.BAD_MESSAGE);
          return sendToHost(conn.code, { type: MSG.BUTTON, seat: conn.seat, playerId: conn.playerId,
            id: msg.id, value: typeof msg.value === 'number' ? msg.value : null, n: Number(msg.n) || 0 });
        case MSG.SENSOR_STATUS:
          store.setSensor(conn.code, conn.seat, msg);
          return notifySeat(conn.code, conn.seat);
        default:
      }
    } else if (conn.role === 'host') {
      switch (msg.type) {
        case MSG.TO_PHONE: return onToPhone(conn, msg);
        case MSG.KICK: return onKick(conn, msg);
        case MSG.NEW_SESSION: return onNewSession(conn);
        default:
      }
    }
    return sendError(conn, ERROR.BAD_MESSAGE);
  }

  // ---------------------------------------------------------------- 4. heartbeat, start, stop

  function heartbeat() {
    const now = Date.now();
    for (const conn of [...conns]) {
      if (conn.role === 'host') {
        // A host tab in the background has slow timers. Use protocol pings for it,
        // which the browser answers by itself.
        if (now - Math.max(conn.lastPong, conn.lastSeen) > T.SOCKET_DEAD_MS) { conn.close(CLOSE.TIMEOUT); continue; }
        if (conn.ping) conn.ping();
        store.markHostSeen(conn.code);
        continue;
      }
      const silent = now - conn.lastSeen;
      if (silent > T.SOCKET_DEAD_MS) { conn.close(CLOSE.TIMEOUT); continue; }
      if (conn.role === 'phone' && silent > T.SEAT_OFFLINE_MS && rt.get(conn.code)?.phones.get(conn.seat) === conn) {
        if (store.setConnected(conn.code, conn.seat, false)) notifySeat(conn.code, conn.seat);
      }
    }
  }

  const tlsServer = https.createServer({ key: tls.key, cert: tls.cert }, (req, res) => {
    onRequest(req, res).catch?.(() => { try { res.destroy(); } catch { /* gone */ } });
  });
  tlsServer.on('upgrade', (req, socket, head) => {
    const p = req.url.split('?')[0];
    if (p !== WS_PATH) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, onWebSocket);
  });
  tlsServer.on('tlsClientError', () => { /* phones that have not accepted the certificate yet */ });
  tlsServer.on('clientError', (err, socket) => { socket.destroy(); });

  // Somebody typed the address without https. Send them to the right place.
  const plainServer = http.createServer((req, res) => {
    const host = req.headers.host || `localhost:${listenPort}`;
    res.writeHead(301, { Location: `https://${host}${req.url}`, 'Content-Length': 0, Connection: 'close' });
    res.end();
  });
  plainServer.on('clientError', (err, socket) => { socket.destroy(); });

  // One port for both: look at the first byte. 0x16 starts a TLS handshake.
  const sockets = new Set();
  const front = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => { /* dropped connections are normal */ });
    const idle = setTimeout(() => socket.destroy(), 10000);
    socket.once('data', (buf) => {
      clearTimeout(idle);
      socket.pause();
      socket.unshift(buf);
      (buf[0] === 0x16 ? tlsServer : plainServer).emit('connection', socket);
      process.nextTick(() => socket.resume());
    });
  });

  await new Promise((resolve, reject) => {
    front.once('error', (err) => {
      reject(err.code === 'EADDRINUSE' ? new Error(`Port ${port} is in use. Is Swing Golf already running?`) : err);
    });
    front.listen(port, '0.0.0.0', resolve);
  });
  listenPort = front.address().port;

  const beat = setInterval(heartbeat, Math.max(20, Math.min(1000, Math.round(T.SEAT_OFFLINE_MS / 6))));
  const pruner = setInterval(() => store.prune((code) => { const r = rt.get(code); return !!r && (!!r.host || r.phones.size > 0); }), 60000);
  pruner.unref();
  store.prune();

  async function close() {
    if (closed) return;
    clearInterval(beat);
    clearInterval(pruner);
    cameraRelay.close();
    closed = true;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    await saving;
    saveNow();
    for (const conn of [...conns]) { conn.open = false; try { conn.kill(); } catch { /* gone */ } }
    conns.clear();
    wss.close();
    await new Promise((resolve) => {
      front.close(() => resolve());
      for (const s of sockets) s.destroy();
    });
  }

  return { port: listenPort, urls: baseUrls(), close };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  startServer().then((server) => {
    console.log('Swing Golf is running.');
    console.log(`  Laptop:  https://localhost:${server.port}/`);
    for (const u of server.urls) console.log(`  Phones:  ${u}/phone.html`);
    console.log('The certificate is self-signed. Accept the browser warning once on each device.');
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      server.close().finally(() => process.exit(0));
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  }).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
