// Host side adapter for the camera phone. Owner: camera-phone.
//
//   const capture = withCameraPhone(createBodyCapture(), { link });
//
// The returned object has the same interface as the capture of SPEC.md section 9
// (start, stop, setActive, status, source, videoEl, onFrame, latest, clip, playSynthetic),
// so the recorder, the figure and the metrics do not change. While a camera phone is
// connected its pose frames are used. When it drops, the laptop webcam capture takes over.
//
// The adapter opens its own WebSocket to /ws (role "watcher"), so host-link.js is not touched.
// Pose frames arrive with t in server epoch ms and leave here with t in host time
// (performance.now() of this page), as PoseFrame requires.

import { TIMING } from '../shared/protocol.js';
import { CAM_MSG, CAM_TIMING, CAM_PAGE } from './cam-protocol.js';
import { createClockSync } from './cam-link.js';
import { SKELETON } from './pose-convert.js';

export const PHONE_SETUP_LINE =
  'Put the camera phone on a stand 3 to 4 m from the player at hip height. The whole body must be in view.';

// Join link for the camera phone, from the session message of the host link.
export function cameraJoinUrl(session) {
  if (!session || !session.code) return null;
  const base = session.primaryUrl || (session.urls && session.urls[0]) || '';
  try {
    const u = new URL(base);
    return `${u.origin}${CAM_PAGE}?c=${session.code}`;
  } catch {
    return `${CAM_PAGE}?c=${session.code}`;
  }
}

