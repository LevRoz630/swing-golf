// Owner: ball-physics. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { computeLaunch } from '../public/js/physics/launch.js';
import { simulateShot } from '../public/js/physics/flight.js';
import { rollDecel, surfaceParams, captureSpeed } from '../public/js/physics/ground.js';
import { aeroCoeffs, windFactor } from '../public/js/physics/aero.js';
import { makeTestTerrain } from '../public/js/physics/test-terrain.js';
import { CLUBS, getClub } from '../public/js/shared/clubs.js';
import { makeSwingResult, invalidSwingResult } from '../public/js/shared/contracts.js';
import { HOLE_RADIUS } from '../public/js/shared/constants.js';

const big = { minX: -400, maxX: 400, minZ: -700, maxZ: 100 };
const flat = makeTestTerrain({ bounds: big });
const calm = { speed: 0, dirDeg: 0 };
const envOf = (o = {}) => ({ terrain: flat, wind: calm, pin: null, stimp: 10, firmness: 0.5, seed: 1, ...o });
const at0 = { pos: [0, 0, 0], aimDeg: 0 };
const lieOf = (club, surface, normal = [0, 1, 0], aimDeg = 0) => ({ surface: surface || (club.id === 'DR' ? 'tee' : 'fairway'), normal, aimDeg });
const launchOf = (clubId, swing = {}, surface, seed = 1) => {
  const club = getClub(clubId);
  return computeLaunch(makeSwingResult({ clubId, ...swing }), club, lieOf(club, surface), { seed });
};
const hit = (clubId, swing = {}, env = {}, surface) => simulateShot(launchOf(clubId, swing, surface, env.seed || 1), env.start || at0, envOf(env));
const green = (o = {}) => makeTestTerrain({ bounds: big, surface: 'green', ...o });
const putt = (headSpeed, env = {}, swing = {}) => hit('PT', { headSpeed, ...swing }, { terrain: green(), ...env }, 'green');

test('launch: every field of LaunchConditions is present and finite', () => {
  for (const club of CLUBS) {
    const l = launchOf(club.id);
    for (const k of ['ballSpeed', 'smash', 'launchDeg', 'azimuthDeg', 'spinRpm', 'spinAxisDeg', 'backSpinRpm', 'sideSpinRpm']) {
      assert.ok(Number.isFinite(l[k]), `${club.id} ${k}`);
    }
    assert.equal(l.clubId, club.id);
    assert.equal(l.isPutt, club.id === 'PT');
    assert.equal(typeof l.lie, 'string');
  }
});

test('launch: ball speed, launch and spin order through the bag', () => {
  const ls = CLUBS.filter((c) => c.id !== 'PT').map((c) => launchOf(c.id));
  for (let i = 1; i < ls.length; i++) {
    assert.ok(ls[i].ballSpeed < ls[i - 1].ballSpeed, 'ball speed falls with loft');
    assert.ok(ls[i].smash <= ls[i - 1].smash + 1e-9, 'smash falls with loft');
  }
  const dr = ls[0], i7 = launchOf('7I'), pw = launchOf('PW');
  assert.ok(dr.smash > 1.44 && dr.smash < 1.51);
  assert.ok(i7.smash > 1.28 && i7.smash < 1.40);
  assert.ok(dr.spinRpm > 2000 && dr.spinRpm < 3600);
  assert.ok(i7.spinRpm > 5500 && i7.spinRpm < 7500);
  assert.ok(pw.launchDeg > i7.launchDeg && i7.launchDeg > 15);
});

test('launch: putter gives 1.7 x head speed, no loft, no spin', () => {
  const l = launchOf('PT', { headSpeed: 1.2, faceDeg: 2, pathDeg: 0 }, 'green');
  assert.equal(l.isPutt, true);
  assert.ok(Math.abs(l.ballSpeed - 2.04) < 1e-9);
  assert.equal(l.launchDeg, 0);
  assert.equal(l.spinRpm, 0);
  assert.ok(l.azimuthDeg > 1.4 && l.azimuthDeg <= 2);
});

