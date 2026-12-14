// Camera phone page. Owner: camera-phone.
// Opens the rear camera, runs the pose landmarker on the phone and sends pose frames only.

import { CAM_STORAGE, CAM_TIMING, VIEW } from './cam-protocol.js';
import { createCamLink } from './cam-link.js';
import {
  SKELETON, toFigureLandmarks, toImagePoints, createPoseSmoother, createFacingLock,
  rotateForView, checkFraming, createRateMeter, roundFrame,
} from './pose-convert.js';

const WASM_PATH = '/vendor/mediapipe/wasm';
const MODELS = {
  lite: '/vendor/models/pose_landmarker_lite.task',
  full: '/vendor/models/pose_landmarker_full.task',   // used only when the file is there and the phone keeps up
};
const IDLE_TRACK_GAP_MS = 200;   // tracking rate while the game is not recording a swing

const $ = (id) => document.getElementById(id);
const el = {
  video: $('video'), overlay: $('overlay'), hud: $('hud'), conn: $('conn'), rates: $('rates'),
  tracker: $('tracker'), clock: $('clock'), lock: $('lock'), framing: $('framing'), bar: $('bar'),
  viewBtn: $('viewBtn'), shutterBtn: $('shutterBtn'), setup: $('setup'), code: $('code'),
  view: $('view'), start: $('start'), setupMsg: $('setupMsg'),
};

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