// The remote source alone. Same shape as a capture, plus live, info, onChange, setCode.
export function createRemoteCamera({
  url = null,
  code = null,
  bufferMs = 12000,
  WebSocketImpl = globalThis.WebSocket,
  now = () => performance.now(),
} = {}) {
  const clock = createClockSync({ now });
  const frameCbs = new Set();
  const changeCbs = new Set();
  let frames = [];
  let ws = null;
  let open = false;
  let stopped = true;
  let retryMs = TIMING.RECONNECT_MIN_MS;
  let retryTimer = null;
  let pingTimer = null;
  let burstTimer = null;
  let staleTimer = null;
  let missedPongs = 0;
  let cam = { connected: false, cameraId: null, name: '', status: null };
  let lastCamMsgAt = -Infinity;
  let live = false;
  let active = false;
  let lastSeq = null;
  let previewEl = null;
  const stats = { frames: 0, gaps: 0, droppedUnsynced: 0, latencyMs: null };

  const wsUrl = () => url || `wss://${globalThis.location.host}/ws`;
  const send = (msg) => {
    if (!ws || ws.readyState !== 1) return false;
    try { ws.send(JSON.stringify(msg)); return true; } catch { return false; }
  };
  const ping = () => send({ type: 'ping', t: now() });

  function refresh() {
    const next = open && cam.connected && clock.synced && now() - lastCamMsgAt < CAM_TIMING.STALE_MS;
    if (next === live) return;
    live = next;
    if (live) send({ type: CAM_MSG.CTL, active });
    for (const cb of [...changeCbs]) cb({ live, name: cam.name, status: cam.status });
  }

  function onPose(msg) {
    lastCamMsgAt = now();
    if (!Array.isArray(msg.f)) return;
    if (lastSeq !== null && msg.seq !== lastSeq + 1) stats.gaps += 1;
    lastSeq = msg.seq;
    if (!clock.synced) { stats.droppedUnsynced += msg.f.length; return; }
    for (const f of msg.f) {
      if (!f || !Array.isArray(f.lm) || f.lm.length !== 33) continue;
      const frame = { t: clock.toLocal(f.t), lm: f.lm, img: f.img ?? null };
      const last = frames.length ? frames[frames.length - 1].t : -Infinity;
      if (!(frame.t > last)) continue;            // keep the buffer strictly ordered
      frames.push(frame);
      stats.frames += 1;
      stats.latencyMs = now() - frame.t;
      for (const cb of [...frameCbs]) cb(frame);
    }
    const cut = now() - bufferMs;
    let drop = 0;
    while (drop < frames.length && frames[drop].t < cut) drop += 1;
    if (drop) frames = frames.slice(drop);
    refresh();
  }

  function onMessage(ev) {
    let msg;
    try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch { return; }
    if (!msg) return;
    switch (msg.type) {
      case 'pong':
        missedPongs = 0;
        clock.onPong(msg.t, msg.serverT);
        refresh();
        break;
      case CAM_MSG.STATE:
        if (cam.cameraId !== msg.cameraId) lastSeq = null;
        cam = { connected: !!msg.connected, cameraId: msg.cameraId ?? null, name: msg.name || '', status: msg.status ?? cam.status };
        if (cam.connected) lastCamMsgAt = now();
        refresh();
        break;
      case CAM_MSG.STATUS:
        cam.status = msg;
        lastCamMsgAt = now();
        refresh();
        break;
      case CAM_MSG.POSE:
        onPose(msg);
        break;
      default:
        break;
    }
  }

  function clearTimers() {
    clearInterval(pingTimer); clearInterval(burstTimer);
    pingTimer = burstTimer = null;
  }
  function scheduleRetry() {
    if (stopped || retryTimer) return;
    retryTimer = setTimeout(() => { retryTimer = null; openSocket(); }, retryMs);
    retryMs = Math.min(TIMING.RECONNECT_MAX_MS, retryMs * 1.5);
  }
  function openSocket() {
    if (stopped || ws || !code) return;
    let sock;
    try { sock = new WebSocketImpl(wsUrl()); } catch { scheduleRetry(); return; }
    ws = sock;
    sock.addEventListener('open', () => {
      if (ws !== sock) return;
      open = true;
      missedPongs = 0;
      retryMs = TIMING.RECONNECT_MIN_MS;
      send({ type: CAM_MSG.WATCH, v: 1, code });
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
    });
    sock.addEventListener('message', (ev) => { if (ws === sock) onMessage(ev); });
    sock.addEventListener('error', () => { /* a close event follows */ });
    sock.addEventListener('close', () => {
      if (ws !== sock) return;
      ws = null; open = false;
      cam = { ...cam, connected: false };
      clearTimers();
      refresh();
      scheduleRetry();
    });
  }

  function drawPreview() {
    if (!previewEl || !previewEl.isConnected) return;
    const ctx = previewEl.getContext('2d');
    const w = previewEl.width;
    const h = previewEl.height;
    ctx.fillStyle = '#10161c';
    ctx.fillRect(0, 0, w, h);
    const f = frames.length ? frames[frames.length - 1] : null;
    if (!live || !f || !f.img || now() - f.t > 1000) return;
    ctx.strokeStyle = '#7fe0a0';
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (const [a, b] of SKELETON) {
      if (f.lm[a][3] < 0.3 || f.lm[b][3] < 0.3) continue;
      ctx.moveTo(f.img[a][0] * w, f.img[a][1] * h);
      ctx.lineTo(f.img[b][0] * w, f.img[b][1] * h);
    }
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(f.img[0][0] * w, f.img[0][1] * h, 8, 0, Math.PI * 2);
    ctx.stroke();
  }

  const remote = {
    clock,
    stats,
    get live() { return live; },
    get info() { return { connected: cam.connected, cameraId: cam.cameraId, name: cam.name, status: cam.status }; },
    get status() { return stopped ? 'off' : live ? 'running' : 'starting'; },
    get source() { return live ? 'camera' : null; },
    get videoEl() { return null; },               // only pose frames leave the phone, no video
    // A small canvas with the phone's skeleton, to place where the webcam picture would go.
    get previewEl() {
      if (!previewEl && typeof document !== 'undefined') {
        previewEl = document.createElement('canvas');
        previewEl.width = 270;
        previewEl.height = 360;
        previewEl.className = 'camera-phone-preview';
        setInterval(drawPreview, 100);
      }
      return previewEl;
    },
    async start() {
      if (stopped) {
        stopped = false;
        staleTimer = setInterval(refresh, 1000);
        if (staleTimer.unref) staleTimer.unref();
        openSocket();
      }
      return { ok: live, reason: live ? null : 'no_camera' };
    },
    stop() {
      stopped = true;
      clearTimeout(retryTimer); retryTimer = null;
      clearInterval(staleTimer); staleTimer = null;
      clearTimers();
      const sock = ws;
      ws = null; open = false;
      if (sock) { try { sock.close(); } catch { /* already closed */ } }
      cam = { ...cam, connected: false };
      refresh();
    },
    setCode(next) {
      if (!next || next === code) return;
      code = next;
      if (open) send({ type: CAM_MSG.WATCH, v: 1, code });
      else openSocket();
    },
    setActive(on) {
      active = !!on;
      if (live) send({ type: CAM_MSG.CTL, active });
    },
    onFrame(cb) { frameCbs.add(cb); return () => frameCbs.delete(cb); },
    onChange(cb) { changeCbs.add(cb); return () => changeCbs.delete(cb); },
    latest() { return frames.length ? frames[frames.length - 1] : null; },
    clip(t0, t1) {
      const out = frames.filter((f) => f.t >= t0 && f.t <= t1);
      const span = out.length > 1 ? out[out.length - 1].t - out[0].t : 0;
      return { frames: out, t0, t1, fps: span > 0 ? ((out.length - 1) * 1000) / span : 0, source: 'camera' };
    },
    playSynthetic() { /* the phone has no synthetic source */ },
  };
  return remote;
}

