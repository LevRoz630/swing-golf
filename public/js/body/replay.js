// Owner: body-capture. Private helper for figure.js. Pure (no three), so Node tests can check it.
// Turns a PoseRecording into a clean track for the 3D figure:
//   1. drop landmarks the tracker could not see, and single frame spikes
//   2. fill short gaps (hands lost to motion blur round impact) with a curved path
//   3. smooth in time with no lag (the whole recording is known)
//   4. rebuild the body with fixed bone lengths, feet planted on the ground
//   5. work out the club direction, from the phone when a club track is given, else from the arms

import { LM, LM_COUNT, ARM_LANDMARKS, DEG, add, sub, mul, dot, len, norm, mid, clamp, lerp, smoothstep, median, interpAt } from './landmarks.js';

export const SHOW_VIS = 0.3;            // under this a landmark is not drawn
const MAX_GAP_MS = 450;                 // longer gaps stay hidden
const EDGE_HOLD_MS = 200;
const ANKLE_HEIGHT = 0.08;
const HIP_HEIGHT = 0.92;

// Where the ball is for a figure standing at the origin, feet on y = 0. placeAtBall uses this.
export const BALL_LOCAL = Object.freeze([0, 0, 0.78]);

const DEFAULT_LENGTHS = Object.freeze({ hipHalf: 0.13, shHalf: 0.19, torso: 0.50, neck: 0.21, upper: 0.29, fore: 0.26, thigh: 0.44, shin: 0.43 });
const DEFAULT_CLUB_DIR = norm([0, -0.85, 0.53]);
const DEFAULT_CLUB_LEN = 0.98;

const pt = (p, i) => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];

// ---- 1 to 3: clean landmark tracks -------------------------------------------------------

