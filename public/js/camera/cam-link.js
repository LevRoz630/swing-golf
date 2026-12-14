// Camera phone network link: socket, identity, reconnect, clock sync, pose batching.
// Owner: camera-phone. No DOM, so the Node check script can run it with the "ws" package.

import { TIMING, CLOSE, PROTOCOL_VERSION } from '../shared/protocol.js';
import { CAM_MSG, CAM_TIMING } from './cam-protocol.js';

// Ping based clock offset against the server clock (pong.serverT, epoch ms).
// shared time = local time + offset. The estimate uses the ping with the shortest
// round trip in the window, which has the least room for asymmetric delay.
export function createClockSync({
  now = () => performance.now(),
  windowMs = CAM_TIMING.SYNC_WINDOW_MS,
  minSamples = CAM_TIMING.SYNC_MIN_SAMPLES,
} = {}) {
  let samples = [];
  let best = null;
  return {
    onPong(tEcho, serverT, tRecv = now()) {
      if (!Number.isFinite(tEcho) || !Number.isFinite(serverT)) return false;
      const rtt = tRecv - tEcho;
      if (rtt < 0 || rtt > 2000) return false;
      samples.push({ at: tRecv, rtt, offset: serverT - (tEcho + rtt / 2) });
      samples = samples.filter((s) => tRecv - s.at <= windowMs);
      best = samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
      return true;
    },
    get synced() { return samples.length >= minSamples; },
    get offset() { return best ? best.offset : 0; },
    get rttMs() { return best ? best.rtt : null; },
    get samples() { return samples.length; },
    toShared(tLocal) { return tLocal + (best ? best.offset : 0); },
    toLocal(tShared) { return tShared - (best ? best.offset : 0); },
    reset() { samples = []; best = null; },
  };
}

