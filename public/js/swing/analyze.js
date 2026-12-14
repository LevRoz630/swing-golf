// Owner: swing-analysis. Pure.
// Turns raw phone samples (address through follow-through) into a SwingResult (SPEC 5.3).
//
// Sensor conventions assumed (SPEC 5.1, normalised on the phone by sensors.js):
// - Sample = [t ms, ax, ay, az, wx, wy, wz]. Device axes: x right of the screen, y to the
//   top edge, z out of the screen.
// - Acceleration includes gravity, m/s^2, Android sign: a phone at rest reads +9.81 on the
//   axis that points up. iOS Safari reports the opposite sign and is negated on the phone.
//   If that was skipped the address test fails (the top edge seems to point up) and the
//   result is 'no_address'.
// - Rotation rate in rad/s about x, y, z (rotationRate alpha, beta, gamma as browsers really
//   send them, converted from degrees per second). Same sign on iOS and Android.
// - Time stamps may be uneven and samples may be missing. Rates between samples come from a
//   cubic through the neighbours, so nothing here assumes a fixed 60 Hz.
//
// Method
// 1. Repair clipped gyro axes (a flat run at the sensor limit) with a parabola through the
//    samples on both sides. Flag it.
// 2. Find the peak rate about the axes at right angles to the shaft (device y).
// 3. Integrate the gyro to get orientation at 1 ms steps. The signed turn rate about the
//    swing axis separates backswing (negative) from downswing (positive). Top = the last
//    sign change before the peak. Start = where the rate leaves the still band, moved back
//    to where a smooth start would have begun.
// 4. Address = the still stretch before the start. Mean acceleration there gives "up",
//    mean rotation rate there gives the gyro bias. The target line is the horizontal
//    direction of the face normal (device +z or -z).
// 5. Impact = the moment in the downswing when the shaft passes closest to its address
//    direction, to a fraction of a millisecond. If there is no pass within 35 degrees the
//    peak rate is used and off_plane is set.
// 6. At impact: speed from the rate at right angles to the shaft, head travel = rate x shaft,
//    face from the turned face normal, all measured against the address target line.
//
// What the phone cannot see
// - Hand speed. It is folded into REF_RADIUS_M (longer than any club) and into the
//   player's calibration. Integrating a clipped 60 Hz accelerometer through a swing is not
//   reliable enough to add it honestly.
// - Attack angle on its own. With rotation only, head travel is at right angles to the
//   shaft, so at the pass through the address direction the vertical part of the travel is
//   fixed by the path and the shaft tilt. attackDeg is that geometric value.
// - Shaft lean at impact. It is zero by the definition of impact used here.
//   dynamicLoftDeltaDeg is the change in the upward tilt of the face normal between address
//   and impact, which is the loft an open or closed face adds or removes.

import { G, REF_DRIVER_SPEED } from '../shared/constants.js';
import { getClub } from '../shared/clubs.js';
import { DEFAULT_CALIBRATION, invalidSwingResult } from '../shared/contracts.js';
import { S } from '../shared/protocol.js';
import { dot, cross, unit, norm, sub, scale, qmul, qexp, qrot, clamp, RAD } from './quat.js';
import { regimeFor, PASS_MAX_RAD, OFF_PLANE_MAX_RAD } from './regime.js';

const HOLE_INVALID_MS = 60;      // a hole this long inside the swing makes it invalid
const MAX_SPEED_RATIO = 1.35;    // head speed limit as a multiple of club.refHeadSpeed
const MAX_BIAS = 0.06;           // rad/s. A larger mean rate at address is movement, not bias

// ---------------------------------------------------------------- input

