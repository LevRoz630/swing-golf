// Owner: body-capture.
// Webcam capture with the vendored MediaPipe pose landmarker, a ring buffer of pose frames in
// host time, and a synthetic source that feeds a canned swing through the same buffer.
// The synthetic source needs no DOM, so it also runs in Node tests. MediaPipe is only loaded
// when the camera source starts.

import { createPoseSmoother } from './filters.js';
import { syntheticSwingFrames, syntheticAddressFrame } from './synthetic.js';
import { checkFraming, SETUP_TEXT, SETUP_TIPS } from './framing.js';

export { checkFraming, SETUP_TEXT, SETUP_TIPS };

const MEDIAPIPE_BUNDLE = '/vendor/mediapipe/vision_bundle.mjs';
// Used when the browser does not report when a video frame was captured: a typical delay
// between the shutter and the frame reaching the page.
const CAMERA_LATENCY_MS = 45;
const FINISH_HOLD_MS = 1500;     // synthetic source: hold the finish pose this long after a swing
const PROBE_INTERVAL_MS = 200;   // framing check while paused: 5 looks a second
const PROBE_KEEP_MS = 1500;      // and only for this long after the last framing() call

const now = () => performance.now();

export function createBodyCapture({ modelPath = '/vendor/models/pose_landmarker_lite.task', wasmPath = '/vendor/mediapipe/wasm', maxFps = 30, bufferMs = 12000 } = {}) {
  let status = 'off';
  let source = null;
  let active = true;
  let videoEl = null;
  let stream = null;
  let landmarker = null;
  let vision = null;               // { fileset, PoseLandmarker }
  let delegate = null;
  let lastError = null;
  let run = 0;                     // increases on every start and stop, so old loops and awaits give up

  const buffer = [];               // PoseFrame[], oldest first
  const listeners = new Set();
  const worldSmoother = createPoseSmoother({ dims: 3, minCutoff: 3, beta: 1.5 });
  const imageSmoother = createPoseSmoother({ dims: 2, minCutoff: 3, beta: 4 });

  let lastDetectT = -Infinity, lastVideoTime = -1, lastStampT = -Infinity, detectErrors = 0;
  let probeUntil = -Infinity, probeFrame = null, lastCallbackT = -Infinity;
  const stats = { frames: 0, noPose: 0, fps: 0, detectMs: 0, width: 0, height: 0, captureClock: 'estimate' };

  // Synthetic source state.
  let synthTimer = null, synthPending = [], synthHanded = 'R', synthHold = null;

  function push(frame) {
    buffer.push(frame);
    const cut = frame.t - bufferMs;
    let drop = 0;
    while (drop < buffer.length && buffer[drop].t < cut) drop++;
    if (drop) buffer.splice(0, drop);
    for (const cb of listeners) {
      try { cb(frame); } catch (err) { console.error('body capture listener failed', err); }
    }
  }

  // ---- camera ----

  async function makeLandmarker(useDelegate) {
    return vision.PoseLandmarker.createFromOptions(vision.fileset, {
      baseOptions: { modelAssetPath: modelPath, delegate: useDelegate },
      runningMode: 'VIDEO', numPoses: 1,
      minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
    });
  }

  async function loadModel() {
    const mp = await import(MEDIAPIPE_BUNDLE);
    vision = { fileset: await mp.FilesetResolver.forVisionTasks(wasmPath), PoseLandmarker: mp.PoseLandmarker };
    try {
      landmarker = await makeLandmarker('GPU'); delegate = 'GPU';
    } catch (gpuErr) {
      console.warn('Pose tracking on the GPU failed. Using the CPU.', gpuErr);
      landmarker = await makeLandmarker('CPU'); delegate = 'CPU';
    }
  }

  function stopCamera() {
    if (stream) for (const track of stream.getTracks()) track.stop();
    stream = null;
    if (videoEl) { try { videoEl.pause(); } catch { /* not playing */ } videoEl.srcObject = null; }
    videoEl = null;
    if (landmarker) { try { landmarker.close(); } catch { /* already closed */ } }
    landmarker = null; vision = null; delegate = null;
  }

  function onVideoFrame(myRun, metadata) {
    if (myRun !== run || status !== 'running' || !videoEl) return;
    if (!landmarker || videoEl.readyState < 2) return;
    const tNow = now();
    // Paused between swings. Only a framing check that was asked for keeps a slow look going.
    const probing = !active && tNow < probeUntil;
    if (!active && !probing) return;
    if (tNow - lastDetectT < (probing ? PROBE_INTERVAL_MS : (1000 / maxFps) * 0.6)) return;
    if (!metadata && videoEl.currentTime === lastVideoTime) return;     // no new picture yet
    lastVideoTime = videoEl.currentTime;
    lastDetectT = tNow;

    let result;
    try {
      result = landmarker.detectForVideo(videoEl, tNow);
      detectErrors = 0;
    } catch (err) {
      lastError = err;
      if (++detectErrors >= 3) recoverFromDetectFailure(myRun);
      return;
    }
    stats.detectMs += (now() - tNow - stats.detectMs) * 0.1;
    const world = result && result.worldLandmarks && result.worldLandmarks[0];
    const image = result && result.landmarks && result.landmarks[0];
    if (!world || world.length < 33) { stats.noPose++; return; }
    if (probing) {
      // Not part of a swing: kept out of the buffer and away from the listeners.
      probeFrame = { t: tNow, lm: world.map((p) => [p.x, -p.y, -p.z, p.visibility ?? 0]), img: image && image.length >= 33 ? image.map((p) => [p.x, p.y]) : null };
      return;
    }

    // When the picture was taken, on the host clock. The swing timeline from the phone is lined
    // up against this, so use the camera's own capture time when the browser gives it.
    let t = tNow - CAMERA_LATENCY_MS;
    stats.captureClock = 'estimate';
    if (metadata && Number.isFinite(metadata.captureTime) && tNow - metadata.captureTime >= 0 && tNow - metadata.captureTime < 400) {
      t = metadata.captureTime; stats.captureClock = 'camera';
    }
    if (t <= lastStampT) t = lastStampT + 0.01;
    if (lastStampT > 0) stats.fps += (1000 / Math.max(1, t - lastStampT) - stats.fps) * 0.1;
    lastStampT = t;

    // Figure space: +Y up, +X camera's right, +Z toward the camera.
    const lm = worldSmoother.apply(world.map((p) => [p.x, -p.y, -p.z, p.visibility ?? 0]), t);
    const img = image && image.length >= 33 ? imageSmoother.apply(image.map((p) => [p.x, p.y]), t) : null;
    stats.frames++;
    push({ t, lm, img });
  }

  // Two drivers. The video frame callback gives the camera's capture time. Some browsers do not
  // fire it for a video element that is not on the page, so an animation frame loop takes over
  // whenever the callback has been silent for a quarter second.
  function scheduleVideo(myRun) {
    if (myRun !== run || !videoEl || typeof videoEl.requestVideoFrameCallback !== 'function') return;
    videoEl.requestVideoFrameCallback((_, metadata) => {
      if (myRun !== run || status !== 'running') return;
      lastCallbackT = now();
      scheduleVideo(myRun);
      onVideoFrame(myRun, metadata || {});
    });
  }
  function scheduleFallback(myRun) {
    if (myRun !== run || status !== 'running' || typeof requestAnimationFrame !== 'function') return;
    requestAnimationFrame(() => {
      scheduleFallback(myRun);
      if (now() - lastCallbackT > 250) onVideoFrame(myRun, null);
    });
  }
  function schedule(myRun) {
    lastCallbackT = -Infinity;
    scheduleVideo(myRun);
    scheduleFallback(myRun);
  }

  async function recoverFromDetectFailure(myRun) {
    detectErrors = 0;
    if (delegate !== 'GPU' || !vision) { status = 'error'; return; }
    // The GPU path can load and then fail on the first frames. Try once more on the CPU.
    const old = landmarker; landmarker = null;
    try { old.close(); } catch { /* already closed */ }
    try {
      const next = await makeLandmarker('CPU');
      if (myRun !== run) { next.close(); return; }
      landmarker = next; delegate = 'CPU';
    } catch (err) { lastError = err; if (myRun === run) status = 'error'; }
  }

  async function startCamera(myRun) {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof document === 'undefined') {
      return 'no_camera';
    }
    let s;
    try {
      s = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30, max: 30 }, facingMode: 'user' },
      });
    } catch (err) {
      lastError = err;
      return err && (err.name === 'NotAllowedError' || err.name === 'SecurityError') ? 'denied' : 'no_camera';
    }
    if (myRun !== run) { for (const track of s.getTracks()) track.stop(); return 'no_camera'; }
    stream = s;
    const video = document.createElement('video');
    video.muted = true; video.playsInline = true; video.autoplay = true;
    video.srcObject = s;
    videoEl = video;
    try { await video.play(); } catch (err) { lastError = err; }   // autoplay can be refused; the HUD element still shows the stream once placed
    const settings = s.getVideoTracks()[0] ? s.getVideoTracks()[0].getSettings() : {};
    stats.width = settings.width || 0; stats.height = settings.height || 0;
    try {
      await loadModel();
    } catch (err) {
      lastError = err;
      console.warn('Pose model failed to load.', err);
      return 'model_failed';
    }
    return myRun === run ? null : 'no_camera';
  }

  // ---- synthetic ----

  function insertSorted(frames) {
    if (!frames.length) return;
    // Idle frames already written at or after the first new frame would break the order.
    while (buffer.length && buffer[buffer.length - 1].t >= frames[0].t) buffer.pop();
    for (const f of frames) push(f);
  }

  function flushSynthetic(upTo) {
    let n = 0;
    while (n < synthPending.length && synthPending[n].t <= upTo) n++;
    if (n) insertSorted(synthPending.splice(0, n));
  }

  function synthTick() {
    const t = now();
    flushSynthetic(t);
    if (synthPending.length || !active) return;
    if (buffer.length && buffer[buffer.length - 1].t >= t) return;
    if (synthHold && t < synthHold.until) push({ ...synthHold.frame, t });
    else { synthHold = null; push(syntheticAddressFrame({ handed: synthHanded, t })); }
  }

  // ---- public ----

  const capture = {
    get status() { return status; },
    get source() { return source; },
    get videoEl() { return videoEl; },
    get active() { return active; },
    // Extras to the spec:
    get lastError() { return lastError; },
    get info() { return { ...stats, fps: Math.round(stats.fps * 10) / 10, detectMs: Math.round(stats.detectMs * 10) / 10, delegate, buffered: buffer.length }; },
    setupText: SETUP_TEXT,
    setupTips: SETUP_TIPS,
    // Live check that the player is framed well. → { ok, code, message }. Works while tracking is paused.
    framing() {
      if (status !== 'running') return { ok: false, code: 'off', message: status === 'starting' ? 'Camera is starting.' : 'Camera is off.' };
      if (source === 'synthetic') return { ok: true, code: 'ok', message: 'Test body. No camera in use.' };
      if (active) return checkFraming(capture.latest(), { nowMs: now() });
      // Tracking is paused. Asking keeps a slow check running, so call this on every lobby draw.
      probeUntil = now() + PROBE_KEEP_MS;
      // The camera runs and has looked at pictures, but never found a body: nobody is in view.
      // Without this the lobby said "Camera is starting." until someone stepped in.
      if (!probeFrame && status === 'running' && stats.noPose > 0) return checkFraming({ t: -Infinity, lm: [], img: null }, { nowMs: now(), staleMs: 1000 });
      return checkFraming(probeFrame, { nowMs: now(), staleMs: 1000 });
    },

    async start({ source: want = 'camera' } = {}) {
      capture.stop();
      const myRun = ++run;
      status = 'starting'; lastError = null;
      if (want === 'synthetic') {
        source = 'synthetic'; status = 'running'; active = true;
        synthTimer = setInterval(synthTick, 1000 / maxFps);
        if (synthTimer && typeof synthTimer.unref === 'function') synthTimer.unref();
        synthTick();
        return { ok: true, reason: null };
      }
      source = 'camera';
      const reason = await startCamera(myRun);
      if (myRun !== run) return { ok: false, reason: reason || 'no_camera' };   // stopped or restarted meanwhile
      if (reason) {
        stopCamera();
        source = null;
        status = reason === 'model_failed' ? 'error' : 'off';
        return { ok: false, reason };
      }
      status = 'running'; active = true;
      worldSmoother.reset(); imageSmoother.reset();
      lastDetectT = -Infinity; lastVideoTime = -1; lastStampT = -Infinity; detectErrors = 0;
      schedule(myRun);
      return { ok: true, reason: null };
    },

    stop() {
      run++;
      if (synthTimer) clearInterval(synthTimer);
      synthTimer = null; synthPending = []; synthHold = null;
      probeUntil = -Infinity; probeFrame = null;
      stopCamera();
      buffer.length = 0;
      status = 'off'; source = null;
    },

    setActive(on) {
      active = !!on;
      if (active && source === 'camera') { worldSmoother.reset(); imageSmoother.reset(); }
    },

    onFrame(cb) { listeners.add(cb); return () => listeners.delete(cb); },

    latest() { return buffer.length ? buffer[buffer.length - 1] : null; },

    clip(t0, t1) {
      if (source === 'synthetic') flushSynthetic(t1);
      const frames = buffer.filter((f) => f.t >= t0 && f.t <= t1);
      const span = frames.length > 1 ? frames[frames.length - 1].t - frames[0].t : 0;
      const fps = span > 0 ? Math.round(((frames.length - 1) / span) * 10000) / 10 : maxFps;
      return { frames, t0, t1, fps, source: source === 'synthetic' ? 'synthetic' : 'camera' };
    },

    // Synthetic source only. startT = host time when the backswing starts (after the still address).
    // → { startT, topT, impactT, endT } in host ms, or null when the source is not synthetic.
    playSynthetic({ handed = 'R', startT = now(), backswingMs = 750, downswingMs = 250, followMs = 500 } = {}) {
      if (source !== 'synthetic' || status !== 'running') return null;
      synthHanded = handed === 'L' ? 'L' : 'R';
      const frames = syntheticSwingFrames({ handed: synthHanded, startT, backswingMs, downswingMs, followMs, fps: maxFps });
      // Address frames from now until the swing starts, in the right handedness.
      const lead = [];
      const step = 1000 / maxFps;
      // They carry on from the last idle frame so the buffer has no hole before the swing.
      const from = buffer.length ? Math.max(buffer[buffer.length - 1].t + step, startT - 5000) : startT - 600;
      for (let t = from; t < startT - 1; t += step) lead.push(syntheticAddressFrame({ handed: synthHanded, t }));
      synthPending = lead.concat(frames);
      const last = frames[frames.length - 1];
      synthHold = { frame: last, until: last.t + FINISH_HOLD_MS };
      flushSynthetic(now());
      return { startT, topT: startT + backswingMs, impactT: startT + backswingMs + downswingMs, endT: startT + backswingMs + downswingMs + followMs };
    },
  };
  return capture;
}
