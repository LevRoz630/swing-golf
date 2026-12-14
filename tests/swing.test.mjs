// Owner: swing-analysis. Swing analysis, detector, calibration, synthetic swings and fixtures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { analyzeSwing } from '../public/js/swing/analyze.js';
import { createSwingDetector } from '../public/js/swing/detector.js';
import { computeCalibration } from '../public/js/swing/calibration.js';
import { generateSwing, generateNonSwing } from '../public/js/swing/synth.js';
import { buildFixtures, checkExpect } from '../public/js/swing/fixtures.js';
import { makeSwingResult, QUALITY_FLAGS, DEFAULT_CALIBRATION } from '../public/js/shared/contracts.js';
import { REF_RADIUS_M, PUTT_RADIUS_M } from '../public/js/shared/constants.js';
import { getClub } from '../public/js/shared/clubs.js';

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'swings');
const near = (got, want, tol, label) => assert.ok(Math.abs(got - want) <= tol, `${label}: got ${got}, want ${want} +- ${tol}`);

function roundTrip(p, { speedTol = 0.05, angTol = 1.5 } = {}) {
  const clubId = p.clubId || 'DR';
  const r = analyzeSwing(generateSwing(p), { clubId });
  const label = JSON.stringify(p);
  assert.equal(r.valid, true, `${label} should be valid, got ${r.reason}`);
  const raw = p.rawHeadSpeed ?? 40;
  near(r.rawHeadSpeed, raw, raw * speedTol, `${label} rawHeadSpeed`);
  near(r.faceDeg, p.faceDeg || 0, angTol, `${label} faceDeg`);
  near(r.pathDeg, p.pathDeg || 0, angTol, `${label} pathDeg`);
  near(r.faceToPathDeg, r.faceDeg - r.pathDeg, 0.002, `${label} faceToPathDeg`);
  assert.equal(r.handed, p.handed || 'R', `${label} handed`);
  return r;
}

test('result has every field of the contract', () => {
  const r = analyzeSwing(generateSwing({}), { clubId: 'DR' });
  const ref = makeSwingResult();
  assert.deepEqual(Object.keys(r).sort(), Object.keys(ref).sort());
  assert.deepEqual(Object.keys(r.quality).sort(), Object.keys(ref.quality).sort());
  for (const f of r.quality.flags) assert.ok(QUALITY_FLAGS.includes(f));
  assert.ok(r.trace.t.length === 60 && r.trace.omega.length === 60);
  assert.ok(r.addressT <= r.startT && r.startT < r.topT && r.topT < r.impactT && r.impactT < r.endT);
  near(r.omegaImpact * REF_RADIUS_M, r.rawHeadSpeed, 0.01, 'speed model');
  near(r.startT, 1000, 25, 'startT');
  near(r.topT, 1750, 15, 'topT');
  near(r.impactT, 2000, 3, 'impactT');
});

test('round trip: full swings across speed, face, path, hand and screen side', () => {
  let seed = 100;
  for (const rawHeadSpeed of [12, 25, 40, 46]) {
    for (const [faceDeg, pathDeg] of [[0, 0], [4, -3], [-5, 2], [2, 6], [-8, -6]]) {
      for (const handed of ['R', 'L']) {
        for (const screenTowardTarget of [true, false]) {
          roundTrip({ rawHeadSpeed, faceDeg, pathDeg, handed, screenTowardTarget, seed: seed++ });
        }
      }
    }
  }
});

test('round trip: every club scales head speed by its reference speed', () => {
  for (const clubId of ['DR', '3W', '5I', '7I', '9I', 'PW', 'SW', 'LW']) {
    const r = roundTrip({ clubId, faceDeg: 2, pathDeg: -1, seed: 7 });
    near(r.headSpeed, getClub(clubId).refHeadSpeed, getClub(clubId).refHeadSpeed * 0.05, `${clubId} headSpeed`);
    assert.equal(r.isPutt, false);
  }
});

test('round trip: tempo', () => {
  for (const [tempoRatio, backswingMs] of [[3, 750], [2.2, 900], [3.6, 720], [3, 600]]) {
    const r = roundTrip({ tempoRatio, backswingMs, seed: 5 });
    near(r.tempoRatio, tempoRatio, tempoRatio * 0.1, `tempo ${tempoRatio}`);
    near(r.backswingMs, backswingMs, 40, 'backswingMs');
    near(r.downswingMs, backswingMs / tempoRatio, 25, 'downswingMs');
  }
});