function prepare(samples, addressT) {
  const rows = [];
  let last = -Infinity;
  if (Array.isArray(samples)) {
    for (const s of samples) {
      if (!s || s.length < 7) continue;
      let ok = true;
      for (let j = 0; j < 7; j++) if (!Number.isFinite(s[j])) { ok = false; break; }
      if (!ok) continue;
      if (s[S.T] <= last) continue;                       // repeated or backward time stamp
      if (addressT != null && s[S.T] < addressT - 50) continue;
      last = s[S.T];
      rows.push(s);
    }
  }
  const n = rows.length;
  const t = new Float64Array(n);
  const a = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
  const w = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
  for (let i = 0; i < n; i++) {
    const s = rows[i];
    t[i] = s[S.T];
    a[0][i] = s[S.AX]; a[1][i] = s[S.AY]; a[2][i] = s[S.AZ];
    w[0][i] = s[S.WX]; w[1][i] = s[S.WY]; w[2][i] = s[S.WZ];
  }
  return { n, t, a, w };
}

function median(arr) {
  const v = Array.from(arr).sort((x, y) => x - y);
  if (v.length === 0) return 0;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : 0.5 * (v[m - 1] + v[m]);
}

// ---------------------------------------------------------------- saturation

// Marks samples of one axis that sit on the sensor limit. A clipped sensor repeats its
// largest value: two or more neighbouring samples that are identical, or three or more
// within 0.05 percent. A smooth peak sampled at 60 Hz does not
// do that. The limit itself differs between phones, so it is read from the data.
function findClipped(v, minLevel) {
  const n = v.length;
  const mark = new Uint8Array(n);
  let maxAbs = 0;
  for (let i = 0; i < n; i++) maxAbs = Math.max(maxAbs, Math.abs(v[i]));
  if (maxAbs < minLevel) return { mark, limit: 0, any: false };
  const exact = 1e-6;
  const loose = 5e-4 * maxAbs;
  let any = false;
  let i = 0;
  while (i < n) {
    if (Math.abs(v[i]) < maxAbs - loose) { i++; continue; }
    let j = i;
    while (j + 1 < n && Math.abs(v[j + 1]) >= maxAbs - loose && Math.sign(v[j + 1]) === Math.sign(v[i])) j++;
    const len = j - i + 1;
    let equal = len >= 2;
    for (let k = i; k < j && equal; k++) if (Math.abs(v[k + 1] - v[k]) > exact) equal = false;
    if (len >= 3 || equal) { for (let k = i; k <= j; k++) mark[k] = 1; any = true; }
    i = j + 1;
  }
  return { mark, limit: maxAbs, any };
}

// Replaces clipped runs with a parabola fitted to up to 4 good samples on each side.
// Runs it could not repair (too few good samples beside them) are marked in bad.
function repairAxis(t, v, mark, limit, bad) {
  const n = v.length;
  let i = 0;
  while (i < n) {
    if (!mark[i]) { i++; continue; }
    let j = i;
    while (j + 1 < n && mark[j + 1]) j++;
    const sign = Math.sign(v[i]) || 1;
    const pts = [];
    let left = 0, right = 0;
    for (let k = i - 1; k >= 0 && left < 4 && t[i] - t[k] < 110; k--) { if (!mark[k]) { pts.push(k); left++; } }
    for (let k = j + 1; k < n && right < 4 && t[k] - t[j] < 110; k++) { if (!mark[k]) { pts.push(k); right++; } }
    let fixed = false;
    if (left >= 2 && right >= 2) {
      const tm = 0.5 * (t[i] + t[j]);
      const xs = pts.map((k) => t[k] - tm);
      // A rate peak is bell shaped, so fit the parabola to the logarithm when the
      // neighbours allow it. A plain parabola through the flanks reads a few percent low.
      const useLog = pts.every((k) => sign * v[k] > 0.2 * limit);
      const fit = fitQuadratic(xs, pts.map((k) => (useLog ? Math.log(sign * v[k]) : sign * v[k])));
      if (fit) {
        for (let k = i; k <= j; k++) {
          const x = t[k] - tm;
          const y = fit[0] + fit[1] * x + fit[2] * x * x;
          v[k] = sign * clamp(useLog ? Math.exp(y) : y, limit, 1.6 * limit);
          if (Math.abs(v[k]) > 1.005 * limit) fixed = true;
        }
        // A fit that finds no peak above the limit, on a sensor that sat on it for three or
        // more samples, has not rebuilt anything.
        if (j - i + 1 < 3) fixed = true;
      }
    }
    if (!fixed) for (let k = i; k <= j; k++) bad[k] = 1;
    i = j + 1;
  }
}