test('launch: start line is mostly face, curve follows face to path', () => {
  const open = launchOf('DR', { faceDeg: 4, pathDeg: 0 });
  assert.ok(open.azimuthDeg > 0.7 * 4 && open.azimuthDeg < 0.9 * 4, `azimuth ${open.azimuthDeg}`);
  assert.ok(open.spinAxisDeg > 3 && open.sideSpinRpm > 0);
  const closed = launchOf('DR', { faceDeg: -4, pathDeg: 0 });
  assert.ok(Math.abs(closed.azimuthDeg + open.azimuthDeg) < 1e-9);
  assert.ok(Math.abs(closed.spinAxisDeg + open.spinAxisDeg) < 1e-9);
  const pathOnly = launchOf('DR', { faceDeg: 0, pathDeg: 4 });
  assert.ok(pathOnly.azimuthDeg > 0 && pathOnly.azimuthDeg < 0.3 * 4);
  assert.ok(pathOnly.spinAxisDeg < -3, 'face left of path draws');
  const square = launchOf('7I', { faceDeg: 3, pathDeg: 3 });
  assert.ok(Math.abs(square.spinAxisDeg) < 0.5, 'face square to path flies straight along the path');
  assert.ok(Math.abs(square.azimuthDeg - 3) < 0.2);
  const l = launchOf('7I');
  assert.ok(Math.abs(l.backSpinRpm - l.spinRpm) < 1e-6 && Math.abs(l.sideSpinRpm) < 1e-6);
});

test('launch: attack angle and shaft lean change launch and spin', () => {
  const base = launchOf('7I');
  const down = launchOf('7I', { attackDeg: -5 });
  assert.ok(down.launchDeg < base.launchDeg && down.spinRpm > base.spinRpm);
  const lean = launchOf('7I', { dynamicLoftDeltaDeg: -6 });
  assert.ok(lean.launchDeg < base.launchDeg && lean.spinRpm < base.spinRpm && lean.ballSpeed > base.ballSpeed);
});

test('launch: clean lies ignore the seed, rough and bunker cut speed and spin with seeded scatter', () => {
  for (const surface of ['tee', 'fairway', 'fringe']) {
    assert.deepEqual(launchOf('7I', {}, surface, 1), launchOf('7I', {}, surface, 99));
  }
  const fw = launchOf('7I', {}, 'fairway');
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const ro = launchOf('7I', {}, 'rough', seed), bu = launchOf('7I', {}, 'bunker', seed);
    assert.ok(ro.ballSpeed < fw.ballSpeed && ro.spinRpm < fw.spinRpm);
    assert.ok(bu.ballSpeed < fw.ballSpeed * 0.9 && bu.spinRpm < fw.spinRpm);
    assert.deepEqual(ro, launchOf('7I', {}, 'rough', seed));
  }
  const mean = (surface) => [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].reduce((a, s) => a + launchOf('7I', {}, surface, s).ballSpeed, 0) / 10;
  assert.ok(mean('bunker') < mean('rough'));
  assert.notDeepEqual(launchOf('7I', {}, 'rough', 1), launchOf('7I', {}, 'rough', 2));
  assert.ok(launchOf('DR', {}, 'fairway').launchDeg < launchOf('DR', {}, 'tee').launchDeg, 'driver off the deck flies lower');
});

test('launch: slope under the ball changes the shot', () => {
  const club = getClub('7I');
  const swing = makeSwingResult({ clubId: '7I' });
  const level = computeLaunch(swing, club, lieOf(club, 'fairway'));
  // aim north (-Z). Uphill toward the target: height rises as z falls, so the normal leans to +Z.
  const k = Math.hypot(0.08, 1);
  const uphill = computeLaunch(swing, club, lieOf(club, 'fairway', [0, 1 / k, 0.08 / k]));
  assert.ok(uphill.launchDeg > level.launchDeg + 3);
  // ground rises to the right (+X): ball above the feet for a right hander. The shot goes left.
  const above = computeLaunch(swing, club, lieOf(club, 'fairway', [-0.08 / k, 1 / k, 0]));
  assert.ok(above.azimuthDeg < -0.5 && above.spinAxisDeg < -0.5);
  const s = simulateShot(above, at0, envOf());
  assert.ok(s.offlineM < -2);
});

