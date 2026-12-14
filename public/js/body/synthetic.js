// Owner: body-capture. Pure.
// A canned golf swing as pose frames, built from a small jointed body model.
// Used as the fallback animation when there is no camera, as the debug source, and as the test fixture.
//
// Figure space: +Y up, +X = camera's right, +Z = toward the camera. The player faces the camera.
// The player's left side is at +X. A right hander's target is +X, a left hander's is -X.

import { createRng } from '../shared/rng.js';
import { LM, LM_COUNT, ARM_LANDMARKS, DEG, RAD, add, sub, mul, norm, clamp, twoBone } from './landmarks.js';

// Body sizes in metres, about a 1.76 m adult.
const DIM = Object.freeze({
  hipHalf: 0.13, shHalf: 0.19, torso: 0.50, headUp: 0.21,
  upper: 0.29, fore: 0.26, thigh: 0.44, shin: 0.43,
  ankleH: 0.08, stanceHalf: 0.24, hipHeight: 0.90, hipBack: 0.12, armReach: 0.50,
});

// The swing the model makes. Angles in degrees, + = turned away from the target.
const SWING = Object.freeze({
  hipTop: 45, shoulderTop: 90, hipImpact: -35, shoulderImpact: -22, hipFinish: -85, shoulderFinish: -105,
  swayTop: 0.04, swayImpact: -0.08, swayFinish: -0.14,       // metres, + = away from the target
  armTop: 150, armFinish: -165,                              // hand angle round the swing arc
  spineAddress: 30, spineFinish: 8,                          // forward bend
});

// Camera used for the image coordinates: 2.8 m away, 1 m high, 60 degree wide picture at 4:3.
const CAM = Object.freeze({ dist: 2.8, height: 1.0, fx: 0.866, fy: 1.155 });

const smooth = (u) => u * u * (3 - 2 * u);

// Body state at a time relative to the start of the backswing.
function swingState(tau, { backswingMs, downswingMs, followMs }) {
  const S = SWING;
  if (tau <= 0) return { hip: 0, sh: 0, sway: 0, arm: 0, spine: S.spineAddress, headYaw: 0, lift: 0, armRate: 0 };
  if (tau < backswingMs) {
    const u = tau / backswingMs, s = smooth(u);
    return { hip: S.hipTop * s, sh: S.shoulderTop * s, sway: S.swayTop * s, arm: S.armTop * s,
      spine: S.spineAddress, headYaw: 0, lift: 0, armRate: (S.armTop * 6 * u * (1 - u)) / backswingMs * 1000 };
  }
  if (tau < backswingMs + downswingMs) {
    const u = (tau - backswingMs) / downswingMs;
    return {
      hip: S.hipTop + (S.hipImpact - S.hipTop) * Math.pow(u, 1.3),     // the hips start down first
      sh: S.shoulderTop + (S.shoulderImpact - S.shoulderTop) * u * u,
      sway: S.swayTop + (S.swayImpact - S.swayTop) * Math.pow(u, 1.5),
      arm: S.armTop * (1 - Math.pow(u, 2.2)),
      spine: S.spineAddress, headYaw: 0, lift: 0,
      armRate: (S.armTop * 2.2 * Math.pow(u, 1.2)) / downswingMs * 1000,
    };
  }
  const u = clamp((tau - backswingMs - downswingMs) / followMs, 0, 1);
  // k keeps the hand speed continuous through impact.
  const k = clamp((S.armTop * 2.2 * followMs) / (-S.armFinish * downswingMs), 1.5, 6);
  const e = 1 - Math.pow(1 - u, k);
  return {
    hip: S.hipImpact + (S.hipFinish - S.hipImpact) * e,
    sh: S.shoulderImpact + (S.shoulderFinish - S.shoulderImpact) * e,
    sway: S.swayImpact + (S.swayFinish - S.swayImpact) * e,
    arm: S.armFinish * e,
    spine: S.spineAddress + (S.spineFinish - S.spineAddress) * e,
    headYaw: 70 * smooth(u), lift: 0.03 * e,
    armRate: (-S.armFinish * k * Math.pow(1 - u, k - 1)) / followMs * 1000,
  };
}

