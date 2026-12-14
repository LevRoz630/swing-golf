// Owner: body-capture. Pure.
// Body numbers for one swing from a face-on camera recording.
//
// What one camera can and cannot see:
// - Sideways and up-down positions are measured well. Depth is a guess by the pose model.
// - Hip and shoulder turn need depth. Small turns use the measured depth of the left and right
//   landmarks. Large turns use how much the line has narrowed in the picture (its length is
//   fixed, so a narrow line is a turned line) and take only the direction from depth.
// - The pose model puts the origin at the hips, so sway and head move come from the image
//   coordinates, scaled to metres with the body's own width and height.
// - Spine tilt at address is depth only. It is reported but it is the weakest number.
// `confidence` drops with low visibility, missing frames near the top and impact, and when the
// two turn estimates disagree.

import { LM, RAD, clamp, smoothstep, median, medianFilter, interpAt } from './landmarks.js';

const CORE = [LM.L_SHOULDER, LM.R_SHOULDER, LM.L_HIP, LM.R_HIP];
const MIN_VIS = 0.5;
const ADDRESS_BEFORE_MS = 300;
const ADDRESS_AFTER_MS = 150;
const TOP_SEARCH_MS = 150;
const MIN_FRAMES = 6;
const IMPACT_FIT_MS = 90;

function emptyMetrics(reason, frames = 0) {
  return {
    valid: false, reason,
    hipTurnDeg: 0, shoulderTurnDeg: 0, xFactorDeg: 0, hipAtImpactDeg: 0, shoulderAtImpactDeg: 0,
    spineTiltDeg: 0, swayM: 0, headMoveM: 0, confidence: 0, frames,
    series: { t: [], hipDeg: [], shoulderDeg: [] },
    estimated: { spineTilt: false, sway: false, headMove: false },
    topT: null, syncMs: 0,
  };
}

const coreVis = (f) => Math.min(...CORE.map((i) => (f.lm[i] ? f.lm[i][3] : 0)));
const r1 = (v) => Math.round(v * 10) / 10;
const r3 = (v) => Math.round(v * 1000) / 1000;

// Level direction of the line from the right landmark to the left one, in degrees.
// 0 = square to the camera, + = the player's left side is nearer the camera.
// Returns the fused angle plus the depth-only and width-only versions.
function lineAngles(f, iL, iR, length0) {
  const L = f.lm[iL], R = f.lm[iR];
  const dx = L[0] - R[0], dy = L[1] - R[1], dz = L[2] - R[2];
  const level = Math.sqrt(Math.max(length0 * length0 - dy * dy, 1e-6));
  const c = clamp(dx / level, -1, 1);
  const sWidth = Math.sqrt(1 - c * c);
  const sDepth = clamp(Math.abs(dz) / level, 0, 1);
  const k = smoothstep(0.35, 0.65, sWidth);
  const sign = dz < 0 ? -1 : 1;
  return {
    fused: Math.atan2(sign * ((1 - k) * sDepth + k * sWidth), c) * RAD,
    depth: Math.atan2(dz, dx) * RAD,
    width: sign * Math.acos(c) * RAD,
  };
}

function unwrap(deg) {
  const out = deg.slice();
  for (let i = 1; i < out.length; i++) {
    while (out[i] - out[i - 1] > 180) out[i] -= 360;
    while (out[i] - out[i - 1] < -180) out[i] += 360;
  }
  return out;
}