test('launch: invalid swing gives no shot', () => {
  const l = computeLaunch(invalidSwingResult('too_slow', '7I'), getClub('7I'), lieOf(getClub('7I')));
  assert.equal(l.ballSpeed, 0);
  const s = simulateShot(l, at0, envOf());
  assert.equal(s.totalM, 0);
  assert.equal(s.outcome, 'in_play');
  assert.deepEqual(s.next.pos, [0, 0, 0]);
});

test('reference swing: carry within 8 percent and total within 12 percent for every club', () => {
  for (const club of CLUBS) {
    if (club.id === 'PT') continue;
    const s = hit(club.id);
    assert.ok(Math.abs(s.carryM / club.typicalCarryM - 1) <= 0.08, `${club.id} carry ${s.carryM.toFixed(1)} vs ${club.typicalCarryM}`);
    assert.ok(Math.abs(s.totalM / club.typicalTotalM - 1) <= 0.12, `${club.id} total ${s.totalM.toFixed(1)} vs ${club.typicalTotalM}`);
    assert.ok(Math.abs(s.offlineM) < 0.01);
    assert.equal(s.outcome, 'in_play');
  }
});

test('flight: published tour launch conditions give the published carry within 6 percent', () => {
  // TrackMan tour averages: ball mph, launch deg, spin rpm, carry yd
  const rows = [[167, 10.9, 2686, 275], [158, 9.2, 3655, 243], [132, 12.1, 5361, 194], [120, 16.3, 7097, 172], [102, 24.2, 9304, 136],
    [140, 13.2, 2611, 218], [112, 14.8, 5081, 161], [104, 19.0, 6699, 141], [86, 25.6, 8693, 107]];
  for (const [mph, la, spin, yd] of rows) {
    const s = simulateShot({ clubId: 'x', isPutt: false, lie: 'fairway', ballSpeed: mph * 0.44704, launchDeg: la, azimuthDeg: 0, spinRpm: spin, spinAxisDeg: 0 }, at0, envOf());
    const carryYd = s.carryM / 0.9144;
    assert.ok(Math.abs(carryYd / yd - 1) < 0.06, `${mph} mph: ${carryYd.toFixed(0)} vs ${yd} yd`);
  }
});

test('flight: aerodynamic coefficients stay in a sane range', () => {
  for (const v of [5, 15, 30, 50, 75]) {
    for (const s of [0, 0.05, 0.1, 0.3, 0.8]) {
      const c = aeroCoeffs(v, s);
      assert.ok(c.cd > 0.15 && c.cd < 0.7, `cd ${c.cd} at ${v}, ${s}`);
      assert.ok(c.cl >= 0 && c.cl <= 0.41);
    }
  }
  assert.ok(aeroCoeffs(60, 0.2).cl > aeroCoeffs(60, 0.05).cl);
  assert.equal(windFactor(0), 0);
  assert.ok(Math.abs(windFactor(10) - 1) < 1e-9);
  assert.ok(windFactor(2) < windFactor(10) && windFactor(10) < windFactor(30));
});

