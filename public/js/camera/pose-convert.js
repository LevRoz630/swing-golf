// Pose helpers for the camera phone. Owner: camera-phone. Pure (Node and browser).
// Output frames follow PoseFrame in SPEC.md section 9:
//   { t, lm: [[x, y, z, v] x 33], img: [[x, y] x 33] | null }
// Figure space: +Y up, +X = camera's right, +Z = toward the camera, metres.

import { VIEW } from './cam-protocol.js';

export const LM = Object.freeze({
  NOSE: 0, L_SHOULDER: 11, R_SHOULDER: 12, L_ELBOW: 13, R_ELBOW: 14, L_WRIST: 15, R_WRIST: 16,
  L_HIP: 23, R_HIP: 24, L_KNEE: 25, R_KNEE: 26, L_ANKLE: 27, R_ANKLE: 28,
  L_HEEL: 29, R_HEEL: 30, L_FOOT: 31, R_FOOT: 32,
});

// Pairs of landmark indices to draw as lines.
export const SKELETON = Object.freeze([
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [24, 26], [26, 28], [27, 29], [28, 30], [29, 31], [30, 32], [27, 31], [28, 32],
]);

// MediaPipe worldLandmarks -> figure space, exactly as SPEC.md section 9: [x, -y, -z], v = visibility.
export function toFigureLandmarks(world) {
  return world.map((p) => [p.x, -p.y, -p.z, p.visibility ?? 0]);
}
export function toImagePoints(landmarks) {
  return landmarks.map((p) => [p.x, p.y]);
}

// One-euro filter on every coordinate. Light: at rest the time constant is about 45 ms,
// and it drops under 10 ms when a landmark moves at swing speed.
export function createPoseSmoother({ minCutoff = 3.5, beta = 3, dCutoff = 1 } = {}) {
  let prev = null;
  let dprev = null;
  let tPrev = 0;
  const alpha = (cutoff, dt) => { const r = 2 * Math.PI * cutoff * dt; return r / (r + 1); };
  return {
    reset() { prev = null; },
    apply(lm, tMs) {
      if (!prev || tMs <= tPrev || tMs - tPrev > 250) {
        prev = lm.map((p) => [p[0], p[1], p[2]]);
        dprev = lm.map(() => [0, 0, 0]);
        tPrev = tMs;
        return lm;
      }
      const dt = (tMs - tPrev) / 1000;
      tPrev = tMs;
      const ad = alpha(dCutoff, dt);
      return lm.map((p, i) => {
        const q = [0, 0, 0, p[3]];
        for (let k = 0; k < 3; k++) {
          const dx = (p[k] - prev[i][k]) / dt;
          const dhat = dprev[i][k] + ad * (dx - dprev[i][k]);
          dprev[i][k] = dhat;
          const a = alpha(minCutoff + beta * Math.abs(dhat), dt);
          q[k] = prev[i][k] + a * (p[k] - prev[i][k]);
          prev[i][k] = q[k];
        }
        return q;
      });
    },
  };
}

// Down the line view: which way the player faces, seen by the camera. +1 = camera's right, -1 = left.
// Uses the hip line and a slow average so the turn of the hips in a swing does not flip it.
export function createFacingLock({ tauMs = 1000, threshold = 0.35 } = {}) {
  let ema = 0;
  let side = 1;
  let tPrev = null;
  return {
    get side() { return side; },
    update(lm, tMs) {
      const l = lm[LM.L_HIP];
      const r = lm[LM.R_HIP];
      if (!l || !r || l[3] < 0.5 || r[3] < 0.5) return side;
      const ax = l[0] - r[0];
      const az = l[2] - r[2];
      const len = Math.hypot(ax, az);
      if (len < 1e-4) return side;
      const fx = -az / len;   // x part of the facing direction: across rotated a quarter turn about +Y
      const dt = tPrev === null ? tauMs : Math.max(0, Math.min(500, tMs - tPrev));
      tPrev = tMs;
      const a = 1 - Math.exp(-dt / tauMs);
      ema += a * (fx - ema);
      if (ema > threshold) side = 1;
      else if (ema < -threshold) side = -1;
      return side;
    },
  };
}

// Turn the landmarks about the vertical so a down the line camera gives the same figure space
// as a face on camera: the player faces +Z and a right hander's target is +X.
export function rotateForView(lm, view, side = 1) {
  if (view !== VIEW.DOWN_THE_LINE) return lm;
  return side >= 0
    ? lm.map((p) => [-p[2], p[1], p[0], p[3]])
    : lm.map((p) => [p[2], p[1], -p[0], p[3]]);
}

// Framing check from normalised image points. state: 'ok' | 'partial' | 'none'.
export function checkFraming(img, lm, { margin = 0.03 } = {}) {
  if (!img || !lm) return { state: 'none', message: 'No person found.' };
  const vis = (i) => lm[i][3] >= 0.5;
  const feet = [LM.L_ANKLE, LM.R_ANKLE, LM.L_FOOT, LM.R_FOOT];
  const core = [LM.L_SHOULDER, LM.R_SHOULDER, LM.L_HIP, LM.R_HIP];
  if (!core.some(vis)) return { state: 'none', message: 'No person found.' };
  if (!feet.some(vis) || feet.some((i) => img[i][1] >= 1 - margin)) {
    return { state: 'partial', message: 'Feet are cut off. Move the phone back or tilt it down.' };
  }
  if (img[LM.NOSE][1] <= margin) {
    return { state: 'partial', message: 'Head is cut off. Move the phone back or tilt it up.' };
  }
  const xs = [...core, LM.L_WRIST, LM.R_WRIST, ...feet].map((i) => img[i][0]);
  if (Math.min(...xs) <= margin || Math.max(...xs) >= 1 - margin) {
    return { state: 'partial', message: 'Too close to the side. Stand in the middle of the picture.' };
  }
  const top = img[LM.NOSE][1];
  const bottom = Math.max(...feet.map((i) => img[i][1]));
  if (bottom - top < 0.35) {
    return { state: 'partial', message: 'The player is small in the picture. Move the phone closer.' };
  }
  if (top < 0.18) {
    return { state: 'partial', message: 'Leave more space above the head for the hands at the top of the swing.' };
  }
  if (!core.every(vis)) {
    return { state: 'partial', message: 'Part of the body is hidden.' };
  }
  return { state: 'ok', message: 'Whole body in view.' };
}

// Frames per second from time stamps. tick(t, n) with n = frames since the last tick.
export function createRateMeter(windowMs = 2000) {
  const pts = [];
  let total = 0;
  return {
    tick(tMs, n = 1) {
      total += n;
      pts.push([tMs, total]);
      while (pts.length > 2 && tMs - pts[0][0] > windowMs) pts.shift();
    },
    get fps() {
      if (pts.length < 2) return 0;
      const dt = pts[pts.length - 1][0] - pts[0][0];
      return dt > 0 ? ((pts[pts.length - 1][1] - pts[0][1]) * 1000) / dt : 0;
    },
    reset() { pts.length = 0; },
  };
}

// Round for the wire: 0.1 mm in space, 2 decimals for visibility, 4 for image points.
export function roundFrame(frame) {
  const r4 = (x) => Math.round(x * 1e4) / 1e4;
  return {
    t: frame.t,
    lm: frame.lm.map((p) => [r4(p[0]), r4(p[1]), r4(p[2]), Math.round(p[3] * 100) / 100]),
    img: frame.img ? frame.img.map((p) => [r4(p[0]), r4(p[1])]) : null,
  };
}