// Joint positions in metres, origin on the floor between the feet. Returns 33 points.
function buildBody(st, hs) {
  const D = DIM;
  const P = new Array(LM_COUNT);
  // Bent over the ball the hips sit behind the heels. Standing up in the finish brings them forward.
  const root = [-hs * st.sway, D.hipHeight + st.lift, -D.hipBack * (st.spine / SWING.spineAddress)];

  const yawH = hs * st.hip * DEG;
  const hipDir = [Math.cos(yawH), 0, Math.sin(yawH)];
  P[LM.L_HIP] = add(root, mul(hipDir, D.hipHalf));
  P[LM.R_HIP] = sub(root, mul(hipDir, D.hipHalf));

  const sg = st.spine * DEG;
  const spineUp = [0, Math.cos(sg), Math.sin(sg)];
  const chest = add(root, mul(spineUp, D.torso));
  const yawS = hs * st.sh * DEG;
  // The shoulder line turns about the tilted spine, so the lead shoulder drops in the backswing.
  const shDir = [Math.cos(yawS), -Math.sin(yawS) * Math.sin(sg), Math.sin(yawS) * Math.cos(sg)];
  P[LM.L_SHOULDER] = add(chest, mul(shDir, D.shHalf));
  P[LM.R_SHOULDER] = sub(chest, mul(shDir, D.shHalf));

  // Head. It stays over the ball until the follow-through, then turns to the target.
  const hg = sg * 0.6;
  const head = add(chest, [0, D.headUp * Math.cos(hg), D.headUp * Math.sin(hg)]);
  const hy = hs * st.headYaw * DEG;
  const pitch = (st.headYaw > 0 ? 35 - 0.4 * st.headYaw : 35) * DEG;   // looks down at the ball
  const fwd = [Math.sin(hy) * Math.cos(pitch), -Math.sin(pitch), Math.cos(hy) * Math.cos(pitch)];
  const side = [Math.cos(hy), 0, -Math.sin(hy)];                       // toward the player's left
  const up = [0, 1, 0];
  const hp = (f, s, u) => add(head, add(add(mul(fwd, f), mul(side, s)), mul(up, u)));
  P[LM.NOSE] = hp(0.095, 0, 0);
  P[LM.L_EYE_INNER] = hp(0.08, 0.015, 0.035); P[LM.L_EYE] = hp(0.08, 0.03, 0.035); P[LM.L_EYE_OUTER] = hp(0.075, 0.045, 0.035);
  P[LM.R_EYE_INNER] = hp(0.08, -0.015, 0.035); P[LM.R_EYE] = hp(0.08, -0.03, 0.035); P[LM.R_EYE_OUTER] = hp(0.075, -0.045, 0.035);
  P[LM.L_EAR] = hp(-0.01, 0.075, 0.01); P[LM.R_EAR] = hp(-0.01, -0.075, 0.01);
  P[LM.MOUTH_L] = hp(0.08, 0.025, -0.04); P[LM.MOUTH_R] = hp(0.08, -0.025, -0.04);

  // Hands travel round an arc about the chest. 0 = address, + = backswing side.
  const th = st.arm * DEG;
  const a1 = [0, -Math.cos(9 * DEG), Math.sin(9 * DEG)];
  const a2 = [-hs, 0, 0];
  const reach = D.armReach - 0.14 * (1 - Math.cos(th)) / 2;
  const hands = add(chest, add(mul(a1, reach * Math.cos(th)), mul(a2, reach * Math.sin(th))));
  const wristL = add(hands, [0.035, 0, 0]);
  const wristR = add(hands, [-0.035, 0, 0]);
  const arm = (shoulder, wrist, pole, iEl, iWr, iPinky, iIndex, iThumb, sideSign) => {
    const el = twoBone(shoulder, wrist, D.upper, D.fore, pole);
    const fore = norm(sub(wrist, el));
    const wr = add(el, mul(fore, D.fore));        // keeps the bone lengths true when the reach runs out
    P[iEl] = el; P[iWr] = wr;
    P[iPinky] = add(wr, add(mul(fore, 0.08), [0, 0, -0.02]));
    P[iIndex] = add(wr, add(mul(fore, 0.09), [0, 0, 0.02]));
    P[iThumb] = add(wr, add(mul(fore, 0.04), [sideSign * -0.02, 0, 0.03]));
  };
  arm(P[LM.L_SHOULDER], wristL, [0.3, -1, -0.3], LM.L_ELBOW, LM.L_WRIST, LM.L_PINKY, LM.L_INDEX, LM.L_THUMB, 1);
  arm(P[LM.R_SHOULDER], wristR, [-0.3, -1, -0.3], LM.R_ELBOW, LM.R_WRIST, LM.R_PINKY, LM.R_INDEX, LM.R_THUMB, -1);

  // Legs. The feet stay planted, the knees bend forward.
  const leg = (hip, sx, iKnee, iAnkle, iHeel, iToe) => {
    const ankle = [sx * D.stanceHalf, D.ankleH, 0];
    P[iKnee] = twoBone(hip, ankle, D.thigh, D.shin, [0, 0, 1]);
    P[iAnkle] = ankle;
    P[iHeel] = add(ankle, [0, -0.05, -0.06]);
    P[iToe] = add(ankle, [sx * 0.04, -0.07, 0.17]);
  };
  leg(P[LM.L_HIP], 1, LM.L_KNEE, LM.L_ANKLE, LM.L_HEEL, LM.L_TOE);
  leg(P[LM.R_HIP], -1, LM.R_KNEE, LM.R_ANKLE, LM.R_HEEL, LM.R_TOE);
  return { P, root };
}

