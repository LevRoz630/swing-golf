// Owner: body-capture. Private helper. Pure.
// MediaPipe pose landmark indices and small vector helpers shared by the body modules.

export const LM_COUNT = 33;

export const LM = Object.freeze({
  NOSE: 0,
  L_EYE_INNER: 1, L_EYE: 2, L_EYE_OUTER: 3,
  R_EYE_INNER: 4, R_EYE: 5, R_EYE_OUTER: 6,
  L_EAR: 7, R_EAR: 8,
  MOUTH_L: 9, MOUTH_R: 10,
  L_SHOULDER: 11, R_SHOULDER: 12,
  L_ELBOW: 13, R_ELBOW: 14,
  L_WRIST: 15, R_WRIST: 16,
  L_PINKY: 17, R_PINKY: 18,
  L_INDEX: 19, R_INDEX: 20,
  L_THUMB: 21, R_THUMB: 22,
  L_HIP: 23, R_HIP: 24,
  L_KNEE: 25, R_KNEE: 26,
  L_ANKLE: 27, R_ANKLE: 28,
  L_HEEL: 29, R_HEEL: 30,
  L_TOE: 31, R_TOE: 32,
});

// Landmarks that move fast in a swing and blur around impact.
export const ARM_LANDMARKS = Object.freeze([13, 14, 15, 16, 17, 18, 19, 20, 21, 22]);

export const RAD = 180 / Math.PI;
export const DEG = Math.PI / 180;

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const lerp = (a, b, k) => a + (b - a) * k;
export function smoothstep(e0, e1, x) {
  const k = clamp((x - e0) / (e1 - e0), 0, 1);
  return k * k * (3 - 2 * k);
}

export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a) => Math.hypot(a[0], a[1], a[2]);
export const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
export function norm(a, fallback = [0, 1, 0]) {
  const l = len(a);
  return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : fallback.slice();
}

export function median(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return NaN;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

// Running median over a window of `size` samples (odd). Ends use the samples that exist.
export function medianFilter(values, size = 5) {
  const h = size >> 1;
  return values.map((_, i) => median(values.slice(Math.max(0, i - h), i + h + 1)));
}

// Linear interpolation of a series at time t. Holds the end values outside the range.
export function interpAt(ts, vs, t) {
  const n = ts.length;
  if (!n) return NaN;
  if (t <= ts[0]) return vs[0];
  if (t >= ts[n - 1]) return vs[n - 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (ts[m] <= t) lo = m; else hi = m;
  }
  const span = ts[hi] - ts[lo];
  return span > 0 ? lerp(vs[lo], vs[hi], (t - ts[lo]) / span) : vs[lo];
}

// Two bone inverse kinematics. Returns the middle joint between a and c.
// l1 = length from a, l2 = length to c. pole = the side the joint bends toward.
export function twoBone(a, c, l1, l2, pole) {
  const ac = sub(c, a);
  const d = clamp(len(ac), Math.abs(l1 - l2) + 1e-4, l1 + l2 - 1e-4);
  const dir = norm(ac);
  const x = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
  const perp = norm(sub(pole, mul(dir, dot(pole, dir))), [0, 0, 1]);
  return add(add(a, mul(dir, x)), mul(perp, h));
}