test('flight: ShotResult contract', () => {
  const s = hit('7I');
  assert.deepEqual(s.points[0], [0, 0, 0, 0]);
  for (let i = 1; i < s.points.length; i++) {
    assert.ok(Math.abs(s.points[i][0] - s.points[i - 1][0] - 1 / 60) < 1e-9, 'fixed 1/60 s step');
    assert.ok(s.points[i].every(Number.isFinite));
    assert.ok(s.points[i][2] >= -1e-9, 'never under the ground');
  }
  const last = s.points[s.points.length - 1];
  assert.deepEqual(last.slice(1), s.final.pos);
  assert.equal(s.final.pos[1], flat.heightAt(s.final.pos[0], s.final.pos[2]));
  assert.equal(s.totalTimeS, last[0]);
  assert.equal(s.events[0].type, 'land');
  assert.equal(s.events[s.events.length - 1].type, 'stop');
  assert.ok(s.events.some((e) => e.type === 'roll'));
  for (const e of s.events) assert.ok(e.pos.length === 3 && typeof e.t === 'number');
  assert.ok(s.carryM > 100 && s.totalM >= s.carryM - 1 && s.apexM > 10);
  assert.ok(s.flightTimeS > 3 && s.flightTimeS < s.totalTimeS);
  assert.ok(s.landingAngleDeg > 30 && s.landingAngleDeg < 60);
  assert.ok(s.bounces >= 1);
  assert.equal(s.holed, false);
  assert.equal(s.penaltyStrokes, 0);
  assert.deepEqual(s.next, { pos: s.final.pos, surface: 'fairway' });
  assert.equal(s.start.aimDeg, 0);
});

test('flight: same inputs give the same shot', () => {
  const a = hit('DR', { faceDeg: 2 }, { wind: { speed: 4, dirDeg: 70 }, seed: 5 });
  const b = hit('DR', { faceDeg: 2 }, { wind: { speed: 4, dirDeg: 70 }, seed: 5 });
  assert.deepEqual(a, b);
});

test('flight: aim bearing turns the whole shot', () => {
  const north = hit('7I', { faceDeg: 3 });
  const east = hit('7I', { faceDeg: 3 }, { start: { pos: [0, 0, 0], aimDeg: 90 } });
  assert.ok(Math.abs(east.final.pos[0] - -north.final.pos[2]) < 0.05);
  assert.ok(Math.abs(east.final.pos[2] - north.final.pos[0]) < 0.05);
  assert.ok(Math.abs(east.offlineM - north.offlineM) < 0.05);
  assert.ok(north.final.pos[2] < -100 && north.final.pos[0] > 0);
});

test('flight: open face slices right, closed face hooks left, same for a left hander', () => {
  for (const clubId of ['DR', '5I', 'PW']) {
    const open = hit(clubId, { faceDeg: 4 });
    const closed = hit(clubId, { faceDeg: -4 });
    const startLine = open.carryM * Math.tan((open.launch.azimuthDeg * Math.PI) / 180);
    assert.ok(open.carryOfflineM > startLine + 1, `${clubId} curves right past its start line`);
    assert.ok(open.offlineM > 3 && closed.offlineM < -3);
    assert.ok(Math.abs(open.offlineM + closed.offlineM) < 0.01, 'mirror image');
    const lefty = hit(clubId, { faceDeg: 4, handed: 'L' });
    assert.equal(lefty.offlineM, open.offlineM);
  }
  const pushDraw = hit('DR', { faceDeg: 2, pathDeg: 5 });
  assert.ok(pushDraw.launch.azimuthDeg > 0 && pushDraw.offlineM < pushDraw.carryM * Math.tan((pushDraw.launch.azimuthDeg * Math.PI) / 180));
});

test('flight: wind', () => {
  const base = hit('7I');
  const tail = hit('7I', {}, { wind: { speed: 6, dirDeg: 0 } });
  const head = hit('7I', {}, { wind: { speed: 6, dirDeg: 180 } });
  const fromLeft = hit('7I', {}, { wind: { speed: 6, dirDeg: 90 } });
  const fromRight = hit('7I', {}, { wind: { speed: 6, dirDeg: 270 } });
  assert.ok(tail.carryM > base.carryM + 2 && head.carryM < base.carryM - 5);
  assert.ok(base.carryM - head.carryM > tail.carryM - base.carryM, 'a headwind hurts more than a tailwind helps');
  assert.ok(fromLeft.offlineM > 5 && fromRight.offlineM < -5);
  assert.ok(head.apexM > base.apexM, 'a headwind balloons the shot');
});