function cleanTracks(frames) {
  const n = frames.length;
  const t = frames.map((f) => f.t);
  const P = Array.from({ length: LM_COUNT }, () => new Float64Array(n * 3));
  const ok = Array.from({ length: LM_COUNT }, () => new Uint8Array(n));   // 0 hidden, 1 seen, 2 filled
  let filled = 0;

  const load = (j) => {
    const p = P[j], o = ok[j];
    for (let i = 0; i < n; i++) {
      const l = frames[i].lm[j];
      p[i * 3] = l[0]; p[i * 3 + 1] = l[1]; p[i * 3 + 2] = l[2];
      o[i] = l[3] >= SHOW_VIS && Number.isFinite(l[0] + l[1] + l[2]) ? 1 : 0;
    }
    // Spikes: one frame that jumps away and comes straight back.
    for (let i = 1; i < n - 1; i++) {
      if (!(o[i - 1] && o[i] && o[i + 1])) continue;
      const a = pt(p, i - 1), b = pt(p, i), c = pt(p, i + 1);
      const off = len(sub(b, mid(a, c)));
      if (off > 0.25 && off > 1.5 * len(sub(c, a))) o[i] = 0;
    }
  };

  // Cubic step from 0 to 1 with given end slopes, kept between 0 and 1.
  const ease = (s, m0, m1) => clamp((s * s * s - 2 * s * s + s) * m0 + (-2 * s * s * s + 3 * s * s) + (s * s * s - s * s) * m1, 0, 1);

  // Fill the gap between seen frames a and b for landmark j along a straight-ish curve.
  const fillCurve = (j, a, b) => {
    const p = P[j], o = ok[j];
    const T = t[b] - t[a];
    const p0 = pt(p, a), p1 = pt(p, b);
    const vel = (i0, i1) => (i0 >= 0 && i1 < n && o[i0] === 1 && o[i1] === 1 && t[i1] - t[i0] > 0 && t[i1] - t[i0] < 120
      ? mul(sub(pt(p, i1), pt(p, i0)), T / (t[i1] - t[i0])) : null);
    const chord = sub(p1, p0);
    const limit = (m) => { const l = len(m), max = 2.5 * len(chord) + 0.1; return l > max ? mul(m, max / l) : m; };
    const m0 = limit(vel(a - 1, a) || chord), m1 = limit(vel(b, b + 1) || chord);
    for (let k = a + 1; k < b; k++) {
      const s = (t[k] - t[a]) / T, s2 = s * s, s3 = s2 * s;
      const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s, h01 = -2 * s3 + 3 * s2, h11 = s3 - s2;
      for (let d = 0; d < 3; d++) p[k * 3 + d] = h00 * p0[d] + h10 * m0[d] + h01 * p1[d] + h11 * m1[d];
    }
  };

  // Arms swing round the chest, so a gap in an arm landmark is filled along an arc about the
  // middle of the shoulders, not along a straight line that would cut through the body.
  // centre(i) → shoulder middle at frame i, or null. Returns false when the arc cannot be built.
  const fillArc = (j, a, b, centre) => {
    const p = P[j], o = ok[j];
    for (let k = a; k <= b; k++) if (!centre(k)) return false;
    const rel = (i) => sub(pt(p, i), centre(i));
    const v0 = rel(a), v1 = rel(b);
    const r0 = len(v0), r1 = len(v1);
    if (r0 < 0.05 || r1 < 0.05) return false;
    const u0 = mul(v0, 1 / r0), u1 = mul(v1, 1 / r1);
    const total = Math.acos(clamp(dot(u0, u1), -1, 1));
    if (total < 0.2) return false;                         // nearly no turn: the plain curve is fine
    // The plane of the arc. Through impact the hands pass under the chest, so if the short way
    // round goes over the top, take the long way.
    let w = sub(u1, mul(u0, dot(u0, u1)));
    if (len(w) < 1e-6) return false;
    w = norm(w);
    let sweep = total;
    const midDir = add(mul(u0, Math.cos(total / 2)), mul(w, Math.sin(total / 2)));
    if (midDir[1] > 0.5 && u0[1] < 0.3 && u1[1] < 0.3) { w = mul(w, -1); sweep = 2 * Math.PI - total; }
    const T = t[b] - t[a];
    const rate = (i0, i1) => {
      if (!(i0 >= 0 && i1 < n && o[i0] === 1 && o[i1] === 1 && centre(i0) && centre(i1))) return null;
      const dt = t[i1] - t[i0];
      if (!(dt > 0 && dt < 120)) return null;
      return Math.acos(clamp(dot(norm(rel(i0)), norm(rel(i1))), -1, 1)) / dt;
    };
    const w0 = rate(a - 1, a), w1 = rate(b, b + 1);
    const m0 = w0 === null ? 1 : clamp((w0 * T) / sweep, 0, 3), m1 = w1 === null ? 1 : clamp((w1 * T) / sweep, 0, 3);
    for (let k = a + 1; k < b; k++) {
      const s = (t[k] - t[a]) / T;
      const f = ease(s, m0, m1);
      const ang = sweep * f, r = lerp(r0, r1, f), c = centre(k);
      for (let d = 0; d < 3; d++) p[k * 3 + d] = c[d] + r * (u0[d] * Math.cos(ang) + w[d] * Math.sin(ang));
    }
    return true;
  };

  const fillGaps = (j, centre) => {
    const p = P[j], o = ok[j];
    let i = 0;
    while (i < n) {
      if (o[i]) { i++; continue; }
      let b = i;
      while (b < n && !o[b]) b++;
      const a = i - 1;                       // last seen before the gap, b = first seen after
      if (a >= 0 && b < n && t[b] - t[a] <= MAX_GAP_MS) {
        if (!(centre && fillArc(j, a, b, centre))) fillCurve(j, a, b);
        for (let k = i; k < b; k++) { o[k] = 2; filled++; }
      } else if (a < 0 && b < n) {
        for (let k = i; k < b; k++) if (t[b] - t[k] <= EDGE_HOLD_MS) { p.set(pt(p, b), k * 3); o[k] = 2; }
      } else if (a >= 0 && b >= n) {
        for (let k = i; k < n; k++) if (t[k] - t[a] <= EDGE_HOLD_MS) { p.set(pt(p, a), k * 3); o[k] = 2; }
      }
      i = b;
    }
  };

  // Zero lag smoothing. Arms move fast, so they get a narrow window.
  const smooth = (j) => {
    const p = P[j], o = ok[j];
    const sigma = ARM_LANDMARKS.includes(j) ? 18 : 45;
    const src = Float64Array.from(p);
    for (let i = 0; i < n; i++) {
      if (!o[i]) continue;
      let w = 0, x = 0, y = 0, z = 0;
      for (let k = i; k >= 0 && t[i] - t[k] <= 3 * sigma && o[k]; k--) {
        const g = Math.exp(-0.5 * ((t[i] - t[k]) / sigma) ** 2);
        w += g; x += g * src[k * 3]; y += g * src[k * 3 + 1]; z += g * src[k * 3 + 2];
      }
      for (let k = i + 1; k < n && t[k] - t[i] <= 3 * sigma && o[k]; k++) {
        const g = Math.exp(-0.5 * ((t[k] - t[i]) / sigma) ** 2);
        w += g; x += g * src[k * 3]; y += g * src[k * 3 + 1]; z += g * src[k * 3 + 2];
      }
      p[i * 3] = x / w; p[i * 3 + 1] = y / w; p[i * 3 + 2] = z / w;
    }
  };

  const arms = (j) => ARM_LANDMARKS.includes(j);
  for (let j = 0; j < LM_COUNT; j++) load(j);
  for (let j = 0; j < LM_COUNT; j++) if (!arms(j)) fillGaps(j, null);
  const centre = (i) => (ok[11][i] && ok[12][i] ? mid(pt(P[11], i), pt(P[12], i)) : null);
  for (let j = 0; j < LM_COUNT; j++) if (arms(j)) fillGaps(j, centre);
  for (let j = 0; j < LM_COUNT; j++) smooth(j);
  return { t, P, ok, filled };
}