function cameraId() {
  let id = store.get(CAM_STORAGE.CAMERA_ID);
  if (!id) {
    id = crypto.randomUUID ? crypto.randomUUID() : `cam-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    store.set(CAM_STORAGE.CAMERA_ID, id);
  }
  return id;
}

const state = {
  link: null,
  track: null,
  landmarker: null,
  vision: null,
  delegate: null,
  model: 'lite',
  fullTried: false,
  view: store.get(CAM_STORAGE.VIEW) === VIEW.DOWN_THE_LINE ? VIEW.DOWN_THE_LINE : VIEW.FACE_ON,
  active: true,          // the host turns this off between swings
  watching: false,
  wakeLock: null,
  wakeOk: false,
  settings: {},
  lastTs: 0,
  lastTrackAt: 0,
  lastPresented: null,
  frameAgeMs: null,
  captureClock: 'unknown',
  inferMs: 0,
  framing: { state: 'none', message: 'No person found.' },
  fastShutter: false,
  error: null,
  linkError: null,
  startedAt: 0,
};

const camMeter = createRateMeter(2000);
const trackMeter = createRateMeter(2000);
const smoother = createPoseSmoother();
const facing = createFacingLock();

// ---------- setup screen ----------

const urlCode = new URLSearchParams(location.search).get('c');
el.code.value = (urlCode || store.get(CAM_STORAGE.LAST_CODE) || '').toUpperCase().slice(0, 4);
el.view.value = state.view;
el.start.addEventListener('click', start);

async function start() {
  const code = el.code.value.trim().toUpperCase();
  if (code.length !== 4) { el.setupMsg.textContent = 'Type the 4 character code shown on the laptop.'; return; }
  state.view = el.view.value === VIEW.DOWN_THE_LINE ? VIEW.DOWN_THE_LINE : VIEW.FACE_ON;
  store.set(CAM_STORAGE.VIEW, state.view);
  store.set(CAM_STORAGE.LAST_CODE, code);
  el.start.disabled = true;
  el.setupMsg.textContent = 'Opening the camera.';
  requestWakeLock();                    // inside the tap

  try {
    await openCamera();
  } catch (err) {
    el.start.disabled = false;
    el.setupMsg.textContent = err && err.name === 'NotAllowedError'
      ? 'Camera access was refused. Allow the camera for this page and try again.'
      : 'No camera could be opened on this phone.';
    return;
  }

  el.setup.hidden = true;
  el.hud.hidden = false; el.framing.hidden = false; el.bar.hidden = false;
  state.startedAt = performance.now();
  connect(code);
  renderViewBtn();
  startFrameLoop();
  setInterval(tickStatus, CAM_TIMING.STATUS_MS);
  loadTracker('lite').catch(() => {});
}

// ---------- camera ----------

async function openCamera() {
  const base = { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } };
  const tries = [
    { ...base, frameRate: { min: 50, ideal: 60 } },    // 60 fps or fail, so the next try can ask for 30
    { ...base, frameRate: { ideal: 30 } },
    { facingMode: { ideal: 'environment' } },
    true,
  ];
  let stream = null;
  let lastErr = null;
  for (const video of tries) {
    try { stream = await navigator.mediaDevices.getUserMedia({ video, audio: false }); break; } catch (err) {
      lastErr = err;
      if (err && err.name === 'NotAllowedError') throw err;
    }
  }
  if (!stream) throw lastErr || new Error('no camera');
  state.track = stream.getVideoTracks()[0];
  state.settings = state.track.getSettings ? state.track.getSettings() : {};
  el.video.srcObject = stream;
  await el.video.play().catch(() => {});
}

async function toggleFastShutter() {
  const track = state.track;
  const caps = track && track.getCapabilities ? track.getCapabilities() : {};
  if (!caps.exposureMode || !caps.exposureMode.includes('manual') || !caps.exposureTime) {
    el.shutterBtn.textContent = 'No manual shutter here';
    el.shutterBtn.disabled = true;
    return;
  }
  try {
    if (!state.fastShutter) {
      // exposureTime is in units of 100 microseconds. 20 = 1/500 s.
      const t = Math.min(caps.exposureTime.max, Math.max(caps.exposureTime.min, 20));
      const adv = { exposureMode: 'manual', exposureTime: t };
      if (caps.iso && Number.isFinite(caps.iso.max)) adv.iso = Math.min(caps.iso.max, 1600);
      await track.applyConstraints({ advanced: [adv] });
      state.fastShutter = true;
    } else {
      await track.applyConstraints({ advanced: [{ exposureMode: 'continuous' }] });
      state.fastShutter = false;
    }
  } catch {
    state.fastShutter = false;
    el.shutterBtn.textContent = 'Shutter change failed';
    return;
  }
  el.shutterBtn.classList.toggle('on', state.fastShutter);
  el.shutterBtn.textContent = state.fastShutter ? 'Fast shutter on. Needs bright light.' : 'Fast shutter';
}
el.shutterBtn.addEventListener('click', toggleFastShutter);

// ---------- pose tracker ----------

async function loadTracker(model) {
  const { FilesetResolver, PoseLandmarker } = await import('/vendor/mediapipe/vision_bundle.mjs');
  if (!state.vision) state.vision = await FilesetResolver.forVisionTasks(WASM_PATH);
  const make = (delegate) => PoseLandmarker.createFromOptions(state.vision, {
    baseOptions: { modelAssetPath: MODELS[model], delegate },
    runningMode: 'VIDEO',
    numPoses: 1,
  });
  let next = null;
  let delegate = state.delegate === 'CPU' ? 'CPU' : 'GPU';
  try {
    next = await make(delegate);
  } catch {
    if (delegate === 'GPU') {
      delegate = 'CPU';
      try { next = await make('CPU'); } catch { next = null; }
    }
  }
  if (!next) {
    if (!state.landmarker) state.error = 'The pose tracker did not load.';
    return false;
  }
  const old = state.landmarker;
  state.landmarker = next; state.delegate = delegate; state.model = model; state.error = null;
  trackMeter.reset();
  if (old) { try { old.close(); } catch { /* already closed */ } }
  return true;
}

// Move to the full model only when the file is vendored and the lite model leaves a lot of spare time.
async function maybeUpgradeModel() {
  if (state.fullTried || state.model !== 'lite' || !state.landmarker || !state.active) return;
  if (performance.now() - state.startedAt < 8000) return;
  const camFps = camMeter.fps;
  if (camFps < 20 || trackMeter.fps < camFps * 0.9 || state.inferMs > 400 / camFps) return;
  state.fullTried = true;
  try {
    const head = await fetch(MODELS.full, { method: 'HEAD' });
    if (!head.ok) return;
  } catch { return; }
  if (!(await loadTracker('full'))) return;
  setTimeout(() => {
    if (state.model === 'full' && trackMeter.fps < camMeter.fps * 0.85) loadTracker('lite').catch(() => {});
  }, 5000);
}

// ---------- frame loop ----------

function startFrameLoop() {
  const v = el.video;
  if (typeof v.requestVideoFrameCallback === 'function') {
    const cb = (nowT, meta) => { v.requestVideoFrameCallback(cb); onVideoFrame(nowT, meta); };
    v.requestVideoFrameCallback(cb);
  } else {
    let lastTime = -1;
    const raf = () => {
      requestAnimationFrame(raf);
      if (v.readyState >= 2 && v.currentTime !== lastTime) { lastTime = v.currentTime; onVideoFrame(performance.now(), null); }
    };
    requestAnimationFrame(raf);
  }
}

// Capture time of the frame on this page's performance clock.
function captureTimeOf(nowT, meta) {
  if (meta && Number.isFinite(meta.captureTime)) {
    const age = nowT - meta.captureTime;
    if (age >= 0 && age < 500) { state.captureClock = 'camera'; state.frameAgeMs = age; return meta.captureTime; }
  }
  if (meta && Number.isFinite(meta.presentationTime)) {
    const age = nowT - meta.presentationTime;
    if (age >= -50 && age < 500) { state.captureClock = 'display'; state.frameAgeMs = null; return Math.min(nowT, meta.presentationTime); }
  }
  state.captureClock = 'callback'; state.frameAgeMs = null;
  return nowT;
}

function onVideoFrame(nowT, meta) {
  // Real camera rate: presentedFrames also counts frames this callback never saw.
  if (meta && Number.isFinite(meta.presentedFrames)) {
    const n = state.lastPresented === null ? 1 : Math.max(1, meta.presentedFrames - state.lastPresented);
    state.lastPresented = meta.presentedFrames;
    camMeter.tick(nowT, n);
  } else {
    camMeter.tick(nowT, 1);
  }
  const lm = state.landmarker;
  const v = el.video;
  if (!lm || v.readyState < 2 || !v.videoWidth) return;
  const recording = state.active && state.watching;
  if (!recording && nowT - state.lastTrackAt < IDLE_TRACK_GAP_MS) return;
  state.lastTrackAt = nowT;

  const tCap = captureTimeOf(nowT, meta);
  const ts = Math.max(state.lastTs + 1, Math.round(tCap));   // the landmarker needs rising time stamps
  state.lastTs = ts;
  let result;
  const t0 = performance.now();
  try {
    result = lm.detectForVideo(v, ts);
  } catch {
    // A GPU tracker can fail on its first frame. Go to CPU once.
    if (state.delegate === 'GPU') {
      state.delegate = 'CPU';
      state.landmarker = null;
      try { lm.close(); } catch { /* already closed */ }
      loadTracker(state.model).catch(() => {});
    }
    return;
  }
  state.inferMs += 0.2 * (performance.now() - t0 - state.inferMs);
  trackMeter.tick(nowT, 1);

  const world = result && result.worldLandmarks && result.worldLandmarks[0];
  const image = result && result.landmarks && result.landmarks[0];
  if (!world || !image || world.length !== 33) {
    state.framing = checkFraming(null, null);
    smoother.reset();
    draw(null, null);
    return;
  }
  const raw = smoother.apply(toFigureLandmarks(world), tCap);
  const img = toImagePoints(image);
  const side = state.view === VIEW.DOWN_THE_LINE ? facing.update(raw, tCap) : 1;
  state.framing = checkFraming(img, raw);
  if (state.link && state.watching) {
    state.link.queueFrame(roundFrame({ t: tCap, lm: rotateForView(raw, state.view, side), img }));
  }
  draw(img, raw);
}

function draw(img, lm) {
  const c = el.overlay;
  const v = el.video;
  if (c.width !== v.videoWidth || c.height !== v.videoHeight) { c.width = v.videoWidth; c.height = v.videoHeight; }
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  if (!img) return;
  const col = state.framing.state === 'ok' ? '#7fe0a0' : '#ffc857';
  ctx.lineWidth = Math.max(3, c.width / 180);
  ctx.strokeStyle = col;
  ctx.fillStyle = col;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const [a, b] of SKELETON) {
    if (lm[a][3] < 0.3 || lm[b][3] < 0.3) continue;
    ctx.moveTo(img[a][0] * c.width, img[a][1] * c.height);
    ctx.lineTo(img[b][0] * c.width, img[b][1] * c.height);
  }
  ctx.stroke();
  for (const i of [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) {
    if (lm[i][3] < 0.3) continue;
    ctx.beginPath();
    ctx.arc(img[i][0] * c.width, img[i][1] * c.height, ctx.lineWidth * 1.2, 0, Math.PI * 2);
    ctx.fill();
  }
}

// ---------- link ----------

function connect(code) {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const link = createCamLink({
    url: `${proto}://${location.host}/ws`,
    code,
    cameraId: cameraId(),
    name: 'Camera phone',
    ua: navigator.userAgent,
  });
  state.link = link;
  link.on('welcome', (msg) => {
    state.linkError = null;
    if (msg.code) store.set(CAM_STORAGE.LAST_CODE, msg.code);
  });
  link.on('ctl', ({ active, watching }) => { state.active = active; state.watching = watching; });
  link.on('status', (s) => { state.watching = s.watching; renderHud(); });
  link.on('error', (e) => { state.linkError = e.code; renderHud(); });
  link.on('replaced', () => renderHud());
  link.connect();
  el.conn.addEventListener('click', () => link.kick());
}

