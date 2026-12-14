// Owner: server-phone. Private helper of the phone page: identity, hello, reconnect, heartbeat.
// No DOM here. The phone page and tools/fake-phone.mjs both use this file, so the
// Node checks run the same reconnect code as a real phone.
//
// makeTransport(kind, cb) -> { send(obj) -> boolean, close() }
//   kind: 'ws' | 'sse'.  cb: { open(), msg(obj), close(code, opened) }

import { MSG, ERROR, CLOSE, TIMING, PROTOCOL_VERSION } from '../shared/protocol.js';

const MAX_PENDING_BATCHES = 60;      // about 3 s of samples kept while the socket is down
const WS_FAILS_BEFORE_FALLBACK = 3;

export function createPhoneLink({ playerId, makeTransport, probe = async () => false, now = () => performance.now(), ua = '', timing = TIMING, startKind = 'ws' } = {}) {
  const listeners = new Map();
  const id = { code: null, name: '', calibration: null };

  let wanted = false;          // we want to be seated; keep trying forever
  let suspended = false;       // test hook: a frozen page (locked screen)
  let replaced = false;        // the same player opened another tab
  let tr = null;               // current transport
  let cur = null;              // token of the current transport, to ignore late events of old ones
  let sockOpen = false;
  let seated = false;
  let seat = 0;
  let hostConnected = false;
  let kind = startKind;
  let wsFails = 0;
  let retryMs = timing.RECONNECT_MIN_MS;
  let retryTimer = null;
  let pingTimer = null;
  let unanswered = 0;
  let state = null;
  let lastRev = 0;
  let armed = false;
  let seq = 0;
  let pending = [];
  let pressN = 0;
  let lastSensor = null;
  let connects = 0;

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
  const changed = () => emit('change', status());

  function status() {
    return {
      socket: replaced ? 'replaced' : sockOpen ? 'open' : !wanted ? 'idle' : connects > 1 || retryTimer ? 'down' : 'connecting',
      seated, seat, hostConnected, code: id.code, name: id.name, transport: kind, armed,
    };
  }

  function send(msg) { return !!tr && sockOpen && !suspended && tr.send(msg); }

  function sendHello() {
    send({ type: MSG.HELLO, v: PROTOCOL_VERSION, code: id.code, playerId, name: id.name, calibration: id.calibration, ua });
  }

  function dropTransport() {
    clearInterval(pingTimer);
    pingTimer = null;
    cur = null;
    sockOpen = false;
    seated = false;
    if (tr) { const old = tr; tr = null; try { old.close(); } catch { /* gone */ } }
  }

  function scheduleRetry() {
    if (!wanted || suspended || replaced || retryTimer) return;
    retryTimer = setTimeout(() => { retryTimer = null; open(); }, retryMs);
    retryMs = Math.min(timing.RECONNECT_MAX_MS, Math.round(retryMs * 1.5));
  }

  function open() {
    if (!wanted || suspended) return;
    dropTransport();
    clearTimeout(retryTimer);
    retryTimer = null;
    connects++;
    const token = {};
    cur = token;
    try {
      tr = makeTransport(kind, {
        open: () => { if (cur === token) onOpen(); },
        msg: (m) => { if (cur === token) onMessage(m); },
        close: (code, opened) => { if (cur === token) onClose(code, opened); },
      });
    } catch {
      cur = null;
      tr = null;
      scheduleRetry();
    }
    changed();
  }

  function onOpen() {
    sockOpen = true;
    unanswered = 0;
    wsFails = 0;
    retryMs = timing.RECONNECT_MIN_MS;
    sendHello();                                   // every new socket starts with hello
    clearInterval(pingTimer);
    pingTimer = setInterval(() => {
      // Two pings with no pong: the socket is dead even if it has not said so.
      if (unanswered >= 2) { open(); return; }
      unanswered++;
      send({ type: MSG.PING, t: now() });
    }, timing.PING_MS);
    changed();
  }

  function onClose(code, opened) {
    dropTransport();
    if (!opened && kind === 'ws') {
      wsFails++;
      if (wsFails >= WS_FAILS_BEFORE_FALLBACK) {
        // The page loads but the socket does not: some iOS versions refuse wss to a
        // self-signed certificate. Use the plain HTTPS transport instead.
        Promise.resolve().then(probe).then((ok) => { if (ok && kind === 'ws') { kind = 'sse'; emit('transport', kind); } }).catch(() => {});
      }
    }
    if (code === CLOSE.REPLACED) { replaced = true; changed(); return; }
    scheduleRetry();
    changed();
  }

  function setArmed(on) {
    if (on === armed) return;
    armed = on;
    seq = 0;
    pending = [];
    emit('armed', armed);
  }

  function applyState(s, force) {
    if (!s || typeof s !== 'object') {
      if (!force) return;
      state = null;
      lastRev = 0;
      setArmed(false);
    } else {
      const rev = Number(s.rev) || 0;
      if (!force && rev < lastRev) return;         // an older state arrived late
      state = s;
      lastRev = rev;
      setArmed(s.armed === true);
    }
    emit('state', state);
  }

  function flushPending() {
    if (!armed) { pending = []; return; }
    const list = pending;
    pending = [];
    for (const m of list) { m.tSend = now(); send(m); }
  }

  function onMessage(msg) {
    if (!msg || typeof msg.type !== 'string') return;
    switch (msg.type) {
      case MSG.WELCOME:
        seated = true;
        seat = msg.seat;
        id.name = msg.name || id.name;
        id.code = msg.code || id.code;
        hostConnected = !!msg.hostConnected;
        if (msg.calibration) id.calibration = msg.calibration;
        applyState(msg.state, true);               // the server copy wins after any reconnect
        emit('welcome', msg);
        if (lastSensor) send({ type: MSG.SENSOR_STATUS, ...lastSensor });
        flushPending();
        changed();
        break;
      case MSG.ERROR:
        if (msg.code === ERROR.NO_SESSION) { wanted = false; dropTransport(); }
        emit('error', msg);
        changed();
        break;
      case MSG.PONG:
        unanswered = 0;
        break;
      case MSG.HOST_STATUS:
        hostConnected = !!msg.connected;
        if (hostConnected) lastRev = 0;            // a reloaded host page may count from a lower number
        changed();
        break;
      case MSG.KICKED:
        wanted = false;
        dropTransport();
        clearTimeout(retryTimer);
        retryTimer = null;
        applyState(null, true);
        emit('kicked');
        changed();
        break;
      case MSG.STATE:
        applyState(msg, false);
        break;
      case MSG.HAPTIC:
        emit('haptic', msg);
        break;
      case MSG.CALIBRATION:
        if (msg.calibration) { id.calibration = msg.calibration; emit('calibration', msg.calibration); }
        break;
      default:
    }
  }

  // Sit down, or come back. Safe to call again with a new code or name.
  function join({ code, name, calibration } = {}) {
    if (code !== undefined) id.code = code;
    if (name !== undefined) id.name = name;
    if (calibration !== undefined) id.calibration = calibration;
    wanted = true;
    replaced = false;
    if (sockOpen) sendHello(); else open();
  }

  function leave() {
    wanted = false;
    clearTimeout(retryTimer);
    retryTimer = null;
    dropTransport();
    changed();
  }

  // The page is visible again, or the network is back. force = make a new socket even if the old one looks open.
  function wake({ force = false } = {}) {
    if (!wanted || suspended) return;
    if (replaced) { replaced = false; retryMs = timing.RECONNECT_MIN_MS; open(); return; }
    if (force || !tr) { retryMs = timing.RECONNECT_MIN_MS; open(); }
  }

  function claim(seatNo) {
    return send({ type: MSG.CLAIM, v: PROTOCOL_VERSION, code: id.code, playerId, name: id.name, seat: seatNo });
  }

  function press(buttonId, value = null) {
    if (!seated || armed) return false;            // while armed all touches are ignored
    return send({ type: MSG.BUTTON, id: buttonId, value, n: ++pressN });
  }

  function sendSamples(samples, rateHz) {
    if (!armed || !samples.length) return;
    const msg = { type: MSG.SAMPLES, seq: seq++, tSend: now(), rateHz, s: samples };
    if (seated && send(msg)) return;
    // Socket down for a moment: keep the batch and send it after the reconnect, so a swing is not lost.
    pending.push(msg);
    if (pending.length > MAX_PENDING_BATCHES) pending.shift();   // the missing seq shows the host there was a gap
  }

  function sendSensorStatus(s) {
    lastSensor = { motion: s.motion, hasGyro: !!s.hasGyro, rateHz: s.rateHz || 0, wakeLock: !!s.wakeLock };
    if (seated) send({ type: MSG.SENSOR_STATUS, ...lastSensor });
  }

  // Test hooks. suspend() acts like a locked phone: timers stop, nothing is sent, the socket is left alone.
  function suspend() {
    suspended = true;
    clearInterval(pingTimer);
    pingTimer = null;
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  function resume() {
    suspended = false;
    wake({ force: true });
  }

  return {
    on, join, leave, wake, claim, press, sendSamples, sendSensorStatus, hello: sendHello, suspend, resume,
    get status() { return status(); },
    get state() { return state; },
    get identity() { return { playerId, ...id }; },
    get armed() { return armed; },
  };
}