// ---- 4: body with fixed bone lengths --------------------------------------------------------

export function measureLengths(frames) {
  const dist = (f, a, b) => (f.lm[a][3] >= 0.5 && f.lm[b][3] >= 0.5
    ? Math.hypot(f.lm[a][0] - f.lm[b][0], f.lm[a][1] - f.lm[b][1], f.lm[a][2] - f.lm[b][2]) : NaN);
  const med = (fn) => median(frames.map(fn));
  const pick = (v, def, scale = 1) => (Number.isFinite(v) ? clamp(v * scale, def * 0.65, def * 1.5) : def);
  const both = (a1, b1, a2, b2) => med((f) => { const x = dist(f, a1, b1), y = dist(f, a2, b2); return Number.isFinite(x) && Number.isFinite(y) ? (x + y) / 2 : (Number.isFinite(x) ? x : y); });
  const D = DEFAULT_LENGTHS;
  const torso = med((f) => (f.lm[11][3] >= 0.5 && f.lm[12][3] >= 0.5 && f.lm[23][3] >= 0.5 && f.lm[24][3] >= 0.5
    ? len(sub(mid(f.lm[11], f.lm[12]), mid(f.lm[23], f.lm[24]))) : NaN));
  const neck = med((f) => (f.lm[7][3] >= 0.5 && f.lm[8][3] >= 0.5 && f.lm[11][3] >= 0.5 && f.lm[12][3] >= 0.5
    ? len(sub(mid(f.lm[7], f.lm[8]), mid(f.lm[11], f.lm[12]))) : NaN));
  return {
    hipHalf: pick(med((f) => dist(f, 23, 24)), D.hipHalf, 0.5),
    shHalf: pick(med((f) => dist(f, 11, 12)), D.shHalf, 0.5),
    torso: pick(torso, D.torso), neck: pick(neck, D.neck),
    upper: pick(both(11, 13, 12, 14), D.upper), fore: pick(both(13, 15, 14, 16), D.fore),
    thigh: pick(both(23, 25, 24, 26), D.thigh), shin: pick(both(25, 27, 26, 28), D.shin),
  };
}