test('putts are their own regime with fine resolution', () => {
  for (const rawHeadSpeed of [0.4, 0.6, 1.07, 1.95, 3.2]) {
    for (const seed of [1, 2, 3]) {
      const p = { clubId: 'PT', rawHeadSpeed, tempoRatio: 2, backswingMs: 600, faceDeg: 1, seed };
      const r = analyzeSwing(generateSwing(p), { clubId: 'PT' });
      assert.equal(r.valid, true, `putt ${rawHeadSpeed} valid, got ${r.reason}`);
      assert.equal(r.isPutt, true);
      near(r.rawHeadSpeed, rawHeadSpeed, Math.max(0.03, rawHeadSpeed * 0.05), `putt ${rawHeadSpeed} speed`);
      near(r.headSpeed, r.omegaImpact * PUTT_RADIUS_M, 0.002, 'putt head speed has no calibration scale');
      near(r.faceDeg, 1, 1.0, `putt ${rawHeadSpeed} face`);
      near(r.tempoRatio, 2, 0.7, `putt ${rawHeadSpeed} tempo`);
    }
  }
  // Calibration must not change a putt.
  const s = generateSwing({ clubId: 'PT', rawHeadSpeed: 1.5, tempoRatio: 2, backswingMs: 600 });
  const a = analyzeSwing(s, { clubId: 'PT' });
  const b = analyzeSwing(s, { clubId: 'PT', calibration: { ...DEFAULT_CALIBRATION, speedScale: 1.6 } });
  assert.equal(a.headSpeed, b.headSpeed);
  // The same small stroke with a full swing club is too slow to count.
  assert.equal(analyzeSwing(s, { clubId: '7I' }).reason, 'too_slow');
});

test('calibration scale multiplies full swing head speed only', () => {
  const s = generateSwing({ rawHeadSpeed: 32 });
  const a = analyzeSwing(s, { clubId: 'DR' });
  const b = analyzeSwing(s, { clubId: 'DR', calibration: { ...DEFAULT_CALIBRATION, speedScale: 1.25 } });
  near(b.headSpeed, a.headSpeed * 1.25, 0.01, 'scaled');
  assert.equal(a.rawHeadSpeed, b.rawHeadSpeed);
});

test('gyro saturation is detected, extrapolated and flagged', () => {
  for (const rawHeadSpeed of [48.5, 52, 58]) {
    const p = { rawHeadSpeed, gyroLimit: 34.9, faceDeg: 2, pathDeg: -2, seed: 3 };
    const r = roundTrip(p, { speedTol: 0.05, angTol: 2 });
    assert.ok(r.quality.flags.includes('gyro_saturated'), `${rawHeadSpeed} flagged`);
    assert.ok(r.quality.saturatedMs > 0);
    assert.ok(r.quality.score < 0.9);
    assert.ok(r.omegaImpact > 34.9, 'peak is extrapolated above the limit');
  }
  // A phone that clips at 1000 degrees per second still gives a usable, flagged number.
  const low = analyzeSwing(generateSwing({ gyroLimit: 17.45 }), { clubId: 'DR' });
  assert.equal(low.valid, true);
  assert.ok(low.quality.flags.includes('gyro_saturated'));
  near(low.rawHeadSpeed, 40, 4, '1000 dps estimate');
  // No flag without clipping, also for a peak just under the limit.
  for (const rawHeadSpeed of [40, 46, 47]) {
    for (let seed = 1; seed <= 20; seed++) {
      const r = analyzeSwing(generateSwing({ rawHeadSpeed, seed }), { clubId: 'DR' });
      assert.deepEqual(r.quality.flags, [], `no flags at ${rawHeadSpeed} seed ${seed}`);
    }
  }
});

test('accelerometer saturation is flagged and does not change the numbers', () => {
  const p = { faceDeg: 3, seed: 9 };
  const clean = analyzeSwing(generateSwing(p), { clubId: 'DR' });
  const clipped = analyzeSwing(generateSwing({ ...p, accelLimit: 78.45 }), { clubId: 'DR' });
  assert.ok(clipped.quality.flags.includes('accel_saturated'));
  assert.ok(!clean.quality.flags.includes('accel_saturated'));
  assert.equal(clipped.rawHeadSpeed, clean.rawHeadSpeed);
  assert.equal(clipped.faceDeg, clean.faceDeg);
});