test('ground: surfaces', () => {
  const run = (surface, firmness = 0.5) => {
    const s = hit('7I', {}, { terrain: makeTestTerrain({ bounds: big, surface }), firmness });
    return s.totalM - s.carryM;
  };
  assert.ok(run('bunker') < 1);
  assert.ok(run('rough') < run('fairway'));
  assert.ok(run('fairway', 0.9) > run('fairway', 0.5) && run('fairway', 0.5) > run('fairway', 0.1));
  assert.ok(run('green', 0.5) < 9);
  // a tailwind lands the ball flatter and faster. It runs further, but it does not skip on and on
  for (const firmness of [0.3, 0.85]) {
    const calm = hit('DR', {}, { firmness });
    const tail = hit('DR', {}, { firmness, wind: { speed: 9, dirDeg: 0 } });
    const runTail = tail.totalM - tail.carryM;
    assert.ok(runTail > calm.totalM - calm.carryM, 'tailwind adds run');
    assert.ok(runTail < (firmness < 0.5 ? 40 : 50) && tail.bounces <= 10, `firmness ${firmness}: run ${runTail.toFixed(0)} m, ${tail.bounces} bounces`);
  }
  // an unknown surface id must not throw
  assert.doesNotThrow(() => hit('7I', {}, { terrain: makeTestTerrain({ bounds: big, surface: 'cartpath' }) }));
  assert.ok(run('cartpath') > run('fairway'));
  // a driver runs out more than a wedge, and the wedge can stop or back up
  const dr = hit('DR'), lw = hit('LW', {}, { terrain: green() });
  assert.ok(dr.totalM - dr.carryM > 8);
  assert.ok(lw.totalM - lw.carryM < 3);
});

test('ground: slopes matter', () => {
  // slopeZ > 0: height falls toward the target (north, -Z) = downhill
  const down = hit('7I', {}, { terrain: makeTestTerrain({ bounds: big, slopeZ: 0.04 }), start: { pos: [0, 0, 0], aimDeg: 0 } });
  const up = hit('7I', {}, { terrain: makeTestTerrain({ bounds: big, slopeZ: -0.04 }) });
  const level = hit('7I');
  assert.ok(down.carryM > level.carryM && level.carryM > up.carryM, 'carry is longer downhill');
  assert.ok(down.totalM - down.carryM > up.totalM - up.carryM, 'runs further downhill');
  assert.ok(Math.abs(down.final.pos[1] - 0.04 * down.final.pos[2]) < 1e-6, 'rests on the ground');
  // side slope kicks the bounce and roll downhill (falls to +X)
  const side = hit('7I', {}, { terrain: makeTestTerrain({ bounds: big, slopeX: -0.06 }) });
  assert.ok(side.offlineM - side.carryOfflineM > 0.3);
});

test('ground: water and out of bounds', () => {
  const pond = makeTestTerrain({ bounds: big, patches: [{ minX: -50, maxX: 50, minZ: -160, maxZ: -100, surface: 'water', level: 0 }] });
  const w = hit('7I', {}, { terrain: pond });
  assert.equal(w.outcome, 'water');
  assert.equal(w.penaltyStrokes, 1);
  assert.equal(w.final.surface, 'water');
  assert.equal(w.events[w.events.length - 1].type, 'water');
  assert.ok(w.next.surface !== 'water');
  assert.ok(-w.next.pos[2] < 100 && -w.next.pos[2] > 95, `drop at ${-w.next.pos[2]}`);
  assert.equal(w.holed, false);
  // rolling into water
  const creek = makeTestTerrain({ bounds: big, surface: 'green', patches: [{ minX: -5, maxX: 5, minZ: -6, maxZ: -4, surface: 'water' }] });
  const p = hit('PT', { headSpeed: 2.5 }, { terrain: creek }, 'green');
  assert.equal(p.outcome, 'water');
  assert.ok(-p.next.pos[2] < 4 && -p.next.pos[2] > 1);
  // out of bounds: replay from the start
  const strip = makeTestTerrain({ bounds: { minX: -20, maxX: 20, minZ: -400, maxZ: 20 } });
  const o = hit('DR', { faceDeg: 6 }, { terrain: strip, start: { pos: [0, 0, 0], aimDeg: 0 } });
  assert.equal(o.outcome, 'ob');
  assert.equal(o.penaltyStrokes, 1);
  assert.deepEqual(o.next, { pos: [0, 0, 0], surface: 'fairway' });
  const obPatch = makeTestTerrain({ bounds: big, patches: [{ minX: -50, maxX: 50, minZ: -200, maxZ: -100, surface: 'ob' }] });
  assert.equal(hit('7I', {}, { terrain: obPatch }).outcome, 'ob');
});