// p: 99 numbers (33 landmarks, hip centred figure space). ok: 33 flags.
// → joints in the same space with fixed bone lengths, or null when the torso is not seen.
export function solvePose(p, ok, L = DEFAULT_LENGTHS) {
  const has = (i) => ok[i] > 0;
  if (!(has(11) && has(12) && has(23) && has(24))) return null;
  const g = (i) => pt(p, i);
  const hipC = mid(g(23), g(24)), shC = mid(g(11), g(12));
  const hipDir = norm(sub(g(23), g(24)), [1, 0, 0]);
  const shDir = norm(sub(g(11), g(12)), [1, 0, 0]);
  const spine = norm(sub(shC, hipC));
  const chest = add(hipC, mul(spine, L.torso));
  const J = {
    hipC, chest, spine, hipDir, shDir,
    hipL: add(hipC, mul(hipDir, L.hipHalf)), hipR: sub(hipC, mul(hipDir, L.hipHalf)),
    shL: add(chest, mul(shDir, L.shHalf)), shR: sub(chest, mul(shDir, L.shHalf)),
    armL: false, armR: false, legL: false, legR: false, headOk: false,
  };
  const chain = (root, i0, i1, i2, l1, l2) => {
    if (!(has(i1) && has(i2))) return null;
    const a = add(root, mul(norm(sub(g(i1), g(i0)), [0, -1, 0]), l1));
    return [a, add(a, mul(norm(sub(g(i2), g(i1)), [0, -1, 0]), l2))];
  };
  const aL = chain(J.shL, 11, 13, 15, L.upper, L.fore);
  if (aL) { [J.elL, J.wrL] = aL; J.armL = true; }
  const aR = chain(J.shR, 12, 14, 16, L.upper, L.fore);
  if (aR) { [J.elR, J.wrR] = aR; J.armR = true; }
  const lL = chain(J.hipL, 23, 25, 27, L.thigh, L.shin);
  if (lL) { [J.knL, J.anL] = lL; J.legL = true; }
  const lR = chain(J.hipR, 24, 26, 28, L.thigh, L.shin);
  if (lR) { [J.knR, J.anR] = lR; J.legR = true; }
  const foot = (ankle, iAnkle, iHeel, iToe, sx) => {
    const rel = (i, def) => {
      if (!has(i)) return def;
      const v = sub(g(i), g(iAnkle)), l = len(v);
      return l > 0.04 && l < 0.3 ? v : def;
    };
    return [add(ankle, rel(iHeel, [0, -0.05, -0.06])), add(ankle, rel(iToe, [sx * 0.04, -0.07, 0.17]))];
  };
  if (J.legL) [J.heelL, J.toeL] = foot(J.anL, 27, 29, 31, 1);
  if (J.legR) [J.heelR, J.toeR] = foot(J.anR, 28, 30, 32, -1);

  const ears = has(7) && has(8) ? mid(g(7), g(8)) : null;
  const headRaw = ears || (has(0) ? g(0) : null);
  if (headRaw) {
    J.head = add(chest, mul(norm(sub(headRaw, shC)), L.neck));
    J.face = ears && has(0) ? norm(sub(g(0), ears), [0, 0, 1]) : [0, 0, 1];
    J.headOk = true;
  }
  J.grip = J.armL && J.armR ? mid(J.wrL, J.wrR) : J.armL ? J.wrL : J.armR ? J.wrR : null;
  return J;
}

// Offset that puts the feet on y = 0 with the origin between them.
function anchorOf(J) {
  if (J.legL && J.legR) return [-(J.anL[0] + J.anR[0]) / 2, ANKLE_HEIGHT - Math.min(J.anL[1], J.anR[1]), -(J.anL[2] + J.anR[2]) / 2];
  const one = J.legL ? J.anL : J.legR ? J.anR : null;
  return [-J.hipC[0], one ? ANKLE_HEIGHT - one[1] : HIP_HEIGHT - J.hipC[1], -J.hipC[2]];
}

const POINTS = ['hipC', 'chest', 'hipL', 'hipR', 'shL', 'shR', 'elL', 'elR', 'wrL', 'wrR', 'knL', 'knR', 'anL', 'anR', 'heelL', 'heelR', 'toeL', 'toeR', 'head', 'grip'];
function shift(J, off) {
  for (const k of POINTS) if (J[k]) J[k] = add(J[k], off);
  return J;
}

// ---- 5: club ----------------------------------------------------------------------------------

// Angle of the hands round the swing arc. 0 = address, + = backswing side.
function armAngle(J, e1, e2) {
  const a = sub(J.grip, J.chest);
  return Math.atan2(dot(a, e2), dot(a, e1));
}

// Club direction from the arm angle alone: the wrists hinge as the hands rise, the club passes
// the hands again at impact, and hinges the other way in the follow-through.
function clubFromArm(theta, e1, e2) {
  const d = theta / DEG;
  const hinge = d >= 0 ? 90 * smoothstep(20, 110, d) : -90 * smoothstep(30, 120, -d);
  const a = (d + hinge) * DEG;
  return norm(add(mul(e1, Math.cos(a)), mul(e2, Math.sin(a))));
}

function clubAxes(clubDir0, hs) {
  const e1 = clubDir0;
  const away = [-hs, 0, 0];
  const e2 = norm(sub(away, mul(e1, dot(away, e1))), away);
  return { e1, e2 };
}

