// Owner: server-phone. devicemotion capture and normalising. See SPEC.md section 5.1.
// No DOM access at import time, so the normaliser can be tested in Node.

import { TIMING } from '../shared/protocol.js';

const DEG = Math.PI / 180;
const r4 = (v) => Math.round(v * 1e4) / 1e4;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export function isIOS(nav = globalThis.navigator) {
  if (!nav) return false;
  const ua = nav.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && (nav.maxTouchPoints || 0) > 1);
}

// Turns DeviceMotionEvents into samples [t, ax, ay, az, wx, wy, wz].
//   accel: accelerationIncludingGravity in m/s^2, a phone flat with the screen up reads az = +9.81.
//          Android reports that already. iOS reports the opposite sign, so all three are negated.
//   rates: rad/s about device x, y, z. Browsers put the x rate in rotationRate.alpha, y in beta and z in gamma
//          (deg/s). The DeviceMotion text says alpha is about z, but Chromium and WebKit both pass the gyro's
//          x, y, z straight into (alpha, beta, gamma). See SPEC-NOTES, fixer note on SPEC 5.1.
//   t:     event.timeStamp when it is on the performance.now() timeline, else now(). Never decreasing.
export function createNormaliser({ ios = false, now = () => performance.now() } = {}) {
  let lastT = -Infinity;
  let useStamp = null;
  const sign = ios ? -1 : 1;
  return function normalise(ev) {
    const g = ev.accelerationIncludingGravity;
    const r = ev.rotationRate;
    const hasAccel = !!g && (g.x != null || g.y != null || g.z != null);
    const hasGyro = !!r && (r.alpha != null || r.beta != null || r.gamma != null);
    const tNow = now();
    const ts = ev.timeStamp;
    const stampOk = typeof ts === 'number' && ts > 0 && Math.abs(ts - tNow) < 2000;
    if (useStamp === null) useStamp = stampOk;
    else if (useStamp && !stampOk) useStamp = false;     // never mix two clocks again
    let t = useStamp ? ts : tNow;
    if (t < lastT) t = lastT;
    lastT = t;
    const sample = [
      r4(t),
      hasAccel ? r4(sign * num(g.x)) : 0, hasAccel ? r4(sign * num(g.y)) : 0, hasAccel ? r4(sign * num(g.z)) : 0,
      hasGyro ? r4(num(r.alpha) * DEG) : 0, hasGyro ? r4(num(r.beta) * DEG) : 0, hasGyro ? r4(num(r.gamma) * DEG) : 0,
    ];
    return { sample, hasAccel, hasGyro };
  };
}

// createSensors({ onBatch, onStatus }) -> sensors
//   sensors.status            { motion: 'granted'|'denied'|'unsupported'|'pending', hasGyro, rateHz }
//   sensors.needsTap          true when the browser wants a tap before it gives motion data (iOS)
//   sensors.start()           attach the listener without asking. Enough on Android, and on iOS when already allowed
//   await sensors.enable()    call inside a tap handler. Asks for permission where needed, then attaches
//   sensors.setArmed(on)      while on, samples are collected and onBatch(samples, rateHz) runs every SAMPLE_BATCH_MS
export function createSensors({ onBatch = () => {}, onStatus = () => {}, batchMs = TIMING.SAMPLE_BATCH_MS, win = globalThis } = {}) {
  const DME = win.DeviceMotionEvent;
  const status = { motion: DME ? 'pending' : 'unsupported', hasGyro: false, rateHz: 0 };
  const needsTap = !!DME && typeof DME.requestPermission === 'function';
  const normalise = createNormaliser({ ios: isIOS(win.navigator) || needsTap });
  let attached = false;
  let armed = false;
  let buffer = [];
  let flushTimer = null;
  let events = 0;
  let prevT = 0;
  let dtAvg = 0;
  let reportedRate = 0;
  let giveUpTimer = null;

  function report() { onStatus({ ...status }); }

  function set(patch) {
    let diff = false;
    for (const k of Object.keys(patch)) if (status[k] !== patch[k]) { status[k] = patch[k]; diff = true; }
    if (diff) report();
  }

  function onMotion(ev) {
    const { sample, hasAccel, hasGyro } = normalise(ev);
    if (!hasAccel && !hasGyro) return;       // desktop browsers send empty events
    events++;
    const t = sample[0];
    if (prevT) {
      const dt = t - prevT;
      if (dt > 0 && dt < 250) dtAvg = dtAvg ? dtAvg * 0.95 + dt * 0.05 : dt;
    }
    prevT = t;
    if (events === 1 || status.motion !== 'granted' || status.hasGyro !== hasGyro) set({ motion: 'granted', hasGyro: status.hasGyro || hasGyro });
    if (dtAvg && events % 30 === 0) {
      const rate = Math.round(1000 / dtAvg);
      if (Math.abs(rate - reportedRate) >= 3) { reportedRate = rate; set({ rateHz: rate }); }
    }
    if (armed) buffer.push(sample);
  }

  function attach() {
    if (attached || !DME) return;
    attached = true;
    win.addEventListener('devicemotion', onMotion);
    // No data after a while: on iOS it waits for the tap, elsewhere there is no sensor.
    clearTimeout(giveUpTimer);
    giveUpTimer = setTimeout(() => {
      if (events === 0 && status.motion === 'pending' && !needsTap) set({ motion: 'unsupported' });
    }, 2500);
  }

  function start() { attach(); }

  async function enable() {
    if (!DME) return status.motion;
    if (needsTap) {
      try {
        const res = await DME.requestPermission();
        if (res !== 'granted') { set({ motion: 'denied' }); return status.motion; }
        set({ motion: 'granted' });
      } catch {
        // Not called from a tap, or the browser refused. Stay pending so the button shows again.
        return status.motion;
      }
    }
    attach();
    return status.motion;
  }

  function flush() {
    if (!buffer.length) return;
    const out = buffer;
    buffer = [];
    onBatch(out, status.rateHz || (dtAvg ? Math.round(1000 / dtAvg) : 0));
  }

  function setArmed(on) {
    on = !!on;
    if (on === armed) return;
    armed = on;
    buffer = [];
    clearInterval(flushTimer);
    flushTimer = on ? setInterval(flush, batchMs) : null;
  }

  return { status, needsTap, start, enable, setArmed, get armed() { return armed; }, get events() { return events; } };
}
