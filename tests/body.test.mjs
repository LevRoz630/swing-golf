// Owner: body-capture. Runs in Node with no camera and no browser.
// Set UPDATE_FIXTURES=1 to rewrite fixtures/poses/face-on-driver.json from the synthetic swing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

import { syntheticSwingFrames, syntheticAddressFrame, syntheticSwingTruth } from '../public/js/body/synthetic.js';
import { computeBodyMetrics } from '../public/js/body/metrics.js';
import { createBodyCapture, checkFraming, SETUP_TEXT, SETUP_TIPS } from '../public/js/body/capture.js';
import { prepareReplay, solveLive, usableRecording, BALL_LOCAL } from '../public/js/body/replay.js';
import { clubTrackFromSamples } from '../public/js/body/clubtrack.js';
import { createOneEuro } from '../public/js/body/filters.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = resolve(root, 'fixtures/poses/face-on-driver.json');
const near = (actual, expected, tol, label) => assert.ok(Math.abs(actual - expected) <= tol, `${label}: ${actual} not within ${tol} of ${expected}`);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A swing with the usual timing: address 400 ms, backswing 750, downswing 250, follow 500.
const T = { startT: 5000, addressT: 4700, topT: 5750, impactT: 6000, endT: 6500 };
const swing = (opts = {}) => ({ frames: syntheticSwingFrames({ startT: T.startT, addressMs: 400, ...opts }), t0: 4600, t1: 6500, fps: 30, source: 'synthetic' });

test('synthetic: frames have the PoseFrame shape and timing', () => {
  const frames = syntheticSwingFrames({ startT: 1000 });
  assert.equal(frames[0].t, 1000);
  near(frames.at(-1).t, 2500, 34, 'last frame time');
  assert.equal(frames.length, 46);
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (i) assert.ok(f.t > frames[i - 1].t, 'time increases');
    assert.equal(f.lm.length, 33); assert.equal(f.img.length, 33);
    for (const l of f.lm) { assert.equal(l.length, 4); assert.ok(l.every(Number.isFinite)); assert.ok(l[3] >= 0 && l[3] <= 1); }
    for (const p of f.img) { assert.equal(p.length, 2); assert.ok(p[0] > 0 && p[0] < 1 && p[1] > 0 && p[1] < 1, 'body stays in the picture'); }
    // Origin at the middle of the hips.
    near((f.lm[23][0] + f.lm[24][0]) / 2, 0, 1e-3, 'hip centre x'); near((f.lm[23][1] + f.lm[24][1]) / 2, 0, 1e-3, 'hip centre y');
  }
  // Facing the camera: the player's left shoulder is on the camera's right, the head is up.
  assert.ok(frames[0].lm[11][0] > 0 && frames[0].lm[12][0] < 0);
  assert.ok(frames[0].lm[0][1] > 0.5 && frames[0].lm[27][1] < -0.7);
});

test('synthetic: left hander is the mirror image, and the arms blur through impact', () => {
  const r = syntheticSwingFrames({ handed: 'R' }), l = syntheticSwingFrames({ handed: 'L' });
  const top = Math.round(750 / (1000 / 30));
  // Right hander: lead (left) shoulder comes toward the camera, hands go to -X (away from the +X target).
  assert.ok(r[top].lm[11][2] > 0.1 && r[top].lm[15][0] < -0.1);
  near(l[top].lm[12][0], -r[top].lm[11][0], 1e-3, 'mirror x'); near(l[top].lm[12][2], r[top].lm[11][2], 1e-3, 'mirror z');
  assert.ok(l[top].lm[16][0] > 0.1);
  const blurred = r.filter((f) => f.lm[15][3] < 0.3);
  assert.ok(blurred.length >= 2 && blurred.length <= 8, `blurred frames ${blurred.length}`);
  assert.ok(blurred.every((f) => Math.abs(f.t - 1000) < 150), 'blur is round impact');
  assert.ok(r.every((f) => f.lm[11][3] > 0.9), 'torso stays visible');
});