const r4 = (v) => Math.round(v * 1e4) / 1e4;

function toFrame(t, st, hs, { blur, noise, rng }) {
  const { P, root } = buildBody(st, hs);
  // Fast hands blur in a 30 fps camera. The tracker then reports low visibility for the arms.
  const blurK = blur ? clamp((Math.abs(st.armRate) - 600) / 300, 0, 1) : 0;
  const lm = new Array(LM_COUNT);
  const img = new Array(LM_COUNT);
  for (let i = 0; i < LM_COUNT; i++) {
    const isArm = ARM_LANDMARKS.includes(i);
    const v = isArm ? 0.95 * (1 - blurK) + 0.1 * blurK : 0.95;
    const n = noise * (isArm ? 1 + 4 * blurK : 1);
    const w = P[i];
    const depth = CAM.dist - w[2];
    let ix = 0.5 + (CAM.fx * w[0]) / depth;
    let iy = 0.5 - (CAM.fy * (w[1] - CAM.height)) / depth;
    let p = sub(w, root);
    if (n > 0) {
      // A single camera sees sideways and up-down well and depth badly.
      p = [p[0] + rng.normal(0, n), p[1] + rng.normal(0, n), p[2] + rng.normal(0, 3 * n)];
      ix += rng.normal(0, n / 3); iy += rng.normal(0, n / 3);
    }
    lm[i] = [r4(p[0]), r4(p[1]), r4(p[2]), r4(v)];
    img[i] = [r4(ix), r4(iy)];
  }
  return { t: Math.round(t * 1000) / 1000, lm, img };
}

// The frames of one swing. startT is the moment the backswing starts (host ms).
// Spec options first. Extra options: addressMs of still address before startT, blur lowers arm
// visibility through impact like a real camera, noise (metres) and seed add tracking noise.
export function syntheticSwingFrames({ handed = 'R', startT = 0, backswingMs = 750, downswingMs = 250, followMs = 500, fps = 30,
  addressMs = 0, blur = true, noise = 0, seed = 1 } = {}) {
  const hs = handed === 'L' ? -1 : 1;
  const timing = { backswingMs: Math.max(1, backswingMs), downswingMs: Math.max(1, downswingMs), followMs: Math.max(1, followMs) };
  const rng = createRng(seed);
  const step = 1000 / fps;
  const total = addressMs + timing.backswingMs + timing.downswingMs + timing.followMs;
  const count = Math.floor(total / step + 1e-6) + 1;
  const frames = [];
  for (let i = 0; i < count; i++) {
    const tau = -addressMs + i * step;
    frames.push(toFrame(startT + tau, swingState(tau, timing), hs, { blur, noise, rng }));
  }
  return frames;
}

// One still frame at address. Used by the synthetic capture source between swings.
export function syntheticAddressFrame({ handed = 'R', t = 0 } = {}) {
  const hs = handed === 'L' ? -1 : 1;
  return toFrame(t, swingState(0, { backswingMs: 1, downswingMs: 1, followMs: 1 }), hs, { blur: false, noise: 0, rng: null });
}

// What computeBodyMetrics should report for a clean synthetic swing. For tests.
// Turns are measured the same way as in metrics.js: the level direction of the hip and shoulder lines.
export function syntheticSwingTruth() {
  const level = (deg, spine) => Math.atan2(Math.sin(deg * DEG) * Math.cos(spine * DEG), Math.cos(deg * DEG)) * RAD;
  const S = SWING;
  const headAt = (st) => { const b = buildBody(st, 1); return b.P[LM.NOSE]; };
  const t = { backswingMs: 750, downswingMs: 250, followMs: 500 };
  const h0 = headAt(swingState(0, t)), h1 = headAt(swingState(999.9, t));
  return {
    hipTurnDeg: S.hipTop,
    shoulderTurnDeg: level(S.shoulderTop, S.spineAddress),
    xFactorDeg: level(S.shoulderTop, S.spineAddress) - S.hipTop,
    hipAtImpactDeg: S.hipImpact,
    shoulderAtImpactDeg: level(S.shoulderImpact, S.spineAddress),
    spineTiltDeg: S.spineAddress,
    swayM: S.swayTop,
    headMoveM: Math.hypot(h1[0] - h0[0], h1[1] - h0[1]),
  };
}