test('sample rate, uneven time stamps and dropped samples', () => {
  for (const rateHz of [50, 60, 100, 120]) {
    const r = roundTrip({ rateHz, faceDeg: -3, pathDeg: 2, seed: 4 });
    near(r.quality.sampleRateHz, rateHz, 1, 'rate');
    assert.ok(!r.quality.flags.includes('low_rate'));
  }
  const slow = roundTrip({ rateHz: 30, faceDeg: 2, seed: 4 });
  assert.ok(slow.quality.flags.includes('low_rate'));

  roundTrip({ jitterMs: 5, faceDeg: 3, pathDeg: -2, seed: 6 });

  // t0 like performance.now() on a phone that has been open for a while.
  const late = roundTrip({ t0: 7654321.37, faceDeg: 1, seed: 8 });
  near(late.impactT, 7654321.37 + 2000, 3, 'impactT keeps the phone clock');

  // One sample lost in the downswing: still fine.
  const base = generateSwing({ faceDeg: 2, seed: 11 });
  const drop = (from, count) => base.filter((s, i) => i < from || i >= from + count);
  const iDown = base.findIndex((s) => s[0] >= 1880);
  const one = analyzeSwing(drop(iDown, 1), { clubId: 'DR' });
  assert.equal(one.valid, true);
  near(one.rawHeadSpeed, 40, 2, 'one dropped sample');
  // Three lost in the downswing (a 67 ms hole): no honest answer.
  const three = analyzeSwing(drop(iDown, 3), { clubId: 'DR' });
  assert.equal(three.valid, false);
  assert.equal(three.reason, 'gap');
  // A batch lost while standing at address does no harm.
  const addr = analyzeSwing(drop(20, 6), { clubId: 'DR' });
  assert.equal(addr.valid, true);
  near(addr.faceDeg, 2, 1.5, 'face after a hole at address');
  // Repeated and non finite samples are skipped.
  const messy = base.flatMap((s, i) => (i % 10 === 0 ? [s, s.slice(), [s[0] + 1, NaN, 0, 0, 0, 0, 0]] : [s]));
  assert.equal(analyzeSwing(messy, { clubId: 'DR' }).rawHeadSpeed, analyzeSwing(base, { clubId: 'DR' }).rawHeadSpeed);
});

test('non-swings are rejected', () => {
  assert.equal(analyzeSwing([], { clubId: 'DR' }).reason, 'too_short');
  assert.equal(analyzeSwing(generateSwing({}).slice(0, 8), { clubId: 'DR' }).reason, 'too_short');

  // Waggle then laying the phone down, slow and fast.
  for (const layMs of [900, 500, 250]) {
    const r = analyzeSwing(generateNonSwing({ layMs }), { clubId: 'DR' });
    assert.equal(r.valid, false, `lay ${layMs}`);
    assert.ok(['too_slow', 'not_a_swing'].includes(r.reason), r.reason);
  }
  // Backswing only (stopped at the top).
  const full = generateSwing({});
  const backOnly = full.filter((s) => s[0] <= 1740);
  assert.equal(analyzeSwing(backOnly, { clubId: 'DR' }).valid, false);
  // No address: the samples start in the middle of the backswing.
  const noAddr = analyzeSwing(full.filter((s) => s[0] >= 1300), { clubId: 'DR' });
  assert.equal(noAddr.valid, false);
  assert.equal(noAddr.reason, 'no_address');
  // Top edge pointing up (or acceleration sign not normalised): no address.
  const flipped = full.map((s) => [s[0], -s[1], -s[2], -s[3], s[4], s[5], s[6]]);
  assert.equal(analyzeSwing(flipped, { clubId: 'DR' }).reason, 'no_address');
  // Walking with the phone in the hand: slow wobble, no swing.
  const walk = [];
  for (let i = 0; i < 300; i++) {
    const t = i * 16.67, ph = 2 * Math.PI * 1.8 * t / 1000;
    walk.push([t, 1.5 * Math.sin(ph), -9.81 + 3 * Math.sin(2 * ph), 1.2 * Math.cos(ph), 0.6 * Math.sin(ph), 0.4 * Math.cos(ph), 0.5 * Math.sin(ph + 1)]);
  }
  assert.equal(analyzeSwing(walk, { clubId: 'DR' }).valid, false);
  // No gyroscope.
  const noGyro = full.map((s) => [s[0], s[1], s[2], s[3], 0, 0, 0]);
  assert.equal(analyzeSwing(noGyro, { clubId: 'DR' }).valid, false);
  // An invalid result still has the contract shape.
  assert.deepEqual(Object.keys(noAddr).sort(), Object.keys(makeSwingResult()).sort());
});