test('metrics: clean synthetic swing gives the known body numbers, both hands', () => {
  const truth = syntheticSwingTruth();
  for (const handed of ['R', 'L']) {
    const m = computeBodyMetrics(swing({ handed }), { ...T, handed });
    assert.equal(m.valid, true); assert.equal(m.reason, null);
    near(m.shoulderTurnDeg, truth.shoulderTurnDeg, 4, `${handed} shoulder turn`);
    near(m.hipTurnDeg, truth.hipTurnDeg, 4, `${handed} hip turn`);
    near(m.xFactorDeg, m.shoulderTurnDeg - m.hipTurnDeg, 0.11, 'x factor is the difference');
    near(m.hipAtImpactDeg, truth.hipAtImpactDeg, 5, `${handed} hips at impact`);
    near(m.shoulderAtImpactDeg, truth.shoulderAtImpactDeg, 6, `${handed} shoulders at impact`);
    assert.ok(m.hipAtImpactDeg < 0, 'open hips at impact are negative');
    near(m.spineTiltDeg, truth.spineTiltDeg, 2, 'spine tilt');
    near(m.swayM, truth.swayM, 0.015, 'sway'); assert.ok(m.swayM > 0, 'sway away from the target is positive');
    near(m.headMoveM, truth.headMoveM, 0.03, 'head move');
    assert.ok(m.confidence > 0.85, `confidence ${m.confidence}`);
    assert.equal(m.series.t.length, m.series.hipDeg.length); assert.equal(m.series.t.length, m.series.shoulderDeg.length);
    assert.equal(m.frames, m.series.t.length);
    near(m.topT, T.topT, 60, 'body top time');
  }
});

test('metrics: tracking noise keeps the numbers close and lowers confidence', () => {
  const truth = syntheticSwingTruth();
  const clean = computeBodyMetrics(swing(), { ...T, handed: 'R' });
  let errShoulder = 0, errHip = 0, conf = 0;
  const N = 20;
  for (let seed = 1; seed <= N; seed++) {
    const m = computeBodyMetrics(swing({ noise: 0.01, seed }), { ...T, handed: 'R' });
    assert.equal(m.valid, true);
    errShoulder += Math.abs(m.shoulderTurnDeg - truth.shoulderTurnDeg) / N; errHip += Math.abs(m.hipTurnDeg - truth.hipTurnDeg) / N; conf += m.confidence / N;
  }
  assert.ok(errShoulder < 5, `mean shoulder error ${errShoulder}`);
  assert.ok(errHip < 8, `mean hip error ${errHip}`);
  assert.ok(conf < clean.confidence - 0.1, `noisy confidence ${conf} should be under clean ${clean.confidence}`);
  const rough = computeBodyMetrics(swing({ noise: 0.03, seed: 4 }), { ...T, handed: 'R' });
  assert.ok(rough.confidence < 0.5, `very noisy tracking is low confidence, got ${rough.confidence}`);
});

test('metrics: depth squeezed by the pose model still gives the full shoulder turn', () => {
  // A single camera often underestimates depth. The narrowing of the shoulder line still shows the turn.
  const rec = swing();
  rec.frames = rec.frames.map((f) => ({ ...f, lm: f.lm.map((l) => [l[0], l[1], l[2] * 0.5, l[3]]) }));
  const m = computeBodyMetrics(rec, { ...T, handed: 'R' });
  assert.ok(m.shoulderTurnDeg > 75, `shoulder turn ${m.shoulderTurnDeg}`);
  assert.ok(m.hipTurnDeg > 20 && m.hipTurnDeg < 50, `hip turn ${m.hipTurnDeg}`);
});

test('metrics: honest failures', () => {
  const opts = { ...T, handed: 'R' };
  assert.equal(computeBodyMetrics({ frames: [] }, opts).reason, 'no_frames');
  assert.equal(computeBodyMetrics(null, opts).reason, 'no_frames');
  assert.equal(computeBodyMetrics(swing(), { ...opts, addressT: 90000, topT: 91000, impactT: 91250 }).reason, 'no_frames');
  const few = swing(); few.frames = few.frames.slice(0, 4);
  assert.equal(computeBodyMetrics(few, opts).reason, 'too_few_frames');
  const dark = swing(); dark.frames = dark.frames.map((f) => ({ ...f, lm: f.lm.map((l) => [l[0], l[1], l[2], 0.1]) }));
  const m = computeBodyMetrics(dark, opts);
  assert.equal(m.valid, false); assert.equal(m.reason, 'low_visibility'); assert.equal(m.confidence, 0);
  assert.deepEqual(Object.keys(m).slice(0, 13), ['valid', 'reason', 'hipTurnDeg', 'shoulderTurnDeg', 'xFactorDeg', 'hipAtImpactDeg', 'shoulderAtImpactDeg', 'spineTiltDeg', 'swayM', 'headMoveM', 'confidence', 'frames', 'series']);
  // Frames lost round the top: still a number, but flagged through confidence.
  const holed = swing(); holed.frames = holed.frames.filter((f) => Math.abs(f.t - T.topT) > 120);
  const h = computeBodyMetrics(holed, opts);
  assert.equal(h.valid, true); assert.ok(h.confidence <= 0.6, `confidence ${h.confidence}`);
  // No image coordinates: turns still work, sway and head move are marked as not measured.
  const noImg = swing(); noImg.frames = noImg.frames.map((f) => ({ ...f, img: null }));
  const n = computeBodyMetrics(noImg, opts);
  assert.equal(n.valid, true); assert.equal(n.estimated.sway, false); assert.equal(n.swayM, 0);
});

