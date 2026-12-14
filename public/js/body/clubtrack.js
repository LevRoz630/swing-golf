// Owner: body-capture. Private helper (re-exported by figure.js). Pure.
// Club shaft direction through the swing from the phone's motion samples, in figure space.
//
// The phone is the grip: the shaft runs along device +y. While the phone is still at address the
// accelerometer gives "up". The level part of the shaft direction then points from the player
// to the ball, which is figure +Z (the player faces the camera). That fixes the whole frame, so
// no handedness or compass is needed. After address the gyro is integrated to follow the shaft.

import { cross, dot, norm, sub, mul, len } from './landmarks.js';

const qMul = (a, b) => [
  a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
  a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
  a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
  a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]];

function qRotate(q, v) {
  const u = [q[1], q[2], q[3]];
  const t = mul(cross(u, v), 2);
  const c = cross(u, t);
  return [v[0] + q[0] * t[0] + c[0], v[1] + q[0] * t[1] + c[1], v[2] + q[0] * t[2] + c[2]];
}

// samples: Sample[] ([t, ax, ay, az, wx, wy, wz], phone time).
// swing: { addressT, startT } in phone time (a SwingResult works). toHostTime converts phone ms to host ms.
// → { t: number[] host ms, dir: [x, y, z][] unit shaft direction from the hands to the head, source: 'phone' } or null.
export function clubTrackFromSamples(samples, swing = {}, toHostTime = (t) => t) {
  if (!Array.isArray(samples) || samples.length < 10) return null;
  const tFirst = samples[0][0];
  let stillEnd = Number.isFinite(swing.startT) ? swing.startT : Number.isFinite(swing.addressT) ? swing.addressT + 150 : tFirst + 250;
  stillEnd = Math.max(stillEnd, tFirst + 60);
  let still = samples.filter((s) => s[0] >= stillEnd - 300 && s[0] <= stillEnd - 15);
  if (still.length < 3) still = samples.filter((s) => s[0] <= tFirst + 250);
  if (still.length < 3) return null;

  const mean = (k) => still.reduce((sum, s) => sum + s[k], 0) / still.length;
  const g = [mean(1), mean(2), mean(3)];
  if (len(g) < 5 || len(g) > 15) return null;              // not still, or no accelerometer
  const bias = [mean(4), mean(5), mean(6)];
  if (len(bias) > 0.5) return null;                        // the phone was moving in the "still" window

  // Figure axes written in device coordinates at address.
  const up = norm(g);
  const shaft = [0, 1, 0];
  const level = sub(shaft, mul(up, dot(shaft, up)));
  if (len(level) < 0.15 || dot(shaft, up) > 0.2) return null;   // shaft straight down or pointing up: frame not fixed
  const fwd = norm(level);
  const right = cross(up, fwd);
  const toFigure = (v) => [dot(v, right), dot(v, up), dot(v, fwd)];

  const iRef = samples.findIndex((s) => s[0] >= stillEnd - 15);
  if (iRef < 0) return null;
  const t = [], dir = [];
  const dir0 = norm(toFigure(shaft));
  for (let i = 0; i < iRef; i++) { t.push(toHostTime(samples[i][0])); dir.push(dir0); }
  let q = [1, 0, 0, 0];
  t.push(toHostTime(samples[iRef][0])); dir.push(dir0);
  for (let i = iRef + 1; i < samples.length; i++) {
    const a = samples[i - 1], b = samples[i];
    const dt = (b[0] - a[0]) / 1000;
    if (!(dt > 0)) continue;
    if (dt > 0.12) break;                                  // a hole in the samples: stop, the rest cannot be trusted
    const w = [(a[4] + b[4]) / 2 - bias[0], (a[5] + b[5]) / 2 - bias[1], (a[6] + b[6]) / 2 - bias[2]];
    const ang = len(w) * dt;
    if (ang > 1e-9) {
      const ax = norm(w), s = Math.sin(ang / 2);
      q = qMul(q, [Math.cos(ang / 2), ax[0] * s, ax[1] * s, ax[2] * s]);
      const n = Math.hypot(q[0], q[1], q[2], q[3]);
      q = [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
    }
    t.push(toHostTime(b[0]));
    dir.push(norm(toFigure(qRotate(q, shaft))));
  }
  return { t, dir, source: 'phone' };
}