test('a swing that does not come back near the address position uses the peak and is flagged', () => {
  // A half swing (top about 90 degrees from address) whose downswing plane is turned by
  // 1 radian about the shaft: the shaft passes about 57 degrees from its address direction.
  const s = generateSwing({ rawHeadSpeed: 17, seed: 2 });
  const out = s.map((r) => (r[0] > 1750 ? [r[0], r[1], r[2], r[3], r[4] * Math.cos(1), r[5], r[6] + r[4] * Math.sin(1)] : r));
  const res = analyzeSwing(out, { clubId: 'DR' });
  assert.equal(res.valid, true, res.reason);
  assert.ok(res.quality.flags.includes('off_plane'));
  assert.ok(res.quality.score <= 0.75);
  near(res.rawHeadSpeed, 17, 2, 'speed from the peak');
});

test('detector: address, then one swing, fed in batches of 3', () => {
  for (const p of [{ t0: 50000.5 }, { clubId: 'PT', rawHeadSpeed: 1.2, tempoRatio: 2, backswingMs: 600, t0: 1234.5 },
    { handed: 'L', faceDeg: 3, pathDeg: -2, rawHeadSpeed: 30 }, { clubId: 'SW', rawHeadSpeed: 8, backswingMs: 500 }]) {
    const clubId = p.clubId || 'DR';
    const samples = generateSwing(p);
    const det = createSwingDetector({ clubId });
    det.reset();
    assert.equal(det.state, 'idle');
    const events = [];
    let stateAtAddress = null;
    for (let i = 0; i < samples.length; i += 3) {
      for (const e of det.push(samples.slice(i, i + 3))) {
        events.push(e);
        if (e.type === 'address') stateAtAddress = det.state;
      }
    }
    assert.deepEqual(events.map((e) => e.type), ['address', 'swing'], JSON.stringify(p));
    assert.equal(stateAtAddress, 'address');
    near(events[0].t, (p.t0 || 0) + 500, 60, 'address after 500 ms still');
    const sw = events[1];
    assert.equal(sw.result.valid, true);
    const direct = analyzeSwing(samples, { clubId });
    near(sw.result.rawHeadSpeed, direct.rawHeadSpeed, direct.rawHeadSpeed * 0.02, 'same speed as whole file analysis');
    near(sw.result.faceDeg, direct.faceDeg, 0.3, 'same face');
    near(sw.result.impactT, direct.impactT, 2, 'same impact time');
    assert.ok(sw.samples[0][0] <= sw.result.startT - 300, 'samples include 300 ms of address');
    assert.ok(sw.samples[sw.samples.length - 1][0] >= sw.result.impactT + 100, 'samples include follow-through');
    assert.equal(det.state, 'idle');
  }
});

test('detector: no swing without an address, and a gap during the swing is reported', () => {
  const samples = generateSwing({});
  // Start streaming 200 ms before the backswing: never still for 500 ms.
  const det = createSwingDetector({ clubId: 'DR' });
  const ev = det.push(samples.filter((s) => s[0] >= 800));
  assert.equal(ev.filter((e) => e.type === 'swing').length, 0);

  // A lost batch in the middle of the swing.
  const det2 = createSwingDetector({ clubId: 'DR' });
  const events = [];
  for (let i = 0; i < samples.length; i += 3) {
    const lost = samples[i][0] > 1500 && samples[i][0] < 1560;
    if (lost) continue;
    const gap = events.gapNext === true;
    events.gapNext = false;
    const prevLost = i >= 3 && samples[i - 3][0] > 1500 && samples[i - 3][0] < 1560;
    events.push(...det2.push(samples.slice(i, i + 3), { gap: prevLost || gap }));
  }
  const swings = events.filter((e) => e.type === 'swing');
  assert.equal(swings.length, 1);
  assert.equal(swings[0].result.valid, false);
  assert.equal(swings[0].result.reason, 'gap');

  // Same hole but the link did not report it: the time stamps give it away.
  const det3 = createSwingDetector({ clubId: 'DR' });
  const ev3 = det3.push(samples.filter((s) => !(s[0] > 1700 && s[0] < 1850)));
  const sw3 = ev3.filter((e) => e.type === 'swing');
  assert.ok(sw3.length >= 1);
  assert.equal(sw3[0].result.valid, false);
  assert.equal(sw3[0].result.reason, 'gap');
});