test('live filter: under 50 ms of lag on a moving body, steadier when still', () => {
  // A torso landmark moving at 0.5 m/s, sampled at 30 fps.
  const f = createOneEuro({ minCutoff: 3, beta: 1.5 });
  let lag = 0;
  for (let i = 0; i < 60; i++) { const t = i * 33.3, x = 0.0005 * t; lag = (x - f(x, t)) / 0.0005; }
  assert.ok(lag >= 0 && lag < 50, `lag ${lag} ms`);
  const g = createOneEuro({ minCutoff: 3, beta: 1.5 });
  let raw = 0, out = 0, prev = 0;
  for (let i = 0; i < 200; i++) { const n = Math.sin(i * 12.9898) * 0.004; const y = g(n, i * 33.3); if (i > 20) { raw += Math.abs(n); out += Math.abs(y - prev) ; } prev = y; }
  assert.ok(out < raw * 0.8, 'jitter is reduced at rest');
});

test('replay: fills the frames lost to blur, keeps bone lengths, feet on the ground', () => {
  for (const handed of ['R', 'L']) {
    const blurred = prepareReplay(swing({ handed, noise: 0.004, seed: 5 }), { handed });
    const sharp = prepareReplay(swing({ handed, blur: false }), { handed });
    assert.equal(blurred.ok, true); assert.ok(blurred.filled >= 20, `filled ${blurred.filled}`);
    assert.equal(sharp.filled, 0);
    let worst = 0, prevDir = null, maxStep = 0;
    for (let t = blurred.t0; t <= blurred.t1; t += 10) {
      const J = blurred.sample(t), S = sharp.sample(t);
      assert.ok(J && J.armL && J.armR && J.legL && J.legR && J.headOk, `whole body drawn at ${t}`);
      worst = Math.max(worst, dist(J.grip, S.grip));
      near(dist(J.shL, J.elL), blurred.lengths.upper, 1e-6, 'upper arm length'); near(dist(J.elL, J.wrL), blurred.lengths.fore, 1e-6, 'forearm length');
      near(dist(J.hipR, J.knR), blurred.lengths.thigh, 1e-6, 'thigh length');
      near(Math.min(J.anL[1], J.anR[1]), 0.08, 0.04, 'ankle height');
      near((J.anL[0] + J.anR[0]) / 2, 0, 0.05, 'feet stay under the origin');
      assert.ok(J.club && Math.abs(Math.hypot(...J.club.dir) - 1) < 1e-6);
      if (prevDir) maxStep = Math.max(maxStep, Math.acos(Math.min(1, J.club.dir[0] * prevDir[0] + J.club.dir[1] * prevDir[1] + J.club.dir[2] * prevDir[2])) * 180 / Math.PI);
      prevDir = J.club.dir;
    }
    assert.ok(worst < 0.15, `${handed} hands through the gap are within 15 cm of the true path, worst ${worst.toFixed(3)}`);
    assert.ok(maxStep < 40, `club never flips between 10 ms steps, max ${maxStep.toFixed(1)} deg`);
    // Club: head at the ball at address and close to it again at impact, shaft over the lead side at the finish.
    const hs = handed === 'L' ? -1 : 1;
    const headAt = (t) => { const J = blurred.sample(t); return J.club.grip.map((v, d) => v + J.club.dir[d] * J.club.len); };
    assert.ok(dist(headAt(T.addressT), BALL_LOCAL) < 0.05, 'club head on the ball at address');
    assert.ok(dist(headAt(T.impactT), BALL_LOCAL) < 0.35, `club head back near the ball at impact, ${dist(headAt(T.impactT), BALL_LOCAL).toFixed(2)}`);
    const top = blurred.sample(T.topT);
    assert.ok(top.club.dir[0] * hs > 0.5 && top.grip[1] > top.chest[1], 'at the top the hands are high and the club points at the target');
    assert.equal(blurred.clubSource, 'arms');
  }
});

