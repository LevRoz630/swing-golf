// Owner: swing-analysis. Pure.
// Synthetic phone swings. A rigid body model of the club and hands is moved through a
// swing and the readings a phone would give are derived from it, so the samples go
// through exactly the same analysis as a real phone.
//
// Synthetic world frame used here (not the course frame): X = target, Y = up,
// Z = right of the target line seen from behind the ball. A right hander stands at -Z.
//
// Model
// - Address: the shaft (device +y) points from the hands at the ball, tilted away from
//   the player by `tilt` from straight down. The screen (device +z) faces the target, or
//   away from it when screenTowardTarget is false.
// - The shaft turns about one fixed axis (the swing plane normal) by theta(t):
//   backswing = minimum jerk curve to -thetaTop, downswing rate = omega * sin^2 so the rate
//   peaks at impact, follow-through rate = omega * cos^2. thetaTop = omega * downswing / 2,
//   about 210 degrees for a 40 m/s driver, 80 for a half wedge, 9 for a 3 m putt.
// - pathDeg turns the plane about the address shaft, so the shaft still passes exactly
//   through its address direction and the head travels pathDeg right of the target there.
// - The forearms roll the face open going back and closed coming down (rollRatio radians of
//   roll per radian of swing) plus an offset that makes the face point faceDeg at impact.
// - The hands travel on a circle about a fixed hub at a fraction of the club's turn rate.
//   That gives the accelerometer its centripetal load (about 14 g for a 40 m/s driver).
// - attackDeg is accepted for the SPEC signature but cannot be set on its own. With a
//   rigid turn about the hands the head always travels at right angles to the shaft, so
//   the vertical direction at impact follows from the path and the shaft tilt:
//   tan(attack) = side * tan(tilt) * sin(path). See SPEC-NOTES.md.
//
// Sensor conventions are the ones in SPEC 5.1: acceleration including gravity in m/s^2 with
// a flat, screen-up phone reading az = +9.81, rotation rate in rad/s about device x, y, z.

import { G, REF_RADIUS_M, PUTT_RADIUS_M } from '../shared/constants.js';
import { getClub } from '../shared/clubs.js';
import { createRng } from '../shared/rng.js';
import { dot, cross, scale, add, unit, qmul, qaxis, qrot, clamp } from './quat.js';

const DEG = Math.PI / 180;
const X = [1, 0, 0];
const UP = [0, 1, 0];

// Shaft tilt from straight down at address, degrees. Longer clubs sit flatter.
export function shaftTiltDeg(clubId) {
  if (clubId === 'PT') return 20;
  const len = getClub(clubId).lengthM;
  return 26 + clamp((len - 0.89) / 0.26, 0, 1) * 9;
}

const minJerk = (u) => u * u * u * (10 - 15 * u + 6 * u * u);
const minJerkD = (u) => 30 * u * u * (1 - u) * (1 - u);
const minJerkDD = (u) => 60 * u - 180 * u * u + 120 * u * u * u;

function round4(v) { return Math.round(v * 1e4) / 1e4 + 0; }   // + 0 turns -0 into 0