test('detector: waggle and putting the phone down give no valid swing', () => {
  for (const clubId of ['DR', '7I']) {
    const det = createSwingDetector({ clubId });
    const events = [];
    const samples = generateNonSwing({ clubId });
    for (let i = 0; i < samples.length; i += 3) events.push(...det.push(samples.slice(i, i + 3)));
    assert.equal(events[0].type, 'address');
    assert.equal(events.filter((e) => e.type === 'swing' && e.result.valid).length, 0);
    assert.ok(events.some((e) => e.type === 'address_lost' || (e.type === 'swing' && !e.result.valid)));
  }
  // Tipping the phone slowly out of the address position loses the address.
  const det = createSwingDetector({ clubId: 'DR' });
  const still = generateSwing({ addressMs: 800 }).filter((s) => s[0] < 780);
  let ev = det.push(still);
  assert.deepEqual(ev.map((e) => e.type), ['address']);
  const flat = [];
  for (let i = 0; i < 30; i++) flat.push([800 + i * 16.67, 0.1, 0.2, 9.8, 0.01, 0.01, 0.01]);
  ev = det.push(flat);
  assert.deepEqual(ev.map((e) => e.type), ['address_lost']);
  assert.equal(det.state, 'idle');
});

test('detector: setClub, setCalibration, reset and the 8 s buffer', () => {
  const det = createSwingDetector({ clubId: 'DR' });
  det.setClub('PT');
  det.setCalibration({ ...DEFAULT_CALIBRATION, speedScale: 1.5 });
  const putt = generateSwing({ clubId: 'PT', rawHeadSpeed: 1.5, tempoRatio: 2, backswingMs: 600 });
  let ev = det.push(putt);
  let sw = ev.find((e) => e.type === 'swing');
  assert.ok(sw && sw.result.valid && sw.result.isPutt);

  det.reset();
  det.setClub('DR');
  // 20 s of standing still first, then a swing. The buffer must not grow past 8 s.
  const long = generateSwing({ addressMs: 20000, rawHeadSpeed: 36 });
  ev = [];
  for (let i = 0; i < long.length; i += 3) ev.push(...det.push(long.slice(i, i + 3)));
  sw = ev.find((e) => e.type === 'swing');
  assert.ok(sw && sw.result.valid);
  near(sw.result.headSpeed, 36 * 1.5, 36 * 1.5 * 0.05, 'calibrated speed');
  assert.ok(sw.samples[sw.samples.length - 1][0] - sw.samples[0][0] <= 8000);
  assert.ok(sw.result.startT - sw.result.addressT <= 1000.5);

  // A second swing needs a new address.
  det.reset();
  const a = generateSwing({ seed: 1 });
  const b = generateSwing({ seed: 2, t0: a[a.length - 1][0] + 16.67, faceDeg: 4 });
  ev = det.push(a.concat(b));
  assert.deepEqual(ev.map((e) => e.type), ['address', 'swing', 'address', 'swing']);
  near(ev[3].result.faceDeg, 4, 1.5, 'second swing uses its own address');
});

test('detector: a phone page that reloads while armed starts its clock again and is still read', () => {
  const det = createSwingDetector({ clubId: 'DR' });
  // Page clock near 300 s, at address. Then the page reloads: the clock is back near 1 s.
  let ev = det.push(generateSwing({ t0: 300000, seed: 1 }).slice(0, 50));
  assert.deepEqual(ev.map((e) => e.type), ['address']);
  ev = det.push(generateSwing({ t0: 800, seed: 2, faceDeg: 3 }));
  assert.deepEqual(ev.map((e) => e.type), ['address', 'swing']);
  assert.equal(ev[1].result.valid, true);
  near(ev[1].result.faceDeg, 3, 1.5, 'face after the reload');
  // A reload in the middle of a swing ends that swing as a gap.
  det.reset();
  const a = generateSwing({ t0: 300000, seed: 3 });
  ev = det.push(a.slice(0, 95));
  assert.equal(det.state, 'swinging');
  ev = det.push(generateSwing({ t0: 500, seed: 4 }));
  assert.deepEqual(ev.map((e) => [e.type, e.result ? e.result.valid : null]), [['swing', false], ['address', null], ['swing', true]]);
});