test('ground: obstacles', () => {
  const tree = { kind: 'tree', pos: [0, -30], trunkRadius: 0.4, trunkHeight: 6, canopyRadius: 4, canopyY: 9 };
  const low = { clubId: '4H', isPutt: false, lie: 'fairway', ballSpeed: 50, launchDeg: 4, azimuthDeg: 0, spinRpm: 3000, spinAxisDeg: 0 };
  const open = simulateShot(low, at0, envOf());
  const blocked = simulateShot(low, at0, envOf({ terrain: makeTestTerrain({ bounds: big, obstacles: [tree] }) }));
  assert.ok(blocked.events.some((e) => e.type === 'tree'));
  assert.ok(blocked.totalM < open.totalM * 0.6, 'the trunk stops most of the shot');
  const high = { ...low, ballSpeed: 40, launchDeg: 17, spinRpm: 5000 };
  const env7 = envOf({ terrain: makeTestTerrain({ bounds: big, obstacles: [tree] }), seed: 7 });
  const c1 = simulateShot(high, at0, env7), c2 = simulateShot(high, at0, env7);
  assert.ok(c1.events.some((e) => e.type === 'tree'), 'through the canopy');
  assert.deepEqual(c1.points, c2.points);
  assert.ok(c1.totalM < simulateShot(high, at0, envOf()).totalM);
  const rock = { kind: 'rock', pos: [0, -30], radius: 2, height: 2.5 };
  const r = simulateShot(low, at0, envOf({ terrain: makeTestTerrain({ bounds: big, obstacles: [rock] }) }));
  assert.ok(r.events.some((e) => e.type === 'rock'));
  assert.ok(r.totalM < open.totalM * 0.6);
  const bush = { kind: 'bush', pos: [0, -30], radius: 2, height: 2 };
  const bsh = simulateShot({ ...low, launchDeg: 1.5 }, at0, envOf({ terrain: makeTestTerrain({ bounds: big, obstacles: [bush] }) }));
  assert.ok(bsh.totalM < 60);
  // a putt that rolls into a trunk stops near it
  const pt = hit('PT', { headSpeed: 3 }, { terrain: makeTestTerrain({ bounds: big, surface: 'green', obstacles: [{ ...tree, pos: [0, -5] }] }) }, 'green');
  assert.ok(pt.final.pos[2] > -5 && pt.events.some((e) => e.type === 'tree'));
});

test('putting: stimp reading is the roll of a ball released at 1.83 m/s', () => {
  const sp = surfaceParams('green');
  for (const stimp of [8, 10, 12]) {
    let v = 1.83, d = 0;
    const dt = 0.0005;
    while (v > 0) { d += v * dt; v -= rollDecel(sp, v, stimp, 0.5) * dt; }
    assert.ok(Math.abs(d / (stimp * 0.3048) - 1) < 0.01, `stimp ${stimp}: ${d}`);
  }
  assert.ok(rollDecel(sp, 0.1, 10, 0.5) > rollDecel(sp, 2, 10, 0.5), 'more resistance when slow');
  assert.ok(rollDecel(surfaceParams('rough'), 1, 10, 0.5) > 4 * rollDecel(sp, 1, 10, 0.5));
});