function tickStatus() {
  const s = state.settings;
  if (state.link) {
    state.link.sendStatus({
      camFps: round1(camMeter.fps),
      trackFps: round1(trackMeter.fps),
      settingsFps: Number.isFinite(s.frameRate) ? round1(s.frameRate) : null,
      width: el.video.videoWidth, height: el.video.videoHeight,
      delegate: state.delegate, model: state.model,
      view: state.view,
      framing: state.framing.state,
      wakeLock: state.wakeOk,
      active: state.active,
      captureClock: state.captureClock,
      rttMs: state.link.clock.rttMs === null ? null : round1(state.link.clock.rttMs),
      visible: document.visibilityState === 'visible',
    });
  }
  maybeUpgradeModel();
  renderHud();
}

// ---------- screen ----------

function renderHud() {
  const link = state.link;
  let conn = 'Connecting.';
  let cls = 'warn';
  if (link) {
    if (link.replaced) { conn = 'Another camera phone took over. Tap here to take it back.'; cls = 'bad'; }
    else if (link.connected && link.watching) { conn = `Connected to game ${link.code}.`; cls = 'ok'; }
    else if (link.connected) { conn = `Game ${link.code}. Waiting for the laptop.`; }
    else if (state.linkError === 'no_session') { conn = `No game with code ${link.code}. Reload and type the new code.`; cls = 'bad'; }
    else { conn = 'Reconnecting.'; }
  }
  el.conn.textContent = conn;
  el.conn.className = cls;

  const s = state.settings;
  const set = Number.isFinite(s.frameRate) ? `, set to ${Math.round(s.frameRate)}` : '';
  const size = el.video.videoWidth ? ` ${el.video.videoWidth} x ${el.video.videoHeight}.` : '';
  el.rates.textContent = `Camera ${camMeter.fps.toFixed(0)} frames a second${set}. Tracking ${trackMeter.fps.toFixed(0)}.${size}`;

  if (state.error) { el.tracker.textContent = state.error; el.tracker.className = 'bad'; }
  else if (!state.landmarker) { el.tracker.textContent = 'Loading the pose tracker.'; el.tracker.className = 'dim'; }
  else {
    const paused = state.active && state.watching ? '' : ' Slow tracking until the game records a swing.';
    el.tracker.textContent = `Tracker on ${state.delegate === 'GPU' ? 'the graphics chip' : 'the processor'}, ${state.model} model, ${state.inferMs.toFixed(0)} ms a frame.${paused}`;
    el.tracker.className = 'dim';
  }

  if (link && link.clock.synced) {
    const age = state.frameAgeMs === null ? 'Frame time taken at arrival.' : `Frame age ${state.frameAgeMs.toFixed(0)} ms.`;
    el.clock.textContent = `Clock matched to the laptop. Round trip ${link.clock.rttMs.toFixed(0)} ms. ${age}`;
  } else {
    el.clock.textContent = 'Matching the clock to the laptop.';
  }
  el.lock.textContent = state.wakeOk ? 'The screen stays on.' : 'The screen may turn off. Set the screen timeout to 30 minutes.';
  el.lock.className = state.wakeOk ? 'dim' : 'warn';

  el.framing.textContent = state.framing.message;
  el.framing.className = state.framing.state === 'ok' ? 'ok' : state.framing.state === 'partial' ? 'warn' : 'dim';
}