test('replay: a limb the camera never saw is hidden, not guessed', () => {
  const rec = swing();
  rec.frames = rec.frames.map((f) => ({ ...f, lm: f.lm.map((l, i) => ([25, 27, 29, 31].includes(i) ? [l[0], l[1], l[2], 0.1] : l)) }));
  const r = prepareReplay(rec, { handed: 'R' });
  const J = r.sample(T.topT);
  assert.equal(J.legL, false); assert.equal(J.legR, true); assert.equal(J.armL, true);
  // A long loss (over 450 ms) is not bridged.
  const long = swing({ blur: false });
  long.frames = long.frames.map((f) => (f.t > 5300 && f.t < 6000 ? { ...f, lm: f.lm.map((l, i) => (i === 15 ? [l[0], l[1], l[2], 0] : l)) } : f));
  assert.equal(prepareReplay(long, { handed: 'R' }).sample(5650).armL, false);
  // No torso at all: not usable, the figure falls back to the canned swing.
  assert.equal(usableRecording({ frames: [] }), false);
  assert.equal(usableRecording(null), false);
  assert.equal(usableRecording(swing()), true);
  assert.equal(prepareReplay({ frames: [] }).ok, false);
  assert.ok(solveLive(syntheticAddressFrame({}), {}).club, 'live address pose has a club');
  assert.equal(solveLive(null), null);
});

// Phone samples for a known club motion: the shaft starts 40 degrees off vertical pointing at the
// ball and turns about a fixed axis. Returns the samples and the true shaft directions.
function phoneSwing({ rateHz = 60, stillMs = 500, moveMs = 900, totalDeg = 200, tOffset = 100000 } = {}) {
  const c = Math.cos(40 * Math.PI / 180), s = Math.sin(40 * Math.PI / 180);
  const cols0 = { y: [0, -c, s], z: [1, 0, 0] };                       // device y = shaft, device z = face normal toward the target
  cols0.x = [cols0.y[1] * cols0.z[2] - cols0.y[2] * cols0.z[1], cols0.y[2] * cols0.z[0] - cols0.y[0] * cols0.z[2], cols0.y[0] * cols0.z[1] - cols0.y[1] * cols0.z[0]];
  const axis = [0, s, c];                                              // normal of the swing plane
  const rot = (v, a) => {
    const d = axis[0] * v[0] + axis[1] * v[1] + axis[2] * v[2], ca = Math.cos(a), sa = Math.sin(a);
    const x = [axis[1] * v[2] - axis[2] * v[1], axis[2] * v[0] - axis[0] * v[2], axis[0] * v[1] - axis[1] * v[0]];
    return v.map((vi, i) => vi * ca + x[i] * sa + axis[i] * d * (1 - ca));
  };
  const samples = [], truth = [];
  const total = totalDeg * Math.PI / 180;
  for (let t = 0; t <= stillMs + moveMs; t += 1000 / rateHz) {
    const u = Math.max(0, (t - stillMs) / moveMs);
    const ang = total * u * u * (3 - 2 * u), rate = t > stillMs ? (total * 6 * u * (1 - u)) / (moveMs / 1000) : 0;
    const X = rot(cols0.x, ang), Y = rot(cols0.y, ang), Z = rot(cols0.z, ang);
    const toDev = (v) => [X[0] * v[0] + X[1] * v[1] + X[2] * v[2], Y[0] * v[0] + Y[1] * v[1] + Y[2] * v[2], Z[0] * v[0] + Z[1] * v[1] + Z[2] * v[2]];
    const g = toDev([0, 9.81, 0]), w = toDev(axis.map((a) => a * rate));
    samples.push([tOffset + t, ...g, ...w]); truth.push(Y);
  }
  return { samples, truth, startT: tOffset + stillMs };
}

