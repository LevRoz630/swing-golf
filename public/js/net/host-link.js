// Owner: server-phone. Host side connection, used by game-ui. See SPEC.md section 4.6.
//
// const link = createHostLink(); const session = await link.connect();
// The link reconnects forever and always asks for the same session code,
// so a reloaded host page gets the same seats back.

import { MSG, HAPTIC, CLOSE, TIMING, PROTOCOL_VERSION, WS_PATH } from '../shared/protocol.js';
import { STORAGE, MAX_SEATS } from '../shared/constants.js';

const HAPTIC_PATTERNS = {
  [HAPTIC.ADDRESS]: [40],
  [HAPTIC.IMPACT]: [90],
  [HAPTIC.ERROR]: [40, 70, 40],
  [HAPTIC.TURN]: [30, 60, 30, 60, 120],
};
const OFFSET_WINDOW_MS = 5000;

function emptySeat(n) {
  return { seat: n, playerId: null, name: '', connected: false, calibration: null, sensor: null, local: false };
}

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } };
}

function newId() {
  const c = globalThis.crypto;
  if (c && c.randomUUID) return c.randomUUID();
  return `h-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

// The second argument is for tests only: { WebSocketImpl, storage, now }.
export function createHostLink({ url } = {}, { WebSocketImpl = globalThis.WebSocket, storage, now = () => performance.now() } = {}) {
  if (!url) url = `wss://${globalThis.location.host}${WS_PATH}`;
  if (!storage) {
    try { storage = globalThis.localStorage; storage.getItem(STORAGE.HOST_ID); } catch { storage = null; }
    if (!storage) storage = memoryStorage();
  }
  const get = (k) => { try { return storage.getItem(k); } catch { return null; } };
  const put = (k, v) => { try { storage.setItem(k, v); } catch { /* storage full or blocked */ } };

  let hostId = get(STORAGE.HOST_ID);
  if (!hostId) { hostId = newId(); put(STORAGE.HOST_ID, hostId); }

  const listeners = new Map();          // event -> Set<cb>
  const serverSeats = Array.from({ length: MAX_SEATS }, (_, i) => emptySeat(i + 1));
  const localSeats = new Map();         // seatNo -> Seat
  const clock = new Map();              // seatNo -> { lastSeq, lastAt, offs: [{ at, d }], offset }
  const pendingState = new Map();       // seatNo -> state not delivered because the link was down

  let ws = null;
  let connected = false;
  let wanted = false;                   // connect() was called
  let replaced = false;                 // another host page took this session
  let session = null;
  let retryMs = TIMING.RECONNECT_MIN_MS;
  let retryTimer = null;
  let pingTimer = null;
  let unanswered = 0;
  let rev = 0;
  let firstSession = null;              // { resolve } of the connect() promise

  function emit(event, payload) {
    const set = listeners.get(event);
    if (!set) return;
    for (const cb of [...set]) {
      try { cb(payload); } catch (err) { console.error(err); }
    }
  }

  function on(event, cb) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(cb);
    return () => listeners.get(event).delete(cb);
  }

  function seats() {
    return serverSeats.map((s) => (s.playerId === null && localSeats.has(s.seat) ? localSeats.get(s.seat) : s));
  }

  function seatAt(n) { return seats().find((s) => s.seat === n) || null; }
  function isLocal(n) { const s = seatAt(n); return !!s && s.local; }

  function send(msg) {
    if (!ws || ws.readyState !== 1) return false;
    try { ws.send(JSON.stringify(msg)); return true; } catch { return false; }
  }

  function calibrations() {
    try { return JSON.parse(get(STORAGE.HOST_CALIBRATIONS) || '{}') || {}; } catch { return {}; }
  }

  // The host keeps a copy of every calibration. Give it back to a phone that lost its own.
  function restoreCalibration(seat) {
    if (!seat.playerId || seat.calibration || !seat.connected) return;
    const saved = calibrations()[seat.playerId];
    if (saved) send({ type: MSG.TO_PHONE, seat: seat.seat, msg: { type: MSG.CALIBRATION, calibration: saved } });
  }

  function setServerSeat(seat) {
    if (!seat || !(seat.seat >= 1 && seat.seat <= MAX_SEATS)) return;
    serverSeats[seat.seat - 1] = { ...emptySeat(seat.seat), ...seat, local: false };
    // A real phone on this seat number replaces a debug seat.
    if (seat.playerId !== null) localSeats.delete(seat.seat);
    if (seat.playerId === null) { clock.delete(seat.seat); pendingState.delete(seat.seat); }
  }

  function onSamples(msg) {
    const at = now();
    let c = clock.get(msg.seat);
    if (!c) { c = { lastSeq: null, lastAt: -Infinity, offs: [], offset: 0 }; clock.set(msg.seat, c); }
    let gap;
    if (msg.seq === 0) {
      // A new stream. It is a gap only when the old stream was still running a moment ago
      // (the phone page reloaded in the middle of a swing). Its clock starts again too.
      gap = at - c.lastAt < 1000 && c.lastSeq !== null;
      c.offs = [];
    } else {
      gap = c.lastSeq === null || msg.seq !== c.lastSeq + 1;
    }
    c.lastSeq = msg.seq;
    c.lastAt = at;
    if (typeof msg.tSend === 'number' && !isLocal(msg.seat)) {
      c.offs.push({ at, d: at - msg.tSend });
      while (c.offs.length && at - c.offs[0].at > OFFSET_WINDOW_MS) c.offs.shift();
      let min = Infinity;
      for (const o of c.offs) if (o.d < min) min = o.d;
      c.offset = min;
    }
    emit('samples', { seat: msg.seat, playerId: msg.playerId, seq: msg.seq, tSend: msg.tSend, rateHz: msg.rateHz, s: msg.s, gap });
  }

  // One entry point for every server -> host message. injectLocal() uses it too.
  function handle(msg) {
    if (!msg || typeof msg.type !== 'string') return;
    switch (msg.type) {
      case MSG.SESSION: {
        session = msg;
        put(STORAGE.HOST_CODE, msg.code);
        for (let i = 0; i < MAX_SEATS; i++) setServerSeat((msg.seats && msg.seats[i]) || emptySeat(i + 1));
        if (firstSession) { firstSession.resolve(msg); firstSession = null; }
        emit('session', msg);
        for (const s of seats()) emit('seat', s);
        for (const s of serverSeats) restoreCalibration(s);
        // States sent while the link was down.
        for (const [seatNo, state] of pendingState) {
          if (!isLocal(seatNo) && send({ type: MSG.TO_PHONE, seat: seatNo, msg: state })) pendingState.delete(seatNo);
        }
        break;
      }
      case MSG.SEAT:
        setServerSeat(msg.seat);
        emit('seat', seatAt(msg.seat.seat));
        restoreCalibration(serverSeats[msg.seat.seat - 1]);
        break;
      case MSG.BUTTON:
        emit('button', { seat: msg.seat, playerId: msg.playerId, id: msg.id, value: msg.value ?? null, n: msg.n });
        break;
      case MSG.SAMPLES:
        onSamples(msg);
        break;
      case MSG.PONG:
        unanswered = 0;
        break;
      case MSG.ERROR:
        emit('error', msg);
        break;
      default:
    }
  }

  function setConnected(on) {
    if (connected === on) return;
    connected = on;
    emit('status', { connected, replaced });
  }

  function scheduleRetry() {
    if (!wanted || replaced || retryTimer) return;
    retryTimer = setTimeout(() => { retryTimer = null; open(); }, retryMs);
    retryMs = Math.min(TIMING.RECONNECT_MAX_MS, Math.round(retryMs * 1.5));
  }

  function dropSocket() {
    clearInterval(pingTimer);
    pingTimer = null;
    if (!ws) return;
    const old = ws;
    ws = null;
    old.onopen = old.onmessage = old.onclose = old.onerror = null;
    try { old.close(); } catch { /* already closed */ }
  }

  function open() {
    if (!wanted) return;
    dropSocket();
    clearTimeout(retryTimer);
    retryTimer = null;
    let sock;
    try { sock = new WebSocketImpl(url); } catch { scheduleRetry(); return; }
    ws = sock;
    sock.onopen = () => {
      if (ws !== sock) return;
      retryMs = TIMING.RECONNECT_MIN_MS;
      unanswered = 0;
      replaced = false;
      send({ type: MSG.HOST_HELLO, v: PROTOCOL_VERSION, hostId, code: get(STORAGE.HOST_CODE) || null });
      setConnected(true);
      pingTimer = setInterval(() => {
        // Two pings with no pong: the socket is dead even if it has not said so.
        if (unanswered >= 2) { lost(0); return; }
        unanswered++;
        send({ type: MSG.PING, t: now() });
      }, TIMING.PING_MS);
    };
    sock.onmessage = (ev) => {
      if (ws !== sock) return;
      let msg;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch { return; }
      handle(msg);
    };
    sock.onclose = (ev) => { if (ws === sock) lost(ev && ev.code); };
    sock.onerror = () => { /* onclose follows */ };
  }

  function lost(code) {
    dropSocket();
    if (code === CLOSE.REPLACED) replaced = true;     // another tab is the host now. Do not fight it.
    const was = connected;
    setConnected(false);
    if (replaced && !was) emit('status', { connected: false, replaced: true });
    scheduleRetry();
  }

  function connect() {
    wanted = true;
    replaced = false;
    if (session && connected) return Promise.resolve(session);
    if (firstSession) return firstSession.promise;          // already connecting
    const waiter = {};
    waiter.promise = new Promise((resolve) => { waiter.resolve = resolve; });
    firstSession = waiter;
    open();
    return waiter.promise;
  }

  function close() {
    wanted = false;
    clearTimeout(retryTimer);
    retryTimer = null;
    dropSocket();
    setConnected(false);
  }

  function sendState(seatNo, phoneState) {
    rev = Math.max(rev + 1, Date.now());       // still rising after a host page reload
    const state = { ...phoneState, type: MSG.STATE, rev };
    if (isLocal(seatNo)) return state;
    if (send({ type: MSG.TO_PHONE, seat: seatNo, msg: state })) pendingState.delete(seatNo);
    else pendingState.set(seatNo, state);
    return state;
  }

  function haptic(seatNo, kind) {
    if (isLocal(seatNo)) return;
    send({ type: MSG.TO_PHONE, seat: seatNo, msg: { type: MSG.HAPTIC, kind, pattern: HAPTIC_PATTERNS[kind] || [40] } });
  }

  function setCalibration(seatNo, calibration) {
    const seat = seatAt(seatNo);
    if (!seat || !seat.playerId) return;
    const all = calibrations();
    all[seat.playerId] = calibration;
    put(STORAGE.HOST_CALIBRATIONS, JSON.stringify(all));
    if (seat.local) {
      seat.calibration = calibration;
      emit('seat', seat);
      return;
    }
    send({ type: MSG.TO_PHONE, seat: seatNo, msg: { type: MSG.CALIBRATION, calibration } });
  }

  function kick(seatNo) {
    if (localSeats.has(seatNo) && isLocal(seatNo)) {
      localSeats.delete(seatNo);
      emit('seat', seatAt(seatNo));
      return;
    }
    send({ type: MSG.KICK, seat: seatNo });
  }

  function newSession() {
    clock.clear();
    pendingState.clear();
    send({ type: MSG.NEW_SESSION });
  }

  function toHostTime(seatNo, tPhone) {
    if (isLocal(seatNo)) return tPhone;
    const c = clock.get(seatNo);
    return tPhone + (c ? c.offset : 0);
  }

  function addLocalSeat(seatNo, name) {
    if (!(seatNo >= 1 && seatNo <= MAX_SEATS)) return null;
    const playerId = `debug-${seatNo}`;
    const seat = { seat: seatNo, playerId, name: name || `Debug ${seatNo}`, connected: true,
      calibration: calibrations()[playerId] || null,
      sensor: { motion: 'unsupported', hasGyro: false, rateHz: 60, wakeLock: false }, local: true };
    localSeats.set(seatNo, seat);
    emit('seat', seatAt(seatNo));
    return seat;
  }

  function injectLocal(msg) {
    if (!msg || (msg.type !== MSG.BUTTON && msg.type !== MSG.SAMPLES)) return;
    const seat = seatAt(msg.seat);
    handle({ playerId: seat ? seat.playerId : `debug-${msg.seat}`, ...msg });
  }

  // Come back at once when the page is shown again or the network returns.
  if (typeof globalThis.addEventListener === 'function') {
    const wake = () => {
      if (!wanted) return;
      if (globalThis.document && globalThis.document.visibilityState === 'hidden') return;
      if (replaced) { replaced = false; retryMs = TIMING.RECONNECT_MIN_MS; open(); return; }
      if (!ws || ws.readyState > 1) { retryMs = TIMING.RECONNECT_MIN_MS; open(); }
    };
    globalThis.addEventListener('online', wake);
    globalThis.addEventListener('pageshow', wake);
    if (globalThis.document) globalThis.document.addEventListener('visibilitychange', wake);
  }

  return {
    connect, close, on, sendState, haptic, setCalibration, kick, newSession, toHostTime, addLocalSeat, injectLocal,
    get session() { return session; },
    get seats() { return seats(); },
    get connected() { return connected; },
    get hostId() { return hostId; },
  };
}