function trackDirAt(track, t) {
  const n = track.t.length;
  if (t <= track.t[0]) return track.dir[0];
  if (t >= track.t[n - 1]) return track.dir[n - 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (track.t[m] <= t) lo = m; else hi = m; }
  const k = (t - track.t[lo]) / Math.max(1e-6, track.t[hi] - track.t[lo]);
  const a = track.dir[lo], b = track.dir[hi];
  return norm([lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)], a);
}

// ---- public -------------------------------------------------------------------------------

// True when a recording has enough of a body in it to be worth replaying.
export function usableRecording(recording) {
  const frames = recording && Array.isArray(recording.frames) ? recording.frames : [];
  const seen = frames.filter((f) => f && f.lm && f.lm.length >= LM_COUNT && [11, 12, 23, 24].every((i) => f.lm[i][3] >= SHOW_VIS));
  return seen.length >= 6 && seen.length >= frames.length * 0.4;
}

// → replay: { ok, t0, t1, durationMs, frameCount, filled, lengths, clubLen, clubSource, sample(tMs) → pose | null }
// pose: joints in figure space with the feet on y = 0 (see solvePose), plus
//   club: { grip: [x, y, z], dir: [x, y, z], len } | null
// club (optional): a track from clubTrackFromSamples.
export function prepareReplay(recording, { handed = 'R', club = null } = {}) {
  const hs = handed === 'L' ? -1 : 1;
  let frames = (recording && Array.isArray(recording.frames) ? recording.frames : [])
    .filter((f) => f && Number.isFinite(f.t) && f.lm && f.lm.length >= LM_COUNT);
  frames = frames.filter((f, i) => i === 0 || f.t > frames[i - 1].t);
  if (frames.length < 2) return { ok: false };

  const lengths = measureLengths(frames);
  const { t, P, ok, filled } = cleanTracks(frames);
  const n = t.length;
  const rowP = (i) => { const p = new Float64Array(LM_COUNT * 3); for (let j = 0; j < LM_COUNT; j++) p.set(P[j].subarray(i * 3, i * 3 + 3), j * 3); return p; };
  const rowOk = (i) => { const o = new Uint8Array(LM_COUNT); for (let j = 0; j < LM_COUNT; j++) o[j] = ok[j][i]; return o; };
  const rows = t.map((_, i) => ({ p: rowP(i), ok: rowOk(i) }));

  // Feet anchor per frame, then smoothed hard so the feet stay planted.
  const raw = rows.map((r) => { const J = solvePose(r.p, r.ok, lengths); return J ? { J, off: anchorOf(J) } : null; });
  const seenIdx = raw.map((r, i) => (r ? i : -1)).filter((i) => i >= 0);
  if (!seenIdx.length) return { ok: false };
  const offs = raw.map((r, i) => {
    if (!r) return null;
    let w = 0; const acc = [0, 0, 0];
    for (const k of seenIdx) {
      const dt = t[k] - t[i];
      if (Math.abs(dt) > 360) continue;
      const g = Math.exp(-0.5 * (dt / 120) ** 2);
      w += g; for (let d = 0; d < 3; d++) acc[d] += g * raw[k].off[d];
    }
    // Height comes from the address so the body does not bob with ankle noise.
    return [acc[0] / w, acc[1] / w, acc[2] / w];
  });

  // Address: the first quarter second. It sets the club length and the plane the club swings in.
  const addrGrips = seenIdx.filter((i) => t[i] - t[0] <= 250 && raw[i].J.grip).map((i) => add(raw[i].J.grip, offs[i]));
  let clubDir0 = DEFAULT_CLUB_DIR, clubLen = DEFAULT_CLUB_LEN;
  if (addrGrips.length) {
    const grip0 = [0, 1, 2].map((d) => median(addrGrips.map((g) => g[d])));
    const toBall = sub(BALL_LOCAL, grip0);
    const dir = norm(toBall);
    if (dir[1] < -0.5 && dir[2] > 0.05) { clubDir0 = dir; clubLen = clamp(len(toBall), 0.8, 1.15); }
  }
  const { e1, e2 } = clubAxes(clubDir0, hs);

  // Arm angle per frame, unwrapped so the club does not flip at the top.
  const thetaT = [], thetaV = [];
  let prev = null;
  for (const i of seenIdx) {
    const J = raw[i].J;
    if (!J.grip) continue;
    let th = armAngle(shift({ grip: J.grip, chest: J.chest }, offs[i]), e1, e2);
    if (prev !== null) { while (th - prev > Math.PI) th -= 2 * Math.PI; while (th - prev < -Math.PI) th += 2 * Math.PI; }
    prev = th; thetaT.push(t[i]); thetaV.push(th);
  }

  const track = club && Array.isArray(club.t) && club.t.length >= 2 && Array.isArray(club.dir) && club.dir.length === club.t.length ? club : null;
  const t0 = t[0], t1 = t[n - 1];

  let cursor = 0;
  function sample(tMs) {
    const tt = clamp(tMs, t0, t1);
    if (t[cursor] > tt) cursor = 0;
    while (cursor < n - 2 && t[cursor + 1] <= tt) cursor++;
    const i0 = cursor, i1 = Math.min(n - 1, cursor + 1);
    const k = i1 > i0 ? clamp((tt - t[i0]) / (t[i1] - t[i0]), 0, 1) : 0;
    const a = rows[i0], b = rows[i1];
    const p = new Float64Array(LM_COUNT * 3), o = new Uint8Array(LM_COUNT);
    for (let j = 0; j < LM_COUNT; j++) {
      const oa = a.ok[j], ob = b.ok[j];
      if (oa && ob) { o[j] = 1; for (let d = 0; d < 3; d++) p[j * 3 + d] = lerp(a.p[j * 3 + d], b.p[j * 3 + d], k); }
      else if (oa && k < 0.5) { o[j] = 1; for (let d = 0; d < 3; d++) p[j * 3 + d] = a.p[j * 3 + d]; }
      else if (ob && k >= 0.5) { o[j] = 1; for (let d = 0; d < 3; d++) p[j * 3 + d] = b.p[j * 3 + d]; }
    }
    const J = solvePose(p, o, lengths);
    if (!J) return null;
    const oa = offs[i0], ob = offs[i1];
    const off = oa && ob ? [lerp(oa[0], ob[0], k), lerp(oa[1], ob[1], k), lerp(oa[2], ob[2], k)] : (oa || ob || anchorOf(J));
    shift(J, off);
    J.t = tt;
    J.club = null;
    if (J.grip) {
      let dir = thetaT.length ? clubFromArm(interpAt(thetaT, thetaV, tt), e1, e2) : clubDir0;
      if (track) {
        const w = Math.min(smoothstep(track.t[0] - 100, track.t[0], tt), 1 - smoothstep(track.t[track.t.length - 1], track.t[track.t.length - 1] + 100, tt));
        if (w > 0) { const d = trackDirAt(track, tt); dir = norm([lerp(dir[0], d[0], w), lerp(dir[1], d[1], w), lerp(dir[2], d[2], w)], d); }
      }
      J.club = { grip: J.grip, dir, len: clubLen };
    }
    return J;
  }

  return { ok: true, t0, t1, durationMs: t1 - t0, frameCount: n, filled, lengths, clubLen, clubSource: track ? 'phone' : 'arms', sample };
}