export function generateSwing({
  clubId = 'DR', handed = 'R', rawHeadSpeed = 40, faceDeg = 0, pathDeg = 0, attackDeg = 0,
  tempoRatio = 3, backswingMs = 750, addressMs = 1000, followMs = 500, rateHz = 60, t0 = 0,
  noise = 0.02, seed = 1, gyroLimit = Infinity, accelLimit = Infinity, screenTowardTarget = true,
  jitterMs = 0,          // extra: uneven time stamps, each sample moved by up to this much
  rollRatio = null,      // extra: forearm roll per radian of swing. Default 0.3, putter 0.05
} = {}) {
  void attackDeg;
  const isPutt = clubId === 'PT';
  const h = handed === 'L' ? -1 : 1;
  const omegaImpact = Math.max(0, rawHeadSpeed) / (isPutt ? PUTT_RADIUS_M : REF_RADIUS_M);
  const Tb = Math.max(0.05, backswingMs / 1000);
  const Td = Tb / Math.max(0.2, tempoRatio);
  const thetaTop = 0.5 * omegaImpact * Td;
  const thetaFollow = Math.min(4.4, 1.2 * thetaTop);
  const Tdec = omegaImpact > 1e-9 ? Math.min(followMs / 1000, 2 * thetaFollow / omegaImpact) : 0;
  const kappa = rollRatio ?? (isPutt ? 0.05 : 0.3);
  const armRatio = isPutt ? 1 : 0.5;      // hand turn rate / club turn rate
  const armRadius = isPutt ? 0.55 : 0.65; // m, hub to hands

  // Address geometry.
  const tilt = shaftTiltDeg(clubId) * DEG;
  const c = Math.cos(tilt), k = Math.sin(tilt);
  const s0 = [0, -c, h * k];                 // shaft, hands to ball
  const n0 = cross(s0, X);                   // plane normal of a square swing
  const alpha = Math.atan(Math.tan(pathDeg * DEG) / c);
  const axis = unit(add(scale(n0, Math.cos(alpha)), scale(X, -Math.sin(alpha))));
  const rollImpact = Math.atan(Math.tan(faceDeg * DEG) / c);
  const z0 = screenTowardTarget ? X : [-1, 0, 0];
  const y0 = s0;
  const x0 = cross(y0, z0);

  // Swing angle, rate and acceleration at tau seconds after the start of the backswing.
  function swingAngle(tau) {
    if (tau <= 0) return [0, 0, 0];
    if (tau < Tb) {
      const u = tau / Tb;
      return [-thetaTop * minJerk(u), -thetaTop / Tb * minJerkD(u), -thetaTop / (Tb * Tb) * minJerkDD(u)];
    }
    if (tau < Tb + Td) {
      const u = (tau - Tb) / Td;
      return [
        -thetaTop + omegaImpact * Td * (u / 2 - Math.sin(Math.PI * u) / (2 * Math.PI)),
        omegaImpact * (1 - Math.cos(Math.PI * u)) / 2,
        omegaImpact * Math.PI / (2 * Td) * Math.sin(Math.PI * u),
      ];
    }
    const x = tau - Tb - Td;
    if (x < Tdec) {
      const u = x / Tdec;
      return [
        omegaImpact * Tdec * (u / 2 + Math.sin(Math.PI * u) / (2 * Math.PI)),
        omegaImpact * (1 + Math.cos(Math.PI * u)) / 2,
        -omegaImpact * Math.PI / (2 * Tdec) * Math.sin(Math.PI * u),
      ];
    }
    return [omegaImpact * Tdec / 2, 0, 0];
  }

  function readings(tau) {
    const [th, thD, thDD] = swingAngle(tau);
    const ub = clamp(tau / Tb, 0, 1);
    const roll = rollImpact * minJerk(ub) - h * kappa * th;
    const rollD = (tau > 0 && tau < Tb ? rollImpact * minJerkD(ub) / Tb : 0) - h * kappa * thD;
    const q = qmul(qaxis(axis, th), qaxis(s0, roll));
    const xw = qrot(q, x0), yw = qrot(q, y0), zw = qrot(q, z0);
    const wWorld = add(scale(axis, thD), scale(yw, rollD));
    // Hands on a circle about the hub.
    const u = qrot(qaxis(axis, armRatio * th), s0);
    const tang = cross(axis, u);
    const aLin = add(scale(tang, armRadius * armRatio * thDD), scale(u, -armRadius * armRatio * armRatio * thD * thD));
    const f = add(aLin, scale(UP, G));
    return [dot(f, xw), dot(f, yw), dot(f, zw), dot(wWorld, xw), dot(wWorld, yw), dot(wWorld, zw)];
  }

  const rng = createRng(seed);
  const gyroSd = noise;            // rad/s
  const accelSd = noise * 5;       // m/s^2
  const bias = [rng.normal(0, noise * 0.25), rng.normal(0, noise * 0.25), rng.normal(0, noise * 0.25)];
  const dt = 1000 / rateHz;
  const totalMs = addressMs + Tb * 1000 + Td * 1000 + followMs;
  const count = Math.floor(totalMs / dt + 1e-9) + 1;
  const out = [];
  let lastT = -Infinity;
  for (let i = 0; i < count; i++) {
    let tRel = i * dt;
    if (jitterMs > 0 && i > 0) tRel += rng.range(-jitterMs, jitterMs);
    tRel = Math.max(tRel, lastT + 0.5);
    lastT = tRel;
    const r = readings((tRel - addressMs) / 1000);
    const s = [Math.round((t0 + tRel) * 100) / 100];
    for (let j = 0; j < 3; j++) s.push(round4(clamp(r[j] + rng.normal(0, accelSd), -accelLimit, accelLimit)));
    for (let j = 0; j < 3; j++) s.push(round4(clamp(r[3 + j] + bias[j] + rng.normal(0, gyroSd), -gyroLimit, gyroLimit)));
    out.push(s);
  }
  return out;
}

// Phone motion that must be rejected: hold at address, waggle, then lay the phone flat.
// `layMs` sets how fast it is put down. Used for the not-a-swing fixture and tests.
export function generateNonSwing({ addressMs = 1000, waggleDeg = 8, layDeg = 80, layMs = 500, rateHz = 60, t0 = 0,
  noise = 0.02, seed = 1, clubId = 'DR' } = {}) {
  const tilt = shaftTiltDeg(clubId) * DEG;
  const s0 = [0, -Math.cos(tilt), Math.sin(tilt)];
  const x0 = cross(s0, X);
  const waggleS = 1.2, pauseS = 0.3, layS = layMs / 1000, restS = 0.6;
  const amp = waggleDeg * DEG;
  function angle(tau) {              // rotation about device x, and its rate
    if (tau <= 0) return [0, 0];
    if (tau < waggleS) {
      const w = 2 * Math.PI / 0.6;
      const env = Math.sin(Math.PI * tau / waggleS) ** 2;
      const envD = Math.PI / waggleS * Math.sin(2 * Math.PI * tau / waggleS);
      return [-amp * env * Math.sin(w * tau), -amp * (envD * Math.sin(w * tau) + env * w * Math.cos(w * tau))];
    }
    const x = tau - waggleS - pauseS;
    if (x <= 0) return [0, 0];
    if (x < layS) return [layDeg * DEG * minJerk(x / layS), layDeg * DEG * minJerkD(x / layS) / layS];
    return [layDeg * DEG, 0];
  }
  const rng = createRng(seed);
  const dt = 1000 / rateHz;
  const totalMs = addressMs + (waggleS + pauseS + layS + restS) * 1000;
  const out = [];
  for (let i = 0; i * dt <= totalMs; i++) {
    const tRel = i * dt;
    const [a, aD] = angle((tRel - addressMs) / 1000);
    const q = qaxis(x0, a);
    const xw = x0, yw = qrot(q, s0), zw = qrot(q, X);
    const f = scale(UP, G);
    const r = [dot(f, xw), dot(f, yw), dot(f, zw), aD, 0, 0];
    const s = [Math.round((t0 + tRel) * 100) / 100];
    for (let j = 0; j < 3; j++) s.push(round4(r[j] + rng.normal(0, noise * 5)));
    for (let j = 0; j < 3; j++) s.push(round4(r[3 + j] + rng.normal(0, noise)));
    out.push(s);
  }
  return out;
}