// Least squares y = c0 + c1 x + c2 x^2. Returns [c0, c1, c2] or null.
function fitQuadratic(xs, ys) {
  const m = xs.length;
  if (m < 3) return null;
  let s0 = m, s1 = 0, s2 = 0, s3 = 0, s4 = 0, r0 = 0, r1 = 0, r2 = 0;
  for (let i = 0; i < m; i++) {
    const x = xs[i], y = ys[i], x2 = x * x;
    s1 += x; s2 += x2; s3 += x2 * x; s4 += x2 * x2;
    r0 += y; r1 += y * x; r2 += y * x2;
  }
  const det = s0 * (s2 * s4 - s3 * s3) - s1 * (s1 * s4 - s3 * s2) + s2 * (s1 * s3 - s2 * s2);
  if (Math.abs(det) < 1e-12) return null;
  const c0 = (r0 * (s2 * s4 - s3 * s3) - s1 * (r1 * s4 - s3 * r2) + s2 * (r1 * s3 - s2 * r2)) / det;
  const c1 = (s0 * (r1 * s4 - r2 * s3) - r0 * (s1 * s4 - s3 * s2) + s2 * (s1 * r2 - s2 * r1)) / det;
  const c2 = (s0 * (s2 * r2 - s3 * r1) - s1 * (s1 * r2 - s2 * r1) + r0 * (s1 * s3 - s2 * s2)) / det;
  return [c0, c1, c2];
}

// ---------------------------------------------------------------- interpolation

// Cubic Hermite through uneven samples. Returns f(time) -> [wx, wy, wz].
function makeInterp(t, w) {
  const n = t.length;
  const slope = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
  for (let c = 0; c < 3; c++) {
    const v = w[c], m = slope[c];
    for (let i = 0; i < n; i++) {
      if (i === 0) m[i] = (v[1] - v[0]) / (t[1] - t[0]);
      else if (i === n - 1) m[i] = (v[n - 1] - v[n - 2]) / (t[n - 1] - t[n - 2]);
      else {
        const h0 = t[i] - t[i - 1], h1 = t[i + 1] - t[i];
        const d0 = (v[i] - v[i - 1]) / h0, d1 = (v[i + 1] - v[i]) / h1;
        m[i] = (h1 * d0 + h0 * d1) / (h0 + h1);
      }
    }
  }
  let idx = 0;
  return function at(time) {
    if (time <= t[0]) return [w[0][0], w[1][0], w[2][0]];
    if (time >= t[n - 1]) return [w[0][n - 1], w[1][n - 1], w[2][n - 1]];
    while (idx > 0 && t[idx] > time) idx--;
    while (idx < n - 2 && t[idx + 1] <= time) idx++;
    const h = t[idx + 1] - t[idx];
    const u = (time - t[idx]) / h;
    const u2 = u * u, u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u, h01 = -2 * u3 + 3 * u2, h11 = u3 - u2;
    const out = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      out[c] = h00 * w[c][idx] + h10 * h * slope[c][idx] + h01 * w[c][idx + 1] + h11 * h * slope[c][idx + 1];
    }
    return out;
  };
}