// Wrap the laptop capture. The camera phone is preferred while it is connected.
export function withCameraPhone(local, { link = null, code = null, url = null, WebSocketImpl, now } = {}) {
  const remote = createRemoteCamera({
    url, code: code || (link && link.session && link.session.code) || null,
    ...(WebSocketImpl ? { WebSocketImpl } : {}), ...(now ? { now } : {}),
  });
  const frameCbs = new Set();
  const sourceCbs = new Set();
  let active = false;
  let wanted = null;          // options of the last start() call for a real camera, kept for a late webcam start
  let localStarted = false;
  let localStarting = null;

  const usePhone = () => remote.live;
  const origin = () => (usePhone() ? 'phone' : local.source === 'synthetic' ? 'synthetic' : local.source === 'camera' ? 'webcam' : null);

  local.onFrame((f) => { if (!usePhone()) for (const cb of [...frameCbs]) cb(f); });
  remote.onFrame((f) => { if (usePhone()) for (const cb of [...frameCbs]) cb(f); });

  async function startLocal(opts) {
    if (localStarting) return localStarting;
    localStarting = (async () => {
      const res = await local.start(opts);
      localStarted = !!(res && res.ok);
      localStarting = null;
      if (localStarted) local.setActive(active && !usePhone());
      return res;
    })();
    return localStarting;
  }

  remote.onChange(() => {
    if (usePhone()) {
      if (localStarted) local.setActive(false);     // the laptop stops tracking, saves CPU
      remote.setActive(active);
    } else if (wanted && !localStarted) {
      startLocal(wanted).then(notify);              // the phone dropped before the webcam was ever opened
    } else if (localStarted) {
      local.setActive(active);
    }
    notify();
  });
  function notify() {
    const o = origin();
    for (const cb of [...sourceCbs]) cb({ origin: o, status: capture.status });
  }

  if (link && typeof link.on === 'function') {
    link.on('session', (s) => { if (s && s.code) remote.setCode(s.code); });
  }
  remote.start();

  const capture = {
    async start(opts = {}) {
      const source = opts.source || 'camera';
      if (source !== 'camera') { wanted = null; return startLocal(opts); }
      wanted = opts;
      if (usePhone()) return { ok: true, reason: null };   // the webcam opens later, only if the phone drops
      const res = await startLocal(opts);
      if (!res.ok && usePhone()) return { ok: true, reason: null };
      return res;
    },
    stop() {
      wanted = null;
      localStarted = false;
      active = false;
      remote.setActive(false);
      local.stop();
    },
    setActive(on) {
      active = !!on;
      if (usePhone()) {
        remote.setActive(active);
      } else {
        remote.setActive(false);
        if (localStarted) local.setActive(active);
      }
    },
    get status() { return usePhone() ? 'running' : local.status; },
    get source() { return usePhone() ? 'camera' : local.source; },
    get videoEl() { return usePhone() ? null : local.videoEl; },
    onFrame(cb) { frameCbs.add(cb); return () => frameCbs.delete(cb); },
    latest() { return usePhone() ? remote.latest() : local.latest(); },
    clip(t0, t1) {
      if (!usePhone()) return local.clip(t0, t1);
      const rec = remote.clip(t0, t1);
      if (rec.frames.length >= 3 || !localStarted) return rec;
      const alt = local.clip(t0, t1);
      return alt && alt.frames && alt.frames.length > rec.frames.length ? alt : rec;
    },
    playSynthetic(opts) { return local.playSynthetic(opts); },

    // Extras for the lobby and HUD. Nothing else needs them.
    get origin() { return origin(); },                 // 'phone' | 'webcam' | 'synthetic' | null
    get phone() { return { live: remote.live, ...remote.info, stats: remote.stats, rttMs: remote.clock.rttMs }; },
    get previewEl() { return remote.previewEl; },
    get setupLine() { return PHONE_SETUP_LINE; },
    cameraUrl() { return cameraJoinUrl(link && link.session); },
    onSourceChange(cb) { sourceCbs.add(cb); return () => sourceCbs.delete(cb); },
    dispose() { remote.stop(); },
  };
  return capture;
}