test('club track: phone samples give the shaft direction in figure space', () => {
  const { samples, truth, startT } = phoneSwing();
  const track = clubTrackFromSamples(samples, { startT, addressT: startT - 300 }, (t) => t - 100000 + 7000);
  assert.ok(track); assert.equal(track.t.length, samples.length); assert.equal(track.source, 'phone');
  near(track.t[0], 7000, 1e-6, 'times are converted to host time');
  let worst = 0;
  for (let i = 0; i < truth.length; i++) worst = Math.max(worst, Math.acos(Math.min(1, track.dir[i][0] * truth[i][0] + track.dir[i][1] * truth[i][1] + track.dir[i][2] * truth[i][2])) * 180 / Math.PI);
  assert.ok(worst < 2, `worst shaft direction error ${worst.toFixed(2)} deg`);
  assert.ok(track.dir[0][1] < -0.7 && track.dir[0][2] > 0.5 && Math.abs(track.dir[0][0]) < 1e-6, 'at address the shaft points down and toward the ball');
  // Not usable: too few samples, moving in the still window, a shaft held straight down.
  assert.equal(clubTrackFromSamples(samples.slice(0, 5), { startT }), null);
  assert.equal(clubTrackFromSamples(samples.map((s) => [s[0], s[1], s[2], s[3], 3, 0, 0]), { startT }), null);
  assert.equal(clubTrackFromSamples(samples.map((s) => [s[0], 0, -9.81, 0, 0, 0, 0]), { startT }), null);
  // A hole in the samples ends the track there.
  const holed = samples.filter((s) => s[0] < startT + 300 || s[0] > startT + 600);
  assert.ok(clubTrackFromSamples(holed, { startT }).t.length < holed.length);
  // The replay uses it for the club when given.
  const hostTrack = clubTrackFromSamples(samples, { startT }, (t) => t - startT + T.startT);
  const r = prepareReplay(swing(), { handed: 'R', club: hostTrack });
  assert.equal(r.clubSource, 'phone');
  const J = r.sample(T.startT + 450);
  const want = truth[samples.findIndex((s) => s[0] >= startT + 450)];
  assert.ok(J.club.dir[0] * want[0] + J.club.dir[1] * want[1] + J.club.dir[2] * want[2] > 0.99, 'club follows the phone');
});

test('club track: works on the swing-analysis synthetic swing when it exists', async (t) => {
  let generateSwing, analyzeSwing;
  try {
    ({ generateSwing } = await import('../public/js/swing/synth.js'));
    ({ analyzeSwing } = await import('../public/js/swing/analyze.js'));
    generateSwing({});
  } catch { t.skip('swing synth not built yet'); return; }
  for (const handed of ['R', 'L']) {
    const samples = generateSwing({ handed, clubId: 'DR', rawHeadSpeed: 40, noise: 0 });
    const result = analyzeSwing(samples, { clubId: 'DR' });
    assert.equal(result.valid, true);
    const track = clubTrackFromSamples(samples, result);
    assert.ok(track, 'track built');
    const at = (T0) => track.dir[track.t.findIndex((x) => x >= T0)];
    const a = at(result.addressT), top = at(result.topT), imp = at(result.impactT);
    assert.ok(a[1] < -0.5 && a[2] > 0.1, `address shaft points down toward the ball: ${a.map((v) => v.toFixed(2))}`);
    assert.ok(a[0] * imp[0] + a[1] * imp[1] + a[2] * imp[2] > 0.85, `shaft is back near address at impact: ${imp.map((v) => v.toFixed(2))}`);
    assert.ok(top[1] > a[1] + 0.5, `shaft is raised at the top: ${top.map((v) => v.toFixed(2))}`);
    // Just before impact the head is still on the backswing side: away from the target.
    const pre = at(result.impactT - 60), hs = handed === 'L' ? -1 : 1;
    assert.ok(pre[0] * hs < -0.1, `${handed} club comes into impact from the side away from the target: ${pre.map((v) => v.toFixed(2))}`);
  }
});

test('framing: setup text and the live check', () => {
  assert.equal(SETUP_TEXT, 'Stand 2.5 to 3 m from the laptop. Face the screen. Your whole body must be in view.');
  const good = syntheticAddressFrame({ t: 1000 });
  assert.deepEqual([checkFraming(good).ok, checkFraming(good).code], [true, 'ok']);
  assert.equal(checkFraming(null).code, 'no_frame');
  assert.equal(checkFraming(good, { nowMs: 5000 }).code, 'no_person');
  const edit = (fn) => { const f = structuredClone(good); fn(f); return checkFraming(f).code; };
  assert.equal(edit((f) => { f.lm[27][3] = 0.1; f.lm[28][3] = 0.1; }), 'feet_cut');
  assert.equal(edit((f) => { f.img[27][1] = 1.05; }), 'feet_cut');
  assert.equal(edit((f) => { f.img[0][1] = -0.01; }), 'head_cut');
  assert.equal(edit((f) => { for (const p of f.img) p[1] = 0.5 + (p[1] - 0.5) * 1.25; }), 'too_close');
  assert.equal(edit((f) => { for (const p of f.img) p[1] = 0.5 + (p[1] - 0.5) * 0.5; }), 'too_far');
  assert.equal(edit((f) => { for (const p of f.img) p[0] += 0.3; }), 'off_centre');
  assert.equal(edit((f) => { f.lm[11] = [0.02, f.lm[11][1], 0.19, 0.9]; f.lm[12] = [-0.02, f.lm[12][1], -0.19, 0.9]; }), 'side_on');
  assert.equal(edit((f) => { for (const l of f.lm) l[3] = 0; }), 'no_person');
  const texts = [SETUP_TEXT, ...SETUP_TIPS, ...['no_frame', 'x'].map(() => checkFraming(null).message), checkFraming(good).message];
  for (const s of texts) assert.ok(!/[—–]/.test(s) && s.endsWith('.'), `plain sentence: ${s}`);
});