// Orientation at 1 ms steps from tStart (identity there) to tEnd.
function integrate(interp, tStart, tEnd, bias) {
  const K = Math.max(1, Math.ceil(tEnd - tStart));
  const h = (tEnd - tStart) / K;
  const Q = new Float64Array(4 * (K + 1));
  let q = [1, 0, 0, 0];
  Q[0] = 1;
  for (let k = 0; k < K; k++) {
    const w = interp(tStart + (k + 0.5) * h);
    q = qmul(q, qexp(w[0] - bias[0], w[1] - bias[1], w[2] - bias[2], h / 1000));
    if ((k & 63) === 63) {
      const m = Math.hypot(q[0], q[1], q[2], q[3]);
      q = [q[0] / m, q[1] / m, q[2] / m, q[3] / m];
    }
    Q[4 * k + 4] = q[0]; Q[4 * k + 5] = q[1]; Q[4 * k + 6] = q[2]; Q[4 * k + 7] = q[3];
  }
  function at(time) {
    const x = clamp((time - tStart) / h, 0, K);
    const k = Math.min(K - 1, Math.floor(x));
    const u = x - k;
    const o = 4 * k;
    const a = [Q[o], Q[o + 1], Q[o + 2], Q[o + 3]];
    const b = [Q[o + 4], Q[o + 5], Q[o + 6], Q[o + 7]];
    const r = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u, a[3] + (b[3] - a[3]) * u];
    const m = Math.hypot(r[0], r[1], r[2], r[3]);
    return [r[0] / m, r[1] / m, r[2] / m, r[3] / m];
  }
  // Cosine of the angle between the shaft (device y) now and at tStart, at grid step k.
  const shaftCos = (k) => 1 - 2 * (Q[4 * k + 1] * Q[4 * k + 1] + Q[4 * k + 3] * Q[4 * k + 3]);
  return { tStart, h, K, at, shaftCos };
}

function smooth(v, half) {
  const n = v.length;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0, c = 0;
    for (let k = Math.max(0, i - half); k <= Math.min(n - 1, i + half); k++) { s += v[k]; c++; }
    out[i] = s / c;
  }
  return out;
}

// ---------------------------------------------------------------- main