test('detector: a shaky address still arms, and a wobble in the backswing is not a putt', () => {
  for (const [clubId, p] of [['PT', { clubId: 'PT', rawHeadSpeed: 1.26, tempoRatio: 2, backswingMs: 600 }], ['DR', {}]]) {
    for (let seed = 1; seed <= 8; seed++) {
      // 0.05 rad/s on each axis is about 3 degrees per second, well above sensor noise.
      const s = generateSwing({ ...p, noise: 0.05, addressMs: 1500, seed });
      const det = createSwingDetector({ clubId });
      const ev = [];
      for (let k = 0; k < s.length; k += 3) ev.push(...det.push(s.slice(k, k + 3)));
      assert.deepEqual(ev.map((e) => e.type), ['address', 'swing'], `${clubId} seed ${seed}`);
      assert.equal(ev[1].result.valid, true);
      near(ev[1].result.rawHeadSpeed, p.rawHeadSpeed || 40, (p.rawHeadSpeed || 40) * 0.08, `${clubId} seed ${seed} speed`);
    }
  }
});

test('analyzeSwing: head speed is capped, and an unreadable clipped swing is played straight', () => {
  const fast = generateSwing({ rawHeadSpeed: 40, seed: 5 });
  const lazy = { ...DEFAULT_CALIBRATION, speedScale: 2 };
  assert.equal(analyzeSwing(fast, { clubId: 'DR', calibration: lazy }).headSpeed, 54);
  near(analyzeSwing(generateSwing({ clubId: '7I', rawHeadSpeed: 40, seed: 5 }), { clubId: '7I', calibration: lazy }).headSpeed, 34.3 * 1.35, 0.01, '7 iron cap');
  assert.equal(analyzeSwing(fast, { clubId: 'DR', calibration: lazy }).rawHeadSpeed > 39, true, 'raw speed is not capped');
  // 130 ms downswing at a true 62 m/s on a 2000 deg/s gyro: too few samples to rebuild the peak.
  const r = analyzeSwing(generateSwing({ rawHeadSpeed: 62, gyroLimit: 34.9, tempoRatio: 5, backswingMs: 650, faceDeg: 2, pathDeg: -1, seed: 1 }), { clubId: 'DR' });
  assert.equal(r.valid, true);
  assert.ok(r.quality.flags.includes('face_unknown') && r.quality.flags.includes('gyro_saturated'));
  assert.deepEqual([r.faceDeg, r.pathDeg, r.faceToPathDeg], [0, 0, 0]);
  assert.ok(r.quality.score <= 0.4);
});

test('computeCalibration', () => {
  const mk = (rawHeadSpeed, handed = 'R', extra = {}) => makeSwingResult({ rawHeadSpeed, handed, ...extra });
  const c = computeCalibration([mk(30), mk(34), mk(32)]);
  assert.equal(c.v, 1);
  near(c.speedScale, 40 / 34, 0.001, 'fastest swing sets the scale');
  assert.equal(c.handed, 'R');
  assert.equal(c.swings, 3);
  assert.ok(!Number.isNaN(Date.parse(c.updatedAt)));
  assert.equal(computeCalibration([mk(4), mk(5), mk(6)]).speedScale, 5.0);
  assert.equal(computeCalibration([mk(100), mk(110), mk(120)]).speedScale, 0.5);
  assert.equal(computeCalibration([mk(40, 'L'), mk(40, 'L'), mk(40, 'R')]).handed, 'L');
  // Invalid swings and putts are ignored.
  const d = computeCalibration([mk(30), mk(5, 'R', { valid: false }), makeSwingResult({ clubId: 'PT' }), mk(50)]);
  assert.equal(d.swings, 2);
  near(d.speedScale, 0.8, 0.001, 'fastest of 30 and 50');
  assert.deepEqual(computeCalibration([]), { ...DEFAULT_CALIBRATION });
  // End to end: three practice swings at 31 m/s, then that swing reads 40 m/s.
  const practice = [1, 2, 3].map((seed) => analyzeSwing(generateSwing({ rawHeadSpeed: 31, seed }), { clubId: 'DR' }));
  const cal = computeCalibration(practice);
  const after = analyzeSwing(generateSwing({ rawHeadSpeed: 31, seed: 9 }), { clubId: 'DR', calibration: cal });
  near(after.headSpeed, 40, 0.6, 'calibrated driver');
});