function renderViewBtn() {
  el.viewBtn.textContent = state.view === VIEW.DOWN_THE_LINE ? 'View: down the line' : 'View: face on';
}
el.viewBtn.addEventListener('click', () => {
  state.view = state.view === VIEW.DOWN_THE_LINE ? VIEW.FACE_ON : VIEW.DOWN_THE_LINE;
  store.set(CAM_STORAGE.VIEW, state.view);
  renderViewBtn();
});

// ---------- wake lock and page life ----------

async function requestWakeLock() {
  if (!('wakeLock' in navigator)) { state.wakeOk = false; return; }
  try {
    state.wakeLock = await navigator.wakeLock.request('screen');
    state.wakeOk = true;
    state.wakeLock.addEventListener('release', () => { state.wakeOk = false; });
  } catch {
    state.wakeOk = false;
  }
}

function onReturn() {
  if (el.setup.hidden === false) return;
  if (document.visibilityState === 'visible') {
    requestWakeLock();
    if (state.link) state.link.kick();
    el.video.play().catch(() => {});
  }
}
document.addEventListener('visibilitychange', onReturn);
window.addEventListener('pageshow', onReturn);
window.addEventListener('online', () => { if (state.link) state.link.kick(); });

function round1(x) { return Math.round(x * 10) / 10; }