test('capture: no camera in Node fails cleanly', async () => {
  const capture = createBodyCapture();
  assert.equal(capture.status, 'off'); assert.equal(capture.source, null); assert.equal(capture.videoEl, null); assert.equal(capture.latest(), null);
  const r = await capture.start({ source: 'camera' });
  assert.deepEqual(r, { ok: false, reason: 'no_camera' });
  assert.equal(capture.status, 'off'); assert.equal(capture.videoEl, null);
  assert.deepEqual(capture.clip(0, 1e9).frames, []);
  assert.equal(capture.playSynthetic({ startT: 0 }), null);
  assert.equal(capture.framing().ok, false);
  capture.setActive(true); capture.stop();
  // The empty clip still gives valid: false metrics, so the game hides the body numbers.
  assert.equal(computeBodyMetrics(capture.clip(0, 10), { addressT: 0, topT: 5, impactT: 8, handed: 'R' }).reason, 'no_frames');
});

test('capture: synthetic source feeds a swing through the buffer, onFrame and clip in host time', async () => {
  const capture = createBodyCapture();
  const seen = [];
  const off = capture.onFrame((f) => seen.push(f));
  assert.deepEqual(await capture.start({ source: 'synthetic' }), { ok: true, reason: null });
  assert.equal(capture.status, 'running'); assert.equal(capture.source, 'synthetic'); assert.equal(capture.videoEl, null);
  assert.ok(capture.latest(), 'an address frame is there at once');
  assert.equal(capture.framing().ok, true);
  await sleep(120);
  assert.ok(seen.length >= 3, `idle frames arrive, got ${seen.length}`);

  // Same timing as a debug swing: 300 ms more address, then the swing.
  const startT = performance.now() + 300;
  const times = capture.playSynthetic({ handed: 'L', startT, backswingMs: 600, downswingMs: 220, followMs: 300 });
  near(times.impactT, startT + 820, 1e-6, 'impact time');
  await sleep(300 + 1120 + 150);
  const rec = capture.clip(startT - 300, times.endT + 300);
  assert.equal(rec.source, 'synthetic'); assert.equal(rec.t0, startT - 300);
  assert.ok(rec.frames.length >= 25, `frames ${rec.frames.length}`); near(rec.fps, 30, 4, 'fps');
  for (let i = 1; i < rec.frames.length; i++) assert.ok(rec.frames[i].t > rec.frames[i - 1].t, 'buffer is in time order');
  assert.ok(seen.includes(rec.frames[5]), 'the same frames went to onFrame');
  const m = computeBodyMetrics(rec, { addressT: startT - 100, topT: times.topT, impactT: times.impactT, handed: 'L' });
  assert.equal(m.valid, true); near(m.shoulderTurnDeg, 90, 8, 'shoulder turn lines up with the swing timeline');
  near(m.hipAtImpactDeg, -35, 10, 'hips at impact line up with the swing timeline');

  // clip works even when it is asked before the timer has run (frames are flushed on demand).
  const t2 = capture.playSynthetic({ startT: performance.now(), backswingMs: 200, downswingMs: 100, followMs: 100 });
  assert.ok(capture.clip(t2.startT, t2.endT).frames.length >= 10);

  // Paused: no new idle frames.
  await sleep(450);
  capture.setActive(false);
  const count = seen.length; await sleep(120);
  assert.equal(seen.length, count);
  off(); capture.stop();
  assert.equal(capture.status, 'off'); assert.equal(capture.latest(), null);
});