export function analyzeSwing(samples, { clubId = 'DR', calibration = DEFAULT_CALIBRATION, addressT = null } = {}) {
  const reg = regimeFor(clubId);
  const club = getClub(clubId);
  const flags = [];
  const flag = (f) => { if (!flags.includes(f)) flags.push(f); };
  let sampleRateHz = 0;
  let saturatedMs = 0;
  const fail = (reason) => {
    const r = invalidSwingResult(reason, clubId);
    r.quality = { score: 0, flags: flags.slice(), sampleRateHz, saturatedMs };
    return r;
  };

  const d = prepare(samples, addressT);
  const { n, t, a, w } = d;
  if (n < 12 || t[n - 1] - t[0] < 250) return fail('too_short');

  const dts = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) dts[i] = t[i + 1] - t[i];
  const medDt = median(dts);
  sampleRateHz = Math.round(10000 / medDt) / 10;
  if (sampleRateHz < 50) flag('low_rate');

  // 1. Saturation.
  const gyroClip = new Uint8Array(n);
  const gyroBad = new Uint8Array(n);
  for (let c = 0; c < 3; c++) {
    const f = findClipped(w[c], 8);
    if (!f.any) continue;
    for (let i = 0; i < n; i++) if (f.mark[i]) gyroClip[i] = 1;
    repairAxis(t, w[c], f.mark, f.limit, gyroBad);
  }
  const accelClip = new Uint8Array(n);
  for (let c = 0; c < 3; c++) {
    const f = findClipped(a[c], 18);
    if (f.any) for (let i = 0; i < n; i++) if (f.mark[i]) accelClip[i] = 1;
  }

  // 2. Peak rate at right angles to the shaft.
  const wp = new Float64Array(n);
  const mag = new Float64Array(n);
  let anyGyro = false;
  for (let i = 0; i < n; i++) {
    wp[i] = Math.hypot(w[0][i], w[2][i]);
    mag[i] = Math.hypot(w[0][i], w[1][i], w[2][i]);
    if (mag[i] !== 0) anyGyro = true;
  }
  if (!anyGyro) return fail('not_a_swing');              // no gyroscope
  const wpS = reg.isPutt ? smooth(wp, 1) : wp;
  let ip = 0;
  for (let i = 1; i < n; i++) if (wpS[i] > wpS[ip]) ip = i;
  // Far too slow to be an attempt. A slow but complete swing goes on, so that it is
  // reported as 'too_slow' only when it really had a backswing and an impact.
  if (wpS[ip] < 0.3 * reg.minOmega) return fail('too_slow');

  // 3. First pass orientation, no bias yet, to split backswing and downswing.
  const interp = makeInterp(t, w);
  const iA = 0;
  const tB = Math.min(t[n - 1], t[ip] + 800);
  const pass1 = integrate(interp, t[iA], tB, [0, 0, 0]);
  const axis = unit(qrot(pass1.at(t[ip]), [w[0][ip], 0, w[2][ip]]));
  const sigma = new Float64Array(n);
  for (let i = 0; i < n && t[i] <= tB; i++) {
    sigma[i] = dot(qrot(pass1.at(t[i]), [w[0][i], 0, w[2][i]]), axis);
  }
  const sigS = smooth(sigma, reg.smooth);
  // The still tests use the size of the smoothed rate vector, not the smoothed size. Noise and
  // hand tremor average toward zero in the vector, so a slightly shaky address still counts.
  const wS = [smooth(w[0], reg.stillHalf), smooth(w[1], reg.stillHalf), smooth(w[2], reg.stillHalf)];
  const magS = new Float64Array(n);
  for (let i = 0; i < n; i++) magS[i] = Math.hypot(wS[0][i], wS[1][i], wS[2][i]);

  // Top = where the downswing begins: the last time before the peak that the forward
  // rate is still under a small level. A pause at the top then counts as backswing.
  const topLevel = 0.4 * reg.startThr;
  let iTop = -1;
  for (let i = ip - 1; i >= iA; i--) if (sigS[i] <= topLevel) { iTop = i; break; }
  if (iTop < 0) return fail('not_a_swing');              // one way motion, no backswing
  let topT = t[iTop] + clamp((topLevel - sigS[iTop]) / (sigS[iTop + 1] - sigS[iTop]), 0, 1) * (t[iTop + 1] - t[iTop]);
  // Refine. The downswing starts smoothly, so the rate grows about as time squared and
  // its square root is a straight line. Fit that line to the first 100 ms and take its zero.
  {
    const xs = [], ys = [];
    for (let i = iTop + 1; i < n && t[i] <= topT + 100; i++) {
      if (sigma[i] <= 0) continue;
      xs.push(t[i] - topT); ys.push(Math.sqrt(sigma[i]));
    }
    if (xs.length >= 3) {
      let sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (let i = 0; i < xs.length; i++) { sx += xs[i]; sy += ys[i]; sxx += xs[i] * xs[i]; sxy += xs[i] * ys[i]; }
      const den = xs.length * sxx - sx * sx;
      const b = den > 1e-9 ? (xs.length * sxy - sx * sy) / den : 0;
      if (b > 1e-6) {
        const zero = -(sy - b * sx) / xs.length / b;
        if (zero <= 20 && zero >= -(reg.isPutt ? 90 : 40)) topT += zero;
      }
    }
  }

  // Walk back over the backswing: first into it, then out of it to the still address.
  let j = -1;
  let seen = false;
  for (let i = iTop; i >= iA; i--) {
    if (!seen) {
      if (sigS[i] < -reg.startThr) seen = true;
      else if (t[iTop] - t[i] > 1000) break;               // no backswing before the top
      continue;
    }
    if (magS[i] < reg.startThr && (i === iA || magS[i - 1] < reg.startThr)) { j = i; break; }
  }
  if (!seen) return fail('not_a_swing');
  if (j < 0) return fail('no_address');                  // never still before the swing
  let t1 = t[j];
  if (j + 1 < n && magS[j + 1] > magS[j]) {
    t1 = t[j] + clamp((reg.startThr - magS[j]) / (magS[j + 1] - magS[j]), 0, 1) * (t[j + 1] - t[j]);
  }
  let t2 = null;
  for (let i = j + 1; i <= iTop; i++) {
    if (magS[i] >= 4 * reg.startThr) {
      t2 = t[i - 1] + clamp((4 * reg.startThr - magS[i - 1]) / (magS[i] - magS[i - 1]), 0, 1) * (t[i] - t[i - 1]);
      break;
    }
  }
  // A smooth start grows about as time squared, so the rate reaches 4x the threshold
  // as long after the threshold as the threshold is after the true start.
  let startT = t1;
  if (t2 != null && t2 - t1 <= 150) startT = t1 - Math.min(t2 - t1, 80);
  else {
    // Small strokes never reach 4x. Use 2x, which is 0.414 of the way again.
    for (let i = j + 1; i <= iTop; i++) {
      if (magS[i] >= 2 * reg.startThr) {
        const tx = t[i - 1] + clamp((2 * reg.startThr - magS[i - 1]) / (magS[i] - magS[i - 1]), 0, 1) * (t[i] - t[i - 1]);
        if (tx - t1 <= 100) startT = t1 - Math.min(2.414 * (tx - t1), 120);
        break;
      }
    }
  }

  let backArc = 0;
  for (let i = j; i < iTop; i++) backArc += -0.5 * (sigma[i] + sigma[i + 1]) * (t[i + 1] - t[i]) / 1000;
  if (backArc < reg.minBackArc) return fail('not_a_swing');
  if (backArc < reg.shortBackArc) flag('short_backswing');

  // 4. Address: the still stretch that ends at the start.
  let kS = j;
  while (kS > iA && magS[kS - 1] < reg.stillThr) kS--;
  const stillMs = t[j] - t[kS];
  if (stillMs < 120) return fail('no_address');
  if (stillMs < 300) flag('no_still_address');
  startT = Math.max(startT, t[kS]);
  const refEnd = Math.max(t[kS] + 80, Math.min(t[j], startT - 20));
  const refStart = Math.max(t[kS], refEnd - 600);
  const g = [0, 0, 0], bias = [0, 0, 0];
  let cnt = 0;
  for (let i = kS; i <= j; i++) {
    if (t[i] < refStart || t[i] > refEnd) continue;
    for (let c = 0; c < 3; c++) { g[c] += a[c][i]; bias[c] += w[c][i]; }
    cnt++;
  }
  if (cnt < 3) return fail('no_address');
  for (let c = 0; c < 3; c++) { g[c] /= cnt; bias[c] /= cnt; }
  if (Math.abs(norm(g) - G) > 1.2) flag('no_still_address');
  if (Math.max(Math.abs(bias[0]), Math.abs(bias[1]), Math.abs(bias[2])) > MAX_BIAS) {
    flag('no_still_address');
    bias[0] = bias[1] = bias[2] = 0;
  }
  const up = unit(g);
  const shaft0 = [0, 1, 0];
  if (norm(g) < 3 || dot(up, shaft0) > -0.5) return fail('no_address');   // top edge is not pointing down
  const ez = [0, 0, 1];
  const fH = sub(ez, scale(up, dot(ez, up)));
  if (norm(fH) < 0.5) return fail('no_address');                           // screen faces the ground or the sky

  // 5. Second pass from the address, with the bias removed. Find the impact.
  const pass2 = integrate(interp, refEnd, tB, bias);
  const kLo = Math.max(1, Math.ceil((topT - pass2.tStart) / pass2.h));
  const kHi = Math.min(pass2.K - 1, Math.floor((Math.min(tB, t[ip] + 120) - pass2.tStart) / pass2.h));
  let kBest = -1, cBest = -2;
  for (let k = kLo; k <= kHi; k++) {
    const c = pass2.shaftCos(k);
    if (c > cBest) { cBest = c; kBest = k; }
  }
  let impactT = null;
  if (kBest > kLo && kBest < kHi && Math.acos(clamp(cBest, -1, 1)) <= PASS_MAX_RAD) {
    const c0 = pass2.shaftCos(kBest - 1), c2 = pass2.shaftCos(kBest + 1);
    const den = c0 - 2 * cBest + c2;
    const off = den < 0 ? clamp(0.5 * (c0 - c2) / den, -1, 1) : 0;
    impactT = pass2.tStart + (kBest + off) * pass2.h;
  } else {
    // No clean pass: use the peak of the rate.
    let off = 0;
    if (ip > 0 && ip < n - 1) {
      const den = wp[ip - 1] - 2 * wp[ip] + wp[ip + 1];
      if (den < 0) off = clamp(0.5 * (wp[ip - 1] - wp[ip + 1]) / den, -1, 1);
    }
    impactT = t[ip] + off * medDt;
    const sNow = qrot(pass2.at(impactT), shaft0);
    if (Math.acos(clamp(sNow[1], -1, 1)) > OFF_PLANE_MAX_RAD) return fail('not_a_swing');
    flag('off_plane');
  }
  if (!(impactT > topT)) return fail('no_impact');

  // Holes in the data inside the swing.
  let hole = 0;
  for (let i = 0; i < n - 1; i++) {
    if (t[i + 1] < startT || t[i] > impactT + 30) continue;
    hole = Math.max(hole, dts[i]);
  }
  if (hole > HOLE_INVALID_MS) { flag('gap'); return fail('gap'); }
  if (hole > 2.2 * medDt) flag('gap');

  // 6. Numbers at impact.
  let wImp = interp(impactT);
  if (reg.fitHalfMs > 0) {
    const xs = [], cols = [[], [], []];
    for (let i = 0; i < n; i++) {
      if (Math.abs(t[i] - impactT) > reg.fitHalfMs) continue;
      xs.push(t[i] - impactT);
      for (let c = 0; c < 3; c++) cols[c].push(w[c][i]);
    }
    if (xs.length >= 5) {
      const fit = cols.map((ys) => fitQuadratic(xs, ys));
      if (fit.every(Boolean)) wImp = fit.map((f) => f[0]);
    }
  }
  wImp = [wImp[0] - bias[0], wImp[1] - bias[1], wImp[2] - bias[2]];
  const qI = pass2.at(impactT);
  const wRef = qrot(qI, wImp);
  const sI = qrot(qI, shaft0);
  const v = cross(wRef, sI);                    // head travel, per metre of radius
  const omegaImpact = norm(v);
  if (!(omegaImpact >= reg.minOmega)) return fail('too_slow');

  const side = dot(v, fH) >= 0 ? 1 : -1;        // which way the screen faces
  const T = unit(scale(fH, side));
  const right = cross(T, up);
  const face0 = [0, 0, side];
  const faceI = qrot(qI, face0);
  const handed = dot(wRef, up) >= 0 ? 'R' : 'L';

  const pathRaw = Math.atan2(dot(v, right), dot(v, T)) * RAD;
  const attackRaw = Math.atan2(dot(v, up), Math.hypot(dot(v, T), dot(v, right))) * RAD;
  const faceRaw = Math.atan2(dot(faceI, right), dot(faceI, T)) * RAD;
  const loftRaw = (Math.asin(clamp(dot(faceI, up), -1, 1)) - Math.asin(clamp(dot(face0, up), -1, 1))) * RAD;
  // A clipped stretch in the downswing that could not be rebuilt (a very fast, short swing has
  // too few samples beside it) leaves the turned angle unknown. Speed is then a low estimate
  // and face and path cannot be trusted, so the shot is played square.
  let blind = false;
  for (let i = 0; i < n; i++) if (gyroBad[i] && t[i] >= topT && t[i] <= impactT + 40) { blind = true; break; }
  if (blind) flag('face_unknown');
  const faceDeg = blind ? 0 : clamp(faceRaw, -20, 20);
  const pathDeg = blind ? 0 : clamp(pathRaw, -20, 20);

  const rawHeadSpeed = omegaImpact * reg.radius;
  let scaleK = Number(calibration && calibration.speedScale);
  if (!Number.isFinite(scaleK) || scaleK <= 0) scaleK = 1;
  // Head speed stops at MAX_SPEED_RATIO times the club's reference speed (driver 54 m/s, about
  // 120 mph). Without it, easy calibration swings followed by a hard one gave 80 m/s and more.
  const headSpeed = reg.isPutt ? rawHeadSpeed
    : Math.min(rawHeadSpeed * clamp(scaleK, 0.5, 5) * club.refHeadSpeed / REF_DRIVER_SPEED, MAX_SPEED_RATIO * club.refHeadSpeed);

  const backswingMs = topT - startT;
  const downswingMs = impactT - topT;
  if (!reg.isPutt && (downswingMs > 1500 || backswingMs > 4000)) return fail('not_a_swing');

  let endT = t[n - 1];
  for (let i = 0; i < n; i++) {
    if (t[i] > impactT + 40 && wp[i] < Math.max(0.1 * omegaImpact, reg.startThr)) { endT = t[i]; break; }
  }

  // Quality.
  for (let i = 0; i < n; i++) {
    if (t[i] < topT || t[i] > impactT + 150) continue;
    if (gyroClip[i]) saturatedMs += i < n - 1 ? Math.min(dts[i], 3 * medDt) : medDt;
  }
  saturatedMs = Math.round(saturatedMs);
  if (saturatedMs > 0) flag('gyro_saturated');
  for (let i = 0; i < n; i++) if (accelClip[i] && t[i] >= startT && t[i] <= endT) { flag('accel_saturated'); break; }
  const penalty = {
    gyro_saturated: 0.15 + Math.min(0.25, saturatedMs * 0.002), accel_saturated: 0.03, low_rate: 0.15, gap: 0.2,
    no_still_address: 0.2, short_backswing: 0.1, off_plane: 0.25, face_unknown: 0.3,
  };
  let score = 1;
  for (const f of flags) score -= penalty[f] || 0;
  score = Math.round(clamp(score, 0, 1) * 100) / 100;

  // Trace for the HUD plot.
  const trT = [], trW = [];
  const tr0 = Math.max(t[0], startT - 100), tr1 = endT;
  for (let k = 0; k < 60; k++) {
    const tt = tr0 + (tr1 - tr0) * k / 59;
    const x = interp(tt);
    trT.push(Math.round(tt * 10) / 10);
    trW.push(Math.round(Math.hypot(x[0], x[2]) * 1000) / 1000);
  }

  const r3 = (x) => Math.round(x * 1000) / 1000;
  const r1 = (x) => Math.round(x * 10) / 10;
  return {
    valid: true,
    reason: null,
    clubId,
    isPutt: reg.isPutt,
    handed,
    headSpeed: r3(headSpeed),
    rawHeadSpeed: r3(rawHeadSpeed),
    omegaImpact: r3(omegaImpact),
    faceDeg: r3(faceDeg),
    pathDeg: r3(pathDeg),
    faceToPathDeg: r3(faceDeg - pathDeg),
    attackDeg: r3(blind ? 0 : clamp(attackRaw, -10, 10)),
    dynamicLoftDeltaDeg: r3(blind ? 0 : clamp(loftRaw, -10, 10)),
    tempoRatio: Math.round(backswingMs / downswingMs * 100) / 100,
    backswingMs: r1(backswingMs),
    downswingMs: r1(downswingMs),
    addressT: addressT != null ? addressT : r1(Math.max(t[kS], startT - 1000)),
    startT: r1(startT),
    topT: r1(topT),
    impactT: r1(impactT),
    endT: r1(endT),
    quality: { score, flags, sampleRateHz, saturatedMs },
    trace: { t: trT, omega: trW },
  };
}
