// Owner: ball-physics. Private helper. Pure.
// Ball and ground: bounce, rolling resistance, hole capture.
//
// Bounce: Penner, "The run of a golf ball", Canadian Journal of Physics 80 (2002). The turf
// deforms, so the ball rebounds as if from a rigid surface tilted back toward the incoming ball
// by an angle that grows with impact speed and with the angle from the normal. On that tilted
// surface the normal speed is returned with a speed dependent restitution and friction either
// brings the contact point to rolling or, with enough back spin, slides throughout.
// Hole capture: Holmes, "Putting: how a golf ball and hole interact", American Journal of
// Physics 59 (1991): a ball crossing the centre of the hole drops when slower than about
// 1.63 m/s, and the limit falls with the length of the chord it crosses.

import { G, BALL_RADIUS, HOLE_RADIUS, SURFACE } from '../shared/constants.js';

// e: restitution multiplier. mu: friction in a bounce. soft: multiplier on the turf tilt.
// roll: rolling deceleration on the flat in m/s^2 at firmness 0.5 (green uses the stimp).
// slide: sliding friction while the ball skids. dead: extra speed kept after a bounce (sand).
const TABLE = {
  [SURFACE.TEE]:     { e: 1.0,  mu: 0.40, soft: 1.0, roll: 0.95, slide: 0.40, dead: 1 },
  [SURFACE.FAIRWAY]: { e: 1.0,  mu: 0.40, soft: 1.0, roll: 0.95, slide: 0.40, dead: 1 },
  [SURFACE.FRINGE]:  { e: 0.95, mu: 0.42, soft: 1.0, roll: 0.80, slide: 0.35, dead: 1 },
  [SURFACE.GREEN]:   { e: 0.85, mu: 0.50, soft: 1.15, roll: 0,    slide: 0.30, dead: 1 },
  [SURFACE.ROUGH]:   { e: 0.60, mu: 0.55, soft: 1.3, roll: 5.0,  slide: 0.70, dead: 0.8 },
  [SURFACE.BUNKER]:  { e: 0.15, mu: 0.90, soft: 1.6, roll: 14.0, slide: 1.00, dead: 0.35 },
  [SURFACE.WASTE]:   { e: 0.95, mu: 0.40, soft: 0.8, roll: 2.4,  slide: 0.50, dead: 0.9 },
  // Not a SPEC surface id yet. Used if a course ever reports it.
  cartpath:          { e: 1.9,  mu: 0.30, soft: 0.1, roll: 0.45, slide: 0.30, dead: 1 },
};
const FALLBACK = TABLE[SURFACE.ROUGH];

export function surfaceParams(surface) {
  return TABLE[surface] || FALLBACK;
}

export const isPenaltySurface = (s) => s === SURFACE.WATER || s === SURFACE.OB;

// ---------------------------------------------------------------------------------------------
// Rolling resistance.
// Grass holds a slow ball more than a fast one, so the deceleration rises as the ball slows.
// The curve is scaled so a ball released at the stimpmeter speed (1.83 m/s) on a flat green
// rolls exactly `stimp` feet, which is the definition of the stimp reading.
const STIMP_SPEED = 1.83;
const SLOW_GAIN = 0.45;
const SLOW_SPEED = 0.5;
const shape = (v) => 1 + SLOW_GAIN * Math.exp(-v / SLOW_SPEED);
const SHAPE_NORM = (() => {
  // integral of v / shape(v) from 0 to 1.83, divided by the constant-deceleration value 1.83^2 / 2
  let sum = 0;
  const n = 2000;
  const h = STIMP_SPEED / n;
  for (let i = 0; i < n; i++) {
    const v = (i + 0.5) * h;
    sum += (v / shape(v)) * h;
  }
  return sum / ((STIMP_SPEED * STIMP_SPEED) / 2);
})();

// Deceleration of a rolling ball on flat ground, m/s^2.
export function rollDecel(sp, speed, stimp, firmness) {
  let base;
  if (sp.roll === 0) base = (STIMP_SPEED * STIMP_SPEED) / (2 * stimp * 0.3048);
  else base = sp.roll * (1.3 - 0.6 * firmness);
  return base * SHAPE_NORM * shape(speed);
}

// ---------------------------------------------------------------------------------------------
// Bounce. v: velocity [x, y, z], w: spin vector in rad/s, n: unit ground normal.
// Changes v and w in place. Returns the normal speed after the bounce (m/s, >= 0).
const DEG = Math.PI / 180;
const SKIP_SLOW = 4, SKIP_FAST = 12;   // m/s along the ground. No drag under SKIP_SLOW, full drag over SKIP_FAST
const SKIP_DRAG = 0.4;                 // share of speed a fast skip loses at soft = 1, firmness 0.5