export function computeBodyMetrics(recording, { addressT, topT, impactT, handed = 'R' } = {}) {
  const all = recording && Array.isArray(recording.frames) ? recording.frames : [];
  if (!all.length) return emptyMetrics('no_frames');
  if (![addressT, topT, impactT].every(Number.isFinite) || !(impactT > addressT)) return emptyMetrics('too_few_frames');
  const hs = handed === 'L' ? -1 : 1;

  const inSwing = all.filter((f) => f && f.lm && f.lm.length >= 33 && f.t >= addressT - ADDRESS_BEFORE_MS - 50 && f.t <= impactT + 200);
  if (!inSwing.length) return emptyMetrics('no_frames');
  const good = inSwing.filter((f) => coreVis(f) >= MIN_VIS);
  if (inSwing.length < MIN_FRAMES) return emptyMetrics('too_few_frames', good.length);
  if (good.length < MIN_FRAMES) return emptyMetrics('low_visibility', good.length);

  // Address reference: the still frames round addressT. Fall back to the first good frames.
  let addr = good.filter((f) => f.t >= addressT - ADDRESS_BEFORE_MS && f.t <= addressT + ADDRESS_AFTER_MS);
  const addressSeen = addr.length >= 2;
  if (!addressSeen) addr = good.slice(0, 3);
  if (!good.some((f) => Math.abs(f.t - topT) <= 250)) return emptyMetrics('too_few_frames', good.length);

  const seg = (f, a, b) => Math.hypot(f.lm[a][0] - f.lm[b][0], f.lm[a][1] - f.lm[b][1], f.lm[a][2] - f.lm[b][2]);
  const shLen = median(addr.map((f) => seg(f, LM.L_SHOULDER, LM.R_SHOULDER)));
  const hipLen = median(addr.map((f) => seg(f, LM.L_HIP, LM.R_HIP)));
  if (!(shLen > 0.05) || !(hipLen > 0.03)) return emptyMetrics('low_visibility', good.length);

  const t = good.map((f) => f.t);
  const shRaw = good.map((f) => lineAngles(f, LM.L_SHOULDER, LM.R_SHOULDER, shLen));
  const hipRaw = good.map((f) => lineAngles(f, LM.L_HIP, LM.R_HIP, hipLen));
  const isAddr = new Set(addr);
  const series = (raw, key) => {
    const a = unwrap(raw.map((r) => r[key]));
    const ref = median(a.filter((_, i) => isAddr.has(good[i])));
    const rel = a.map((v) => hs * (v - ref));
    const filt = medianFilter(rel, 5);
    // Frame to frame jitter: how far single frames sit from the filtered line.
    const jitter = Math.sqrt(rel.reduce((sum, v, i) => sum + (v - filt[i]) ** 2, 0) / rel.length);
    return { filt, jitter };
  };
  const shSeries = series(shRaw, 'fused'), hipSeries = series(hipRaw, 'fused');
  const shoulderDeg = shSeries.filt, hipDeg = hipSeries.filt;
  // The lines turn fast through impact, so read the impact value off a straight line fitted to
  // the frames just round it. That averages the depth noise without flattening the motion.
  const atImpact = (v) => {
    const idx = [];
    for (let i = 0; i < t.length; i++) if (Math.abs(t[i] - impactT) <= IMPACT_FIT_MS) idx.push(i);
    if (idx.length < 4 || t[idx[0]] > impactT || t[idx[idx.length - 1]] < impactT) return interpAt(t, v, impactT);
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const i of idx) { const x = t[i] - impactT; sx += x; sy += v[i]; sxx += x * x; sxy += x * v[i]; }
    const n = idx.length, den = n * sxx - sx * sx;
    return den > 1e-6 ? (sy * sxx - sx * sxy) / den : sy / n;
  };

  // Top of the backswing for the body: the largest shoulder turn close to the phone's top.
  // The camera and phone clocks can be a few frames apart, so search a small window.
  let iTop = -1;
  for (let i = 0; i < t.length; i++) {
    if (Math.abs(t[i] - topT) > TOP_SEARCH_MS) continue;
    if (iTop < 0 || shoulderDeg[i] > shoulderDeg[iTop]) iTop = i;
  }
  const bodyTopT = iTop >= 0 ? t[iTop] : topT;
  const shoulderTurn = iTop >= 0 ? shoulderDeg[iTop] : interpAt(t, shoulderDeg, topT);
  const hipTurn = iTop >= 0 ? hipDeg[iTop] : interpAt(t, hipDeg, topT);
  const shoulderImpact = atImpact(shoulderDeg);
  const hipImpact = atImpact(hipDeg);

  // Spine tilt at address, from depth.
  const tilt = median(addr.map((f) => {
    const dy = (f.lm[LM.L_SHOULDER][1] + f.lm[LM.R_SHOULDER][1] - f.lm[LM.L_HIP][1] - f.lm[LM.R_HIP][1]) / 2;
    const dz = (f.lm[LM.L_SHOULDER][2] + f.lm[LM.R_SHOULDER][2] - f.lm[LM.L_HIP][2] - f.lm[LM.R_HIP][2]) / 2;
    return Math.atan2(dz, dy) * RAD;
  }));

  // Sway and head move from the image, in metres.
  let swayM = 0, headMoveM = 0, swayOk = false, headOk = false;
  const withImg = good.filter((f) => f.img && f.img.length >= 33);
  const addrImg = addr.filter((f) => f.img && f.img.length >= 33);
  if (addrImg.length && withImg.length >= MIN_FRAMES) {
    const ix = (f, i) => f.img[i][0], iy = (f, i) => f.img[i][1];
    const scaleX = median(addrImg.map((f) =>
      (Math.abs(f.lm[LM.L_SHOULDER][0] - f.lm[LM.R_SHOULDER][0]) + Math.abs(f.lm[LM.L_HIP][0] - f.lm[LM.R_HIP][0])) /
      (Math.abs(ix(f, LM.L_SHOULDER) - ix(f, LM.R_SHOULDER)) + Math.abs(ix(f, LM.L_HIP) - ix(f, LM.R_HIP)))));
    const scaleY = median(addrImg.map((f) =>
      Math.abs(f.lm[LM.L_SHOULDER][1] + f.lm[LM.R_SHOULDER][1] - f.lm[LM.L_HIP][1] - f.lm[LM.R_HIP][1]) /
      Math.abs(iy(f, LM.L_SHOULDER) + iy(f, LM.R_SHOULDER) - iy(f, LM.L_HIP) - iy(f, LM.R_HIP))));
    if (scaleX > 0.3 && scaleX < 20 && scaleY > 0.3 && scaleY < 20) {
      const hipX = (f) => (ix(f, LM.L_HIP) + ix(f, LM.R_HIP)) / 2;
      const hipX0 = median(addrImg.map(hipX));
      const back = withImg.filter((f) => f.t >= addressT - ADDRESS_BEFORE_MS && f.t <= bodyTopT + 40);
      // + = away from the target. The target is +X for a right hander.
      const sway = medianFilter(back.map((f) => -hs * (hipX(f) - hipX0) * scaleX), 5);
      for (const v of sway) if (Math.abs(v) > Math.abs(swayM)) swayM = v;
      swayOk = back.length >= 3;

      const headSeen = (f) => f.lm[LM.NOSE][3] >= MIN_VIS;
      const head0 = addrImg.filter(headSeen);
      const toImpact = withImg.filter((f) => headSeen(f) && f.t >= addressT - ADDRESS_BEFORE_MS && f.t <= impactT + 30);
      if (head0.length && toImpact.length >= 3) {
        const x0 = median(head0.map((f) => ix(f, LM.NOSE))), y0 = median(head0.map((f) => iy(f, LM.NOSE)));
        const mx = medianFilter(toImpact.map((f) => (ix(f, LM.NOSE) - x0) * scaleX), 5);
        const my = medianFilter(toImpact.map((f) => (iy(f, LM.NOSE) - y0) * scaleY), 5);
        for (let i = 0; i < mx.length; i++) headMoveM = Math.max(headMoveM, Math.hypot(mx[i], my[i]));
        headOk = true;
      }
    }
  }

  // Confidence.
  const span = inSwing.filter((f) => f.t >= addressT - ADDRESS_BEFORE_MS && f.t <= impactT);
  const cVis = span.length ? span.reduce((s, f) => s + coreVis(f), 0) / span.length : 0;
  const goodSpan = good.filter((f) => f.t >= addressT - ADDRESS_BEFORE_MS && f.t <= impactT).length;
  const cCover = clamp(goodSpan / (((impactT - addressT + ADDRESS_BEFORE_MS) / 1000) * 20), 0, 1);   // 20 good frames a second is full cover
  const near = (T, ms) => t.some((x) => Math.abs(x - T) <= ms);
  const cTop = near(topT, 80) ? 1 : 0.6;
  const cImpact = t.some((x) => x <= impactT && impactT - x <= 100) && t.some((x) => x >= impactT && x - impactT <= 100) ? 1 : 0.7;
  let cAgree = 1;
  if (iTop >= 0) {
    const ref = (key) => median(unwrap(shRaw.map((r) => r[key])).filter((_, i) => isAddr.has(good[i])));
    const depthTop = hs * (unwrap(shRaw.map((r) => r.depth))[iTop] - ref('depth'));
    const widthTop = hs * (unwrap(shRaw.map((r) => r.width))[iTop] - ref('width'));
    // Only a clear turn can be cross-checked: near zero the width estimate is all noise.
    if (Math.abs(widthTop) > 30) cAgree = clamp(1 - (Math.abs(depthTop - widthTop) - 15) / 45, 0.4, 1);
  }
  // Jittery turn lines mean the depth guess is unsteady. 3 degrees is clean, 15 is poor.
  const cSteady = clamp(1 - (Math.max(shSeries.jitter, hipSeries.jitter) - 3) / 12, 0.3, 1);
  const confidence = clamp(cVis * cCover * cTop * cImpact * cAgree * cSteady * (addressSeen ? 1 : 0.7), 0, 1);

  return {
    valid: true, reason: null,
    hipTurnDeg: r1(hipTurn),
    shoulderTurnDeg: r1(shoulderTurn),
    xFactorDeg: r1(shoulderTurn - hipTurn),
    hipAtImpactDeg: r1(hipImpact),
    shoulderAtImpactDeg: r1(shoulderImpact),
    spineTiltDeg: r1(clamp(tilt, 0, 70)),
    swayM: r3(swayM),
    headMoveM: r3(headMoveM),
    confidence: Math.round(confidence * 100) / 100,
    frames: good.length,
    series: { t, hipDeg: hipDeg.map(r1), shoulderDeg: shoulderDeg.map(r1) },
    // Extra to the spec: which of the weaker numbers could be measured, and the body's own top time.
    estimated: { spineTilt: addressSeen, sway: swayOk, headMove: headOk },
    topT: bodyTopT,
    syncMs: Math.round(bodyTopT - topT),     // body top minus phone top. A steady large value means the two clocks are off
  };
}