test('fixture: fixtures/poses/face-on-driver.json replays and measures as expected', () => {
  const build = () => {
    const frames = syntheticSwingFrames({ handed: 'R', startT: 1000, addressMs: 500, noise: 0.005, seed: 11 });
    return {
      format: 'pose-fixture/1', name: 'face-on-driver',
      description: 'Synthetic right handed driver swing seen face on at 30 fps. Light tracking noise. The arms lose visibility through impact like a real camera.',
      source: 'synthetic', handed: 'R',
      times: { addressT: 700, startT: 1000, topT: 1750, impactT: 2000, endT: 2500 },
      recording: { frames, t0: frames[0].t, t1: frames.at(-1).t, fps: 30, source: 'synthetic' },
      expect: { valid: true, hipTurnDeg: [36, 54], shoulderTurnDeg: [82, 96], xFactorDeg: [34, 56], hipAtImpactDeg: [-46, -24], shoulderAtImpactDeg: [-30, -8], spineTiltDeg: [26, 34], swayM: [0.02, 0.06], headMoveM: [0.03, 0.11], confidence: [0.5, 1] },
    };
  };
  if (process.env.UPDATE_FIXTURES === '1' || !existsSync(FIXTURE)) {
    mkdirSync(dirname(FIXTURE), { recursive: true });
    writeFileSync(FIXTURE, JSON.stringify(build()).replace(/\{"t":/g, '\n{"t":') + '\n');
  }
  const fx = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  assert.equal(fx.format, 'pose-fixture/1');
  assert.equal(JSON.stringify(fx.recording.frames), JSON.stringify(build().recording.frames), 'fixture matches the generator. Run with UPDATE_FIXTURES=1 after changing synthetic.js');
  const m = computeBodyMetrics(fx.recording, { ...fx.times, handed: fx.handed });
  assert.equal(m.valid, fx.expect.valid);
  for (const [key, range] of Object.entries(fx.expect)) {
    if (Array.isArray(range)) assert.ok(m[key] >= range[0] && m[key] <= range[1], `${key} ${m[key]} in ${range}`);
  }
  const r = prepareReplay(fx.recording, { handed: fx.handed });
  assert.equal(r.ok, true); assert.ok(r.filled > 0); assert.ok(r.sample(fx.times.impactT).armL);
});

// figure.js imports the bare name 'three', which the page resolves with an import map.
// In Node the same name is pointed at the vendored file, so the real module is tested.
test('figure: builds, stands at the ball, replays, falls back to the canned swing', async (t) => {
  let createFigure, THREE;
  try {
    const threeUrl = pathToFileURL(resolve(root, 'public/vendor/three/build/three.module.js')).href;
    register(`data:text/javascript,${encodeURIComponent(`export async function resolve(s, c, n) { return s === 'three' ? { url: ${JSON.stringify(threeUrl)}, shortCircuit: true } : n(s, c); }`)}`);
    THREE = await import('three');
    ({ createFigure } = await import('../public/js/body/figure.js'));
  } catch (err) { t.skip(`three could not be loaded in Node: ${err.message}`); return; }

  const figure = createFigure({ color: '#3a7be8' });
  assert.ok(figure.group.isGroup); assert.equal(figure.playing, false); assert.equal(figure.progress, 0);
  const meshes = []; figure.group.traverse((o) => { if (o.isMesh) meshes.push(o); });
  assert.ok(meshes.length >= 25, `mesh count ${meshes.length}`);
  const tris = meshes.reduce((n, m) => n + (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3, 0);
  assert.ok(tris < 3000, `triangles ${tris}`);
  const box = () => new THREE.Box3().setFromObject(figure.group);
  figure.group.updateMatrixWorld(true);
  const b0 = box();
  assert.ok(b0.min.y > -0.05 && b0.min.y < 0.05, `feet near y = 0, got ${b0.min.y}`);
  assert.ok(b0.max.y > 1.5 && b0.max.y < 2.0, `standing height ${b0.max.y}`);
  const noNaN = () => figure.group.traverse((o) => { assert.ok([o.position.x, o.position.y, o.position.z, o.quaternion.w, o.scale.y].every(Number.isFinite), `finite transform on ${o.type}`); if (o.isMesh && o.geometry.attributes.position.count < 100) assert.ok(Array.from(o.geometry.attributes.position.array).every(Number.isFinite)); });
  noNaN();

  // placeAtBall: the ball spot in figure space lands on the ball, feet on the terrain, target side toward the aim.
  const terrain = { heightAt: (x, z) => 3 + 0.01 * x };
  for (const [aimDeg, handed] of [[0, 'R'], [90, 'R'], [215, 'L'], [0, 'L']]) {
    const ball = [12, 3.5, -40];
    figure.placeAtBall(ball, aimDeg, handed, terrain);
    const hs = handed === 'L' ? -1 : 1;
    const local = (x, y, z) => figure.group.localToWorld(new THREE.Vector3(x, y, z));
    const at = local(BALL_LOCAL[0], 0, BALL_LOCAL[2]);
    near(at.x, ball[0], 1e-6, 'ball x'); near(at.z, ball[2], 1e-6, 'ball z');
    near(figure.group.position.y, terrain.heightAt(figure.group.position.x, figure.group.position.z), 1e-9, 'feet on the ground');
    const aim = [Math.sin(aimDeg * Math.PI / 180), -Math.cos(aimDeg * Math.PI / 180)];
    const target = local(hs, 0, 0).sub(local(0, 0, 0));
    near(target.x, aim[0], 1e-6, `${handed} ${aimDeg} target side x`); near(target.z, aim[1], 1e-6, `${handed} ${aimDeg} target side z`);
    // A right hander stands left of the target line, a left hander right of it.
    const feet = figure.group.position;
    const side = (feet.x - ball[0]) * -aim[1] + (feet.z - ball[2]) * aim[0];     // + = right of the line
    assert.ok(side * hs < -0.5, `${handed} stands on the correct side (${side.toFixed(2)})`);
    assert.equal(figure.handed, handed);
    const cam = figure.cameraFor('line');
    const toTarget = (cam.target.x - cam.position.x) * aim[0] + (cam.target.z - cam.position.z) * aim[1];
    assert.ok(toTarget > 4, 'down the line camera looks toward the target');
    assert.ok(figure.cameraFor('face').position.distanceTo(feet) > 3);
  }
  figure.placeAtBall([0, 0, 0], 0, 'R', null);
  assert.equal(figure.group.position.y, 0);

  // Replay at normal speed, to the end, with the callback.
  let done = 0;
  const rec = swing({ noise: 0.004, seed: 2 });
  assert.equal(figure.play(rec, { speed: 1, onDone: () => done++ }), true);
  assert.equal(figure.playing, true); assert.equal(figure.canned, false);
  const handHeights = [];
  for (let i = 0; i < 200 && figure.playing; i++) {
    figure.update(1 / 60); noNaN();
    figure.group.updateMatrixWorld(true);
    handHeights.push(box().max.y - figure.group.position.y);
  }
  assert.equal(figure.playing, false); assert.equal(done, 1); assert.equal(figure.progress, 1);
  near(handHeights.length / 60, 1.9, 0.1, 'real time replay takes the length of the recording');
  assert.ok(Math.max(...handHeights) > handHeights[0] + 0.3, 'the club goes up in the backswing');

  // Slow motion takes longer. Loop restarts. stop() stops.
  figure.play(rec, { speed: 0.25, loop: true });
  for (let i = 0; i < 60; i++) figure.update(1 / 60);
  near(figure.progress, 0.25 / 1.9, 0.02, 'quarter speed progress after one second');
  figure.setSpeed(1);
  for (let i = 0; i < 60 * 4; i++) figure.update(1 / 60);
  assert.equal(figure.playing, true, 'loop keeps playing');
  figure.stop(); assert.equal(figure.playing, false);
  figure.seek(0.5); near(figure.progress, 0.5, 1e-6, 'seek');

  // No camera: an empty recording plays the canned swing in the player's handedness.
  figure.placeAtBall([0, 0, 0], 0, 'L', null);
  assert.equal(figure.play({ frames: [], t0: 0, t1: 0, fps: 30, source: 'camera' }, { loop: false }), true);
  assert.equal(figure.canned, true); assert.equal(figure.playing, true);
  for (let i = 0; i < 300 && figure.playing; i++) figure.update(1 / 30);
  assert.equal(figure.playing, false);
  assert.equal(figure.play(null), true); assert.equal(figure.canned, true);

  // Live pose and hidden limbs.
  figure.stop();
  const frame = syntheticAddressFrame({});
  for (const i of [13, 15]) frame.lm[i][3] = 0.2;
  figure.setPose(frame);
  const hidden = meshes.filter((m) => !m.visible).length;
  assert.ok(hidden >= 4, `left arm parts hidden, ${hidden} meshes off`);
  figure.setPose(null); figure.setPose({ t: 0, lm: [] });       // bad input is ignored
  figure.setVisible(false); assert.equal(figure.group.visible, false);
  figure.setVisible(true);
  const scene = new THREE.Scene(); scene.add(figure.group);
  figure.dispose(); assert.equal(scene.children.length, 0);
});