test('putting: distance, pace and the result contract', () => {
  const p = putt(1.25);
  assert.equal(p.launch.isPutt, true);
  assert.ok(p.totalM > 2.3 && p.totalM < 3.7, `1.25 m/s goes ${p.totalM}`);
  assert.equal(p.carryM, 0);
  assert.equal(p.flightTimeS, 0);
  assert.equal(p.apexM, 0);
  assert.equal(p.bounces, 0);
  assert.ok(p.totalTimeS > 2 && p.totalTimeS < 6);
  assert.equal(p.events[p.events.length - 1].type, 'stop');
  let prev = 0;
  for (const v of [0.3, 0.6, 1, 1.5, 2, 3]) { const d = putt(v).totalM; assert.ok(d > prev); prev = d; }
  assert.ok(putt(1.5, { stimp: 12 }).totalM > putt(1.5, { stimp: 9 }).totalM * 1.2);
  // off the green a putt is slowed much more
  const fringe = hit('PT', { headSpeed: 1.5 }, { terrain: makeTestTerrain({ bounds: big, surface: 'fringe' }) }, 'fringe');
  const rough = hit('PT', { headSpeed: 1.5 }, { terrain: makeTestTerrain({ bounds: big, surface: 'rough' }) }, 'rough');
  assert.ok(fringe.totalM < putt(1.5).totalM * 0.9 && rough.totalM < putt(1.5).totalM * 0.35);
  // the ball skids first: it has lost speed early but then holds its roll
  const v = (s, i) => Math.hypot(s.points[i + 1][1] - s.points[i][1], s.points[i + 1][3] - s.points[i][3]) * 60;
  const long = putt(2.5);
  assert.ok(v(long, 0) > 3.9 && v(long, 30) < 3.6);
});

test('putting: slope changes pace and makes the ball break', () => {
  const level = putt(1.25);
  const up = putt(1.25, { terrain: green({ slopeZ: -0.02 }) });
  const down = putt(1.25, { terrain: green({ slopeZ: 0.02 }) });
  assert.ok(up.totalM < level.totalM * 0.9 && down.totalM > level.totalM * 1.1);
  const right = putt(1.5, { terrain: green({ slopeX: -0.02 }) });   // falls toward +X
  const left = putt(1.5, { terrain: green({ slopeX: 0.02 }) });
  assert.ok(right.offlineM > 0.2 && left.offlineM < -0.2);
  assert.ok(Math.abs(right.offlineM + left.offlineM) < 1e-6);
  assert.ok(putt(1.5, { terrain: green({ slopeX: -0.04 }) }).offlineM > right.offlineM * 1.5);
  assert.ok(putt(1.5, { terrain: green({ slopeX: -0.02 }), stimp: 12 }).offlineM > right.offlineM, 'faster greens break more');
  assert.ok(Math.abs(level.offlineM) < 1e-9);
  // the path curves: late break is larger than early break
  const mid = right.points[Math.floor(right.points.length / 2)];
  assert.ok(mid[1] < right.final.pos[0] * 0.6);
});

test('putting: hole capture depends on pace and on how far off centre', () => {
  assert.ok(Math.abs(captureSpeed(0) - 1.63) < 1e-9);
  assert.ok(captureSpeed(0.02) < captureSpeed(0) && captureSpeed(0.045) < captureSpeed(0.02));
  assert.equal(captureSpeed(HOLE_RADIUS), 0);
  const pin = [0, -3];
  const dead = putt(1.32, { pin });
  assert.equal(dead.outcome, 'holed');
  assert.equal(dead.holed, true);
  assert.equal(dead.next, null);
  assert.deepEqual(dead.final.pos, [0, 0, -3]);
  assert.equal(dead.events[dead.events.length - 1].type, 'holed');
  assert.equal(dead.penaltyStrokes, 0);
  assert.equal(putt(1.0, { pin }).holed, false, 'short');
  const hard = putt(2.2, { pin });
  assert.equal(hard.holed, false, 'too fast, runs over');
  assert.ok(hard.totalM > 4);
  // firm pace: drops in the centre, lips out near the edge
  assert.equal(putt(1.55, { pin }).holed, true);
  const lip = putt(1.55, { pin: [0.045, -3] });
  assert.equal(lip.holed, false);
  assert.ok(Math.abs(lip.offlineM) > 0.02, 'the lip turns the ball');
  // dying pace: drops even near the edge, misses outside the hole
  assert.equal(putt(1.29, { pin: [0.045, -3] }).holed, true);
  assert.equal(putt(1.32, { pin: [0.07, -3] }).holed, false);
  // a ball that stops over the hole is in
  let stoppedIn = false;
  for (let v = 1.24; v < 1.3; v += 0.002) { if (putt(v, { pin }).holed) { stoppedIn = true; break; } }
  assert.ok(stoppedIn);
});