export function createCamLink({
  url,
  code,
  cameraId,
  name = 'Camera',
  ua = '',
  WebSocketImpl = globalThis.WebSocket,
  now = () => performance.now(),
} = {}) {
  const listeners = new Map();
  const clock = createClockSync({ now });
  let ws = null;
  let open = false;
  let welcomed = false;
  let watching = false;
  let stopped = true;
  let replaced = false;
  let retryMs = TIMING.RECONNECT_MIN_MS;
  let retryTimer = null;
  let pingTimer = null;
  let burstTimer = null;
  let flushTimer = null;
  let missedPongs = 0;
  let seq = 0;
  let queue = [];
  const stats = { sentFrames: 0, sentBatches: 0, droppedFrames: 0, connects: 0 };

  function emit(event, payload) {
    const set = listeners.get(event);
    if (set) for (const cb of [...set]) cb(payload);
  }
  function emitStatus() {
    emit('status', { connected: open, welcomed, watching, replaced, synced: clock.synced });
  }
  function send(msg) {
    if (!ws || ws.readyState !== 1) return false;
    try { ws.send(JSON.stringify(msg)); return true; } catch { return false; }
  }
  function ping() { send({ type: 'ping', t: now() }); }

  function clearTimers() {
    clearInterval(pingTimer); clearInterval(burstTimer); clearInterval(flushTimer);
    pingTimer = burstTimer = flushTimer = null;
  }

  function flush() {
    if (!queue.length) return;
    if (!welcomed) { stats.droppedFrames += queue.length; queue = []; return; }
    // Never build a backlog. Old pose frames are worth less than fresh ones.
    if (ws.bufferedAmount > 262144) { stats.droppedFrames += queue.length; queue = []; return; }
    const f = queue;
    queue = [];
    if (send({ type: CAM_MSG.POSE, seq, tSend: round2(clock.toShared(now())), f })) {
      seq += 1;
      stats.sentBatches += 1;
      stats.sentFrames += f.length;
    } else {
      stats.droppedFrames += f.length;
    }
  }

  function onMessage(ev) {
    let msg;
    try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;
    switch (msg.type) {
      case 'pong':
        missedPongs = 0;
        if (clock.onPong(msg.t, msg.serverT) && clock.samples === CAM_TIMING.SYNC_MIN_SAMPLES) emitStatus();
        break;
      case CAM_MSG.WELCOME:
        welcomed = true;
        retryMs = TIMING.RECONNECT_MIN_MS;
        if (typeof msg.code === 'string') code = msg.code;   // the host started a new session
        watching = !!msg.watching;
        emit('welcome', msg);
        emit('ctl', { active: msg.active !== false, watching });
        emitStatus();
        break;
      case CAM_MSG.CTL:
        if (typeof msg.watching === 'boolean') watching = msg.watching;
        emit('ctl', { active: msg.active !== false, watching });
        emitStatus();
        break;
      case 'error':
        emit('error', { code: msg.code, message: msg.message || '' });
        break;
      default:
        break;
    }
  }

  function scheduleRetry() {
    if (stopped || replaced || retryTimer) return;
    retryTimer = setTimeout(() => { retryTimer = null; openSocket(); }, retryMs);
    retryMs = Math.min(TIMING.RECONNECT_MAX_MS, retryMs * 1.5);
  }

  function openSocket() {
    if (stopped || ws) return;
    let sock;
    try { sock = new WebSocketImpl(url); } catch { scheduleRetry(); return; }
    ws = sock;
    stats.connects += 1;
    sock.addEventListener('open', () => {
      if (ws !== sock) return;
      open = true;
      missedPongs = 0;
      send({ type: CAM_MSG.HELLO, v: PROTOCOL_VERSION, code, cameraId, name, ua });
      let burst = CAM_TIMING.SYNC_BURST;
      ping();
      burstTimer = setInterval(() => {
        burst -= 1;
        if (burst <= 0) { clearInterval(burstTimer); burstTimer = null; return; }
        ping();
      }, CAM_TIMING.SYNC_BURST_GAP_MS);
      pingTimer = setInterval(() => {
        if (missedPongs >= 2) { try { sock.close(); } catch { /* closing anyway */ } return; }
        missedPongs += 1;
        ping();
      }, TIMING.PING_MS);
      flushTimer = setInterval(flush, CAM_TIMING.POSE_BATCH_MS);
      emitStatus();
    });
    sock.addEventListener('message', (ev) => { if (ws === sock) onMessage(ev); });
    sock.addEventListener('error', () => { /* a close event follows */ });
    sock.addEventListener('close', (ev) => {
      if (ws !== sock) return;
      ws = null; open = false; welcomed = false; watching = false;
      clearTimers();
      stats.droppedFrames += queue.length; queue = [];
      if (ev && ev.code === CLOSE.REPLACED) { replaced = true; emit('replaced', {}); }
      emitStatus();
      scheduleRetry();
    });
  }

  return {
    clock,
    stats,
    get code() { return code; },
    get connected() { return open && welcomed; },
    get watching() { return watching; },
    get replaced() { return replaced; },
    on(event, cb) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(cb);
      return () => listeners.get(event).delete(cb);
    },
    connect() { stopped = false; replaced = false; openSocket(); },
    // Reconnect now. The page calls this on visibilitychange, pageshow and online.
    kick() {
      if (stopped) return;
      replaced = false;
      if (ws) return;
      clearTimeout(retryTimer); retryTimer = null;
      retryMs = TIMING.RECONNECT_MIN_MS;
      openSocket();
    },
    setCode(next) {
      if (next === code) return;
      code = next;
      if (ws) { try { ws.close(); } catch { /* reconnects with the new code */ } }
    },
    // frame: { t: local performance time of capture in ms, lm, img }. Sent with t in the shared timebase.
    queueFrame(frame) {
      if (!open || !welcomed || !clock.synced) { stats.droppedFrames += 1; return false; }
      queue.push({ t: round2(clock.toShared(frame.t)), lm: frame.lm, img: frame.img ?? null });
      return true;
    },
    sendStatus(status) { return send({ type: CAM_MSG.STATUS, ...status }); },
    close() {
      stopped = true;
      clearTimeout(retryTimer); retryTimer = null;
      clearTimers();
      const sock = ws;
      ws = null; open = false; welcomed = false;
      if (sock) { try { sock.close(); } catch { /* already closed */ } }
    },
  };
}

function round2(x) { return Math.round(x * 100) / 100; }