// One live frame (address mirror). No history, so no gap filling. → pose | null
export function solveLive(frame, { handed = 'R' } = {}) {
  if (!frame || !frame.lm || frame.lm.length < LM_COUNT) return null;
  const hs = handed === 'L' ? -1 : 1;
  const p = new Float64Array(LM_COUNT * 3), ok = new Uint8Array(LM_COUNT);
  for (let j = 0; j < LM_COUNT; j++) {
    const l = frame.lm[j];
    p[j * 3] = l[0]; p[j * 3 + 1] = l[1]; p[j * 3 + 2] = l[2];
    ok[j] = l[3] >= SHOW_VIS && Number.isFinite(l[0] + l[1] + l[2]) ? 1 : 0;
  }
  const J = solvePose(p, ok, measureLengths([frame]));
  if (!J) return null;
  shift(J, anchorOf(J));
  J.t = frame.t;
  J.club = null;
  if (J.grip) {
    const toBall = sub(BALL_LOCAL, J.grip);
    const near = norm(toBall);
    const atAddress = near[1] < -0.5 && near[2] > 0.05 && len(toBall) < 1.3;
    const { e1, e2 } = clubAxes(atAddress ? near : DEFAULT_CLUB_DIR, hs);
    J.club = { grip: J.grip, dir: clubFromArm(armAngle(J, e1, e2), e1, e2), len: atAddress ? clamp(len(toBall), 0.8, 1.15) : DEFAULT_CLUB_LEN };
  }
  return J;
}