export function bounce(v, w, n, sp, firmness, skip = false) {
  const vn = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
  if (vn >= 0) return vn;
  let tx = v[0] - vn * n[0], ty = v[1] - vn * n[1], tz = v[2] - vn * n[2];
  const vt = Math.hypot(tx, ty, tz);
  const speed = Math.hypot(vn, vt);
  let nx = n[0], ny = n[1], nz = n[2];

  // Penner's turf tilt. thetaI is the impact angle from the normal.
  if (vt > 1e-6) {
    tx /= vt; ty /= vt; tz /= vt;
    const thetaI = Math.atan2(vt, -vn) / DEG;
    let thetaC = 15.4 * (speed / 18.6) * (thetaI / 44.4) * sp.soft * (1.3 - 0.6 * firmness);
    const cap = Math.min(28, 0.6 * (90 - thetaI));
    if (thetaC > cap) thetaC = cap;
    const c = Math.cos(thetaC * DEG), s = Math.sin(thetaC * DEG);
    nx = n[0] * c - tx * s; ny = n[1] * c - ty * s; nz = n[2] * c - tz * s;
  }

  const vn2 = v[0] * nx + v[1] * ny + v[2] * nz;          // negative
  const ax = v[0] - vn2 * nx, ay = v[1] - vn2 * ny, az = v[2] - vn2 * nz;   // tangential velocity
  const a = -vn2;
  let e = a <= 20 ? 0.510 - 0.0375 * a + 0.000903 * a * a : 0.120;
  // Weak impacts die in the grass: Penner's fit is for full landings and would let small hops
  // go on for many bounces.
  e *= sp.e * (0.7 + 0.6 * firmness) * (a / (a + 0.8));
  if (e > 0.8) e = 0.8;

  // Velocity of the contact point: v_t + w x (-r n)
  const cx = ax - BALL_RADIUS * (w[1] * nz - w[2] * ny);
  const cy = ay - BALL_RADIUS * (w[2] * nx - w[0] * nz);
  const cz = az - BALL_RADIUS * (w[0] * ny - w[1] * nx);
  const vc = Math.hypot(cx, cy, cz);
  // Tangential velocity change of the centre. Rolling needs 2/7 of the contact speed.
  let dvx = 0, dvy = 0, dvz = 0;
  if (vc > 1e-9) {
    const need = (2 / 7) * vc;
    const avail = sp.mu * (1 + e) * a;
    const k = Math.min(need, avail) / vc;
    dvx = -cx * k; dvy = -cy * k; dvz = -cz * k;
  }
  let d = sp.dead;
  // Turf drag on the skips after the first landing. Penner's fit covers the first bounce. On
  // the low hops that follow, a rolling ball loses nothing to friction in that model, so a
  // flat, fast landing (a tailwind) skipped 13 times and ran 60 m on soft ground. Grass takes
  // some forward speed at every touch, more on soft ground.
  if (skip) d *= 1 - Math.min(0.6, SKIP_DRAG * sp.soft * (1.3 - 0.6 * firmness) * Math.min(1, Math.max(0, (vt - SKIP_SLOW) / (SKIP_FAST - SKIP_SLOW))));
  v[0] = (ax + dvx + e * a * nx) * d;
  v[1] = (ay + dvy + e * a * ny) * d;
  v[2] = (az + dvz + e * a * nz) * d;
  // Spin change: -(5 / 2r) n x dv
  const f = 5 / (2 * BALL_RADIUS);
  w[0] -= f * (ny * dvz - nz * dvy);
  w[1] -= f * (nz * dvx - nx * dvz);
  w[2] -= f * (nx * dvy - ny * dvx);
  if (d < 1) { w[0] *= d; w[1] *= d; w[2] *= d; }

  // The ball cannot leave into the real ground.
  let out = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
  if (out < 0) {
    v[0] -= out * n[0]; v[1] -= out * n[1]; v[2] -= out * n[2];
    out = 0;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Hole capture. offset: distance of the ball's path from the hole centre, metres.
// Returns the highest speed at which the ball still drops. 0 when it misses.
export const CAPTURE_SPEED_CENTRE = 1.63;
export function captureSpeed(offset) {
  if (offset >= HOLE_RADIUS) return 0;
  const chord = 2 * Math.sqrt(HOLE_RADIUS * HOLE_RADIUS - offset * offset);
  const v = (CAPTURE_SPEED_CENTRE * (chord - BALL_RADIUS)) / (2 * HOLE_RADIUS - BALL_RADIUS);
  return v > 0 ? v : 0;
}