test('generateSwing is repeatable and follows the sample format', () => {
  const a = generateSwing({ seed: 5 }), b = generateSwing({ seed: 5 }), c = generateSwing({ seed: 6 });
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  assert.equal(a.length, Math.floor(2500 / (1000 / 60)) + 1);
  for (let i = 0; i < a.length; i++) {
    assert.equal(a[i].length, 7);
    if (i) assert.ok(a[i][0] > a[i - 1][0]);
  }
  // At address the top edge points down: ay is strongly negative, total is 1 g.
  near(Math.hypot(a[5][1], a[5][2], a[5][3]), 9.81, 0.6, 'gravity at address');
  assert.ok(a[5][2] < -0.5 * 9.81);
  const lim = generateSwing({ rawHeadSpeed: 55, gyroLimit: 34.9, accelLimit: 78.45 });
  assert.ok(lim.every((s) => Math.abs(s[4]) <= 34.9 && Math.abs(s[2]) <= 78.45));
  assert.ok(lim.some((s) => Math.abs(s[4]) === 34.9));
});

test('fixtures on disk match the generator and their expect blocks', () => {
  const index = JSON.parse(readFileSync(join(fixturesDir, 'index.json'), 'utf8'));
  const required = ['driver-straight', 'driver-slice', 'driver-hook', 'driver-soft', 'iron7-straight', 'wedge-half',
    'putt-3m', 'putt-10m', 'lefty-driver', 'driver-saturated', 'screen-away', 'not-a-swing'];
  for (const name of required) assert.ok(index.fixtures.includes(`${name}.json`), `${name} in index.json`);
  const built = new Map(buildFixtures().map((f) => [f.name, f]));
  for (const file of index.fixtures) {
    const fx = JSON.parse(readFileSync(join(fixturesDir, file), 'utf8'));
    assert.equal(fx.format, 'swing-fixture/1');
    assert.equal(`${fx.name}.json`, file);
    assert.ok(fx.samples.length > 20 && fx.samples[0][0] === 0, `${file} starts at t = 0`);
    if (fx.source === 'synthetic') assert.deepEqual(fx.samples, built.get(fx.name).samples, `${file} is up to date`);
    const r = analyzeSwing(fx.samples, { clubId: fx.clubId });
    assert.deepEqual(checkExpect(r, fx.expect), [], file);
    // The same fixture through the streaming detector, as the game plays it.
    const det = createSwingDetector({ clubId: fx.clubId });
    const swings = [];
    for (let i = 0; i < fx.samples.length; i += 3) {
      for (const e of det.push(fx.samples.slice(i, i + 3))) if (e.type === 'swing') swings.push(e.result);
    }
    if (fx.expect.valid) {
      assert.equal(swings.length, 1, `${file} gives one swing event`);
      assert.deepEqual(checkExpect(swings[0], fx.expect), [], `${file} through the detector`);
    } else {
      assert.equal(swings.filter((s) => s.valid).length, 0, `${file} gives no valid swing`);
    }
  }
  const slice = JSON.parse(readFileSync(join(fixturesDir, 'driver-slice.json'), 'utf8'));
  near(analyzeSwing(slice.samples, { clubId: 'DR' }).faceToPathDeg, 6, 1.5, 'slice face to path');
  const sat = analyzeSwing(JSON.parse(readFileSync(join(fixturesDir, 'driver-saturated.json'), 'utf8')).samples, { clubId: 'DR' });
  assert.ok(sat.quality.flags.includes('gyro_saturated'));
});

test('analysis is fast enough to run inside the detector', () => {
  const s = generateSwing({ addressMs: 5000 });
  analyzeSwing(s, { clubId: 'DR' });
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) analyzeSwing(s, { clubId: 'DR' });
  assert.ok((performance.now() - t0) / 20 < 25, 'under 25 ms per call');
});