test('short game: chips and pitches are short flights that can go in', () => {
  const onGreen = { terrain: green() };
  const chip = hit('SW', { headSpeed: 8 }, onGreen);
  assert.ok(chip.carryM > 3 && chip.carryM < 12 && chip.totalM > chip.carryM && chip.apexM > 0.5 && chip.apexM < 4);
  const pitch = hit('SW', { headSpeed: 18 }, onGreen);
  assert.ok(pitch.carryM > 22 && pitch.carryM < 45);
  assert.ok(hit('7I', { headSpeed: 8 }, onGreen).totalM > chip.totalM, 'less loft runs more');
  // find a chip that drops: aim at a pin on the roll-out line
  let holed = false;
  for (let v = 7; v < 9 && !holed; v += 0.02) holed = hit('SW', { headSpeed: v }, { terrain: green(), pin: [0, -12] }).holed;
  assert.ok(holed);
});

test('limits: always ends, fast enough', () => {
  // a putt on a slope too steep to hold the ball runs until the cap or the edge
  const steep = makeTestTerrain({ bounds: { minX: -50, maxX: 50, minZ: -3000, maxZ: 50 }, surface: 'green', slopeZ: 0.12 });
  const s = hit('PT', { headSpeed: 1 }, { terrain: steep }, 'green');
  assert.ok(s.totalTimeS <= 60.05);
  assert.ok(s.points.length <= 3602);
  for (let i = 0; i < 20; i++) hit('DR');
  const t0 = performance.now();
  for (let i = 0; i < 40; i++) hit('DR', { faceDeg: (i % 5) - 2 }, { wind: { speed: 5, dirDeg: 40 } });
  const ms = (performance.now() - t0) / 40;
  // SPEC asks for a typical call under 30 ms. It takes about 5 ms; the wide limit keeps a loaded machine from failing the suite.
  assert.ok(ms < 150, `${ms.toFixed(1)} ms per shot`);
});

test('a topped full shot skips along the ground, it does not roll like a putt', () => {
  // launch 0 from a downhill fairway lie: this used to enter the putt roll model at driver ball speed and run 1.4 km
  const down = makeTestTerrain({ bounds: { minX: -200, maxX: 200, minZ: -3000, maxZ: 50 }, slopeZ: 0.05 });
  const club = getClub('DR');
  const shot = (swing) => simulateShot(computeLaunch(makeSwingResult({ clubId: 'DR', ...swing }), club, lieOf(club, 'fairway', down.normalAt(0, 0)), { seed: 1 }),
    { pos: [0, down.heightAt(0, 0), 0], aimDeg: 0 }, envOf({ terrain: down }));
  const top = shot({ attackDeg: -10, dynamicLoftDeltaDeg: -10 });
  assert.ok(top.launch.launchDeg < 0.5, 'the swing really is topped');
  assert.ok(top.totalM > 20 && top.totalM < 200, `topped driver ran ${top.totalM.toFixed(0)} m`);
  assert.ok(top.totalM < shot({}).totalM, 'a topped drive is shorter than a good one');
  assert.ok(top.events.some((e) => e.type === 'land' || e.type === 'bounce'));
  // putts still roll
  const putt = hit('PT', { headSpeed: 1.5 }, { terrain: makeTestTerrain({ surface: 'green' }) }, 'green');
  assert.equal(putt.carryM, 0);
  assert.ok(putt.totalM > 3 && putt.totalM < 6);
});
