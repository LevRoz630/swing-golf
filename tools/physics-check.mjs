// Owner: ball-physics. Run: node tools/physics-check.mjs
// Prints what the ball physics does and compares it with published numbers.
// Exits with code 1 when a check marked PASS/FAIL fails.
//
// Published data used here: TrackMan PGA Tour and LPGA Tour averages (club speed, attack angle,
// ball speed, launch angle, spin rate, max height, land angle, carry), the table TrackMan
// published before its 2023 update. Speeds in mph and distances in yards in the source.

import { simulateShot } from '../public/js/physics/flight.js';
import { computeLaunch } from '../public/js/physics/launch.js';
import { captureSpeed } from '../public/js/physics/ground.js';
import { makeTestTerrain } from '../public/js/physics/test-terrain.js';
import { CLUBS, getClub } from '../public/js/shared/clubs.js';
import { makeSwingResult } from '../public/js/shared/contracts.js';

const MPH = 0.44704, YD = 0.9144;
// [club, club mph, attack deg, ball mph, launch deg, spin rpm, height yd, land deg, carry yd]
const PGA = [
  ['DR', 113, -1.3, 167, 10.9, 2686, 32, 38, 275], ['3W', 107, -2.9, 158, 9.2, 3655, 30, 43, 243],
  ['5W', 103, -3.3, 152, 9.4, 4350, 31, 47, 230], ['4I', 96, -3.4, 137, 11.0, 4836, 28, 48, 203],
  ['5I', 94, -3.7, 132, 12.1, 5361, 31, 49, 194], ['6I', 92, -4.1, 127, 14.1, 6231, 30, 50, 183],
  ['7I', 90, -4.3, 120, 16.3, 7097, 32, 50, 172], ['8I', 87, -4.5, 115, 18.1, 7998, 31, 50, 160],
  ['9I', 85, -4.7, 109, 20.4, 8647, 30, 51, 148], ['PW', 83, -5.0, 102, 24.2, 9304, 29, 52, 136],
];
const LPGA = [
  ['DR', 94, 3.0, 140, 13.2, 2611, 25, 37, 218], ['3W', 90, -0.9, 132, 11.2, 2704, 23, 39, 195],
  ['5W', 88, -1.8, 128, 12.1, 4501, 26, 43, 185], ['4I', 80, -1.7, 116, 14.3, 4801, 24, 43, 169],
  ['5I', 79, -1.9, 112, 14.8, 5081, 23, 45, 161], ['6I', 78, -2.3, 109, 17.1, 5943, 25, 46, 152],
  ['7I', 76, -2.3, 104, 19.0, 6699, 26, 47, 141], ['8I', 74, -3.1, 100, 20.8, 7494, 25, 47, 130],
  ['9I', 72, -3.1, 93, 23.9, 7589, 26, 47, 119], ['PW', 70, -2.8, 86, 25.6, 8693, 23, 48, 107],
];
const TOUR_TO_CLUB = { '4I': '4H' };   // the 22 degree hybrid stands in for a 4 iron

let failed = 0;
const check = (ok) => { if (!ok) failed++; return ok ? 'PASS' : 'FAIL'; };
const f = (v, d = 0, w = 0) => v.toFixed(d).padStart(w);
const pct = (a, b) => `${a >= b ? '+' : ''}${((a / b - 1) * 100).toFixed(1)}%`.padStart(7);
const big = { minX: -400, maxX: 400, minZ: -700, maxZ: 100 };
const flat = makeTestTerrain({ bounds: big });
const calm = { speed: 0, dirDeg: 0 };
const envOf = (o = {}) => ({ terrain: flat, wind: calm, pin: null, stimp: 10, firmness: 0.5, seed: 1, ...o });
const at0 = { pos: [0, 0, 0], aimDeg: 0 };
const lieOf = (club, surface) => ({ surface: surface || (club.id === 'DR' ? 'tee' : 'fairway'), normal: [0, 1, 0], aimDeg: 0 });
const hit = (clubId, swing = {}, env = {}, surface) => {
  const club = getClub(clubId);
  const launch = computeLaunch(makeSwingResult({ clubId, ...swing }), club, lieOf(club, surface), { seed: env.seed || 1 });
  return simulateShot(launch, at0, envOf(env));
};
const title = (s) => console.log(`\n=== ${s} ===`);

// ---------------------------------------------------------------------------------------------
title('1. Flight model alone: published tour launch conditions in, carry out (yards)');
console.log('tour club  ball mph  launch  spin   | carry  published   diff | height  pub | land  pub');
for (const [name, set] of [['PGA ', PGA], ['LPGA', LPGA]]) {
  for (const r of set) {
    const launch = { clubId: r[0], isPutt: false, lie: 'fairway', ballSpeed: r[3] * MPH, launchDeg: r[4], azimuthDeg: 0, spinRpm: r[5], spinAxisDeg: 0 };
    const s = simulateShot(launch, at0, envOf());
    const c = s.carryM / YD;
    const odd = name === 'LPGA' && r[0] === '3W' ? '  (published spin looks low for this club)' : '';
    console.log(`${name} ${r[0].padEnd(3)}   ${f(r[3], 0, 5)}    ${f(r[4], 1, 5)}  ${f(r[5], 0, 5)}  | ${f(c, 0, 5)}  ${f(r[8], 0, 6)}   ${pct(c, r[8])} | ${f(s.apexM / YD, 0, 5)}  ${f(r[6], 0, 3)} | ${f(s.landingAngleDeg, 0, 4)}  ${f(r[7], 0, 3)}${odd}`);
  }
}

// ---------------------------------------------------------------------------------------------
title('2. Whole chain at tour speeds: head speed and attack angle in (yards, mph)');
console.log('Shaft lean is solved so the launch angle equals the published one. Ball speed, spin and carry are then predictions.');
console.log('tour club   head mph attack | ball mph  pub | spin   pub  | carry  pub    diff');
for (const [name, set] of [['PGA ', PGA], ['LPGA', LPGA]]) {
  for (const r of set) {
    const club = getClub(TOUR_TO_CLUB[r[0]] || r[0]);
    const mk = (lean) => computeLaunch(makeSwingResult({ clubId: club.id, headSpeed: r[1] * MPH, attackDeg: r[2], dynamicLoftDeltaDeg: lean }), club, lieOf(club), { seed: 1 });
    let lo = -25, hi = 15;
    for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (mk(mid).launchDeg < r[4]) lo = mid; else hi = mid; }
    const launch = mk((lo + hi) / 2);
    const s = simulateShot(launch, at0, envOf());
    const c = s.carryM / YD;
    console.log(`${name} ${r[0].padEnd(3)}(${club.id})  ${f(r[1], 0, 4)}   ${f(r[2], 1, 5)} | ${f(launch.ballSpeed / MPH, 0, 6)}  ${f(r[3], 0, 4)} | ${f(launch.spinRpm, 0, 5)} ${f(r[5], 0, 5)} | ${f(c, 0, 5)} ${f(r[8], 0, 4)} ${pct(c, r[8])}`);
  }
}

// ---------------------------------------------------------------------------------------------
title('3. Reference amateur (driver 40 m/s), square swing, fairway lie (driver on a tee), calm, flat (metres)');
console.log('club  head  ball  smash launch  spin  | carry typical   diff      | total typical   diff      | apex land  run');
for (const club of CLUBS) {
  if (club.id === 'PT') continue;
  const s = hit(club.id);
  const l = s.launch;
  const okC = Math.abs(s.carryM / club.typicalCarryM - 1) <= 0.08;
  const okT = Math.abs(s.totalM / club.typicalTotalM - 1) <= 0.12;
  console.log(`${club.id.padEnd(3)}  ${f(club.refHeadSpeed, 1, 5)} ${f(l.ballSpeed, 1, 5)}  ${f(l.smash, 2)} ${f(l.launchDeg, 1, 5)}  ${f(l.spinRpm, 0, 5)} | ${f(s.carryM, 0, 5)}  ${f(club.typicalCarryM, 0, 5)} ${pct(s.carryM, club.typicalCarryM)} ${check(okC)} | ${f(s.totalM, 0, 5)}  ${f(club.typicalTotalM, 0, 5)} ${pct(s.totalM, club.typicalTotalM)} ${check(okT)} | ${f(s.apexM, 0, 4)} ${f(s.landingAngleDeg, 0, 4)} ${f(s.totalM - s.carryM, 1, 5)}`);
}

// ---------------------------------------------------------------------------------------------
title('4. Same swing, other speeds: carry / total in metres');
const speeds = [0.5, 0.7, 0.85, 1.0, 1.15, 1.25];
console.log(`club  ${speeds.map((k) => `${Math.round(k * 100)}%`.padStart(9)).join(' ')}   (100% = reference head speed, 125% of 40 m/s = 50 m/s, tour driver speed)`);
for (const club of CLUBS) {
  if (club.id === 'PT') continue;
  console.log(`${club.id.padEnd(3)}   ${speeds.map((k) => { const s = hit(club.id, { headSpeed: club.refHeadSpeed * k }); return `${f(s.carryM, 0, 4)}/${f(s.totalM, 0, 3)}`.padStart(9); }).join(' ')}`);
}

// ---------------------------------------------------------------------------------------------
title('5. Face and path (degrees, + = right of the target line). Right and left handers use the same signs');
console.log('club face path | start  axis  side spin | at landing  at rest | curve  check');
for (const clubId of ['DR', '7I']) {
  const rows = [
    [0, 0, 'straight', (s, c) => Math.abs(s.offlineM) < 0.5],
    [4, 0, 'open face: starts right, slices right', (s, c) => s.offlineM > 5 && c > 2],
    [-4, 0, 'closed face: starts left, hooks left', (s, c) => s.offlineM < -5 && c < -2],
    [0, -4, 'path left, face square: fade', (s, c) => c > 2],
    [0, 4, 'path right, face square: draw', (s, c) => c < -2],
    [2, 5, 'push draw: starts right, curves left', (s, c) => s.launch.azimuthDeg > 0 && c < -2],
    [-2, -5, 'pull fade: starts left, curves right', (s, c) => s.launch.azimuthDeg < 0 && c > 2],
  ];
  for (const [face, path, label, test] of rows) {
    const s = hit(clubId, { faceDeg: face, pathDeg: path });
    const curve = s.carryOfflineM - s.carryM * Math.tan((s.launch.azimuthDeg * Math.PI) / 180);
    console.log(`${clubId.padEnd(3)}  ${f(face, 0, 3)}  ${f(path, 0, 3)} | ${f(s.launch.azimuthDeg, 1, 5)} ${f(s.launch.spinAxisDeg, 1, 5)}  ${f(s.launch.sideSpinRpm, 0, 6)}   | ${f(s.carryOfflineM, 1, 8)}  ${f(s.offlineM, 1, 8)} | ${f(curve, 1, 6)} ${check(test(s, curve))}  ${label}`);
  }
}
{
  const r = hit('DR', { faceDeg: 4, handed: 'R' }), l = hit('DR', { faceDeg: 4, handed: 'L' });
  console.log(`Left hander with the same numbers lands in the same place: ${check(r.offlineM === l.offlineM)}`);
}

// ---------------------------------------------------------------------------------------------
title('6. Wind (m/s at 10 m height). Aim is north, so dirDeg 0 is a tailwind');
console.log('club wind             | carry  total  offline');
for (const clubId of ['DR', '7I', 'SW']) {
  const base = hit(clubId);
  for (const [label, wind] of [['calm', calm], ['5 tail', { speed: 5, dirDeg: 0 }], ['5 head', { speed: 5, dirDeg: 180 }], ['10 head', { speed: 10, dirDeg: 180 }], ['5 from the left', { speed: 5, dirDeg: 90 }]]) {
    const s = hit(clubId, {}, { wind });
    let ok = true;
    if (label.includes('tail')) ok = s.carryM > base.carryM;
    if (label.includes('head')) ok = s.carryM < base.carryM;
    if (label.includes('left')) ok = s.offlineM > 1;
    console.log(`${clubId.padEnd(3)}  ${label.padEnd(16)} | ${f(s.carryM, 0, 5)}  ${f(s.totalM, 0, 5)}  ${f(s.offlineM, 1, 6)}  ${label === 'calm' ? '' : check(ok)}`);
  }
}

// ---------------------------------------------------------------------------------------------
title('7. Lies and landing surfaces');
console.log('7 iron from each lie, five seeds: carry min to max (metres), mean spin');
for (const surface of ['fairway', 'fringe', 'waste', 'rough', 'bunker']) {
  const shots = [1, 2, 3, 4, 5].map((seed) => hit('7I', {}, { seed }, surface));
  const cs = shots.map((s) => s.carryM);
  const spin = shots.reduce((a, s) => a + s.launch.spinRpm, 0) / shots.length;
  console.log(`  ${surface.padEnd(8)} ${f(Math.min(...cs), 0, 4)} to ${f(Math.max(...cs), 0, 4)}   spin ${f(spin, 0, 5)}   offline ${shots.map((s) => f(s.offlineM, 1)).join(' ')}`);
}
{
  const fw = hit('7I', {}, {}, 'fairway'), ro = hit('7I', {}, {}, 'rough'), bu = hit('7I', {}, {}, 'bunker');
  console.log(`  rough shorter and less spin than fairway: ${check(ro.carryM < fw.carryM && ro.launch.spinRpm < fw.launch.spinRpm)}   bunker shorter than rough: ${check(bu.carryM < ro.carryM)}`);
}
console.log('7 iron landing on each surface: run after landing (metres), bounces');
const runs = {};
for (const surface of ['fairway', 'green', 'fringe', 'rough', 'bunker', 'waste']) {
  for (const firmness of [0.2, 0.5, 0.9]) {
    const terrain = makeTestTerrain({ bounds: big, surface });
    const s = hit('7I', {}, { terrain, firmness });
    runs[`${surface}:${firmness}`] = s.totalM - s.carryM;
    if (firmness === 0.2) process.stdout.write(`  ${surface.padEnd(8)}`);
    process.stdout.write(`  firmness ${firmness}: ${f(s.totalM - s.carryM, 1, 5)} m, ${s.bounces} bounces`);
    if (firmness === 0.9) process.stdout.write('\n');
  }
}
console.log(`  bunker stops shortest: ${check(runs['bunker:0.5'] < 1.5 && runs['bunker:0.5'] < runs['rough:0.5'])}   rough shorter than fairway: ${check(runs['rough:0.5'] < runs['fairway:0.5'])}   firm runs further than soft: ${check(runs['fairway:0.9'] > runs['fairway:0.2'])}`);
// Run with a tailwind. A flat, fast landing must not skip on for ever, least of all on soft ground.
{
  const parts = [];
  let okTail = true;
  for (const firmness of [0.3, 0.5, 0.85]) {
    const c = hit('DR', {}, { firmness });
    const w = hit('DR', {}, { firmness, wind: { speed: 9, dirDeg: 0 } });
    const run = w.totalM - w.carryM;
    parts.push(`firmness ${firmness}: calm ${f(c.totalM - c.carryM)} m, tailwind ${f(run)} m in ${w.bounces} bounces`);
    if (!(run < (firmness < 0.6 ? 40 : 50) && run > c.totalM - c.carryM && w.bounces <= 10)) okTail = false;
  }
  console.log(`Driver run with a 9 m/s tailwind\n  ${parts.join('\n  ')}\n  tailwind adds run but under 40 m on soft and 50 m on firm ground: ${check(okTail)}`);
}
{
  const water = makeTestTerrain({ bounds: big, patches: [{ minX: -50, maxX: 50, minZ: -160, maxZ: -100, surface: 'water', level: 0 }] });
  const s = hit('7I', {}, { terrain: water });
  console.log(`  7 iron into a pond from 100 to 160 m: outcome ${s.outcome}, penalty ${s.penaltyStrokes}, next from ${f(-s.next.pos[2], 1)} m on ${s.next.surface}  ${check(s.outcome === 'water' && s.next.surface !== 'water' && -s.next.pos[2] < 100 && -s.next.pos[2] > 95)}`);
  const narrow = makeTestTerrain({ bounds: { minX: -20, maxX: 20, minZ: -400, maxZ: 20 } });
  const o = hit('DR', { faceDeg: 6 }, { terrain: narrow });
  console.log(`  sliced driver out of a 40 m wide strip: outcome ${o.outcome}, penalty ${o.penaltyStrokes}, next from the start  ${check(o.outcome === 'ob' && o.next.pos[2] === 0)}`);
}

// ---------------------------------------------------------------------------------------------
title('8. Short game: sand wedge at part speeds (metres)');
console.log('head m/s | ball  launch  spin | carry  total  apex');
for (const v of [4, 8, 12, 16, 20, 25, 31]) {
  const s = hit('SW', { headSpeed: v }, { terrain: makeTestTerrain({ bounds: big, surface: 'green' }) });
  console.log(`  ${f(v, 0, 4)}   | ${f(s.launch.ballSpeed, 1, 5)} ${f(s.launch.launchDeg, 1, 5)} ${f(s.launch.spinRpm, 0, 6)} | ${f(s.carryM, 1, 5)}  ${f(s.totalM, 1, 5)} ${f(s.apexM, 1, 5)}`);
}

// ---------------------------------------------------------------------------------------------
title('9. Putting');
const green = (o = {}) => makeTestTerrain({ bounds: big, surface: 'green', ...o });
const putt = (headSpeed, env = {}, swing = {}) => hit('PT', { headSpeed, ...swing }, { terrain: green(), ...env }, 'green');
console.log('Flat green. Distance in metres for each putter head speed (ball speed = 1.7 x head speed)');
console.log('head m/s   stimp 8   stimp 10   stimp 12   time at stimp 10');
for (const v of [0.4, 0.7, 1.0, 1.25, 1.5, 2.0, 2.5]) {
  const d = [8, 10, 12].map((stimp) => putt(v, { stimp }));
  console.log(`  ${f(v, 2, 5)}    ${f(d[0].totalM, 2, 6)}    ${f(d[1].totalM, 2, 6)}     ${f(d[2].totalM, 2, 6)}     ${f(d[1].totalTimeS, 1, 5)} s`);
}
{
  const up = putt(1.25, { terrain: green({ slopeZ: -0.02 }) }), down = putt(1.25, { terrain: green({ slopeZ: 0.02 }) }), level = putt(1.25);
  console.log(`Same stroke on a 2 percent slope: uphill ${f(up.totalM, 2)} m, flat ${f(level.totalM, 2)} m, downhill ${f(down.totalM, 2)} m  ${check(up.totalM < level.totalM && level.totalM < down.totalM)}`);
  console.log('Break across a side slope (green falls to the right), stimp 10:');
  for (const slope of [0.01, 0.02, 0.03]) {
    const row = [1.0, 1.5, 2.0].map((v) => { const s = putt(v, { terrain: green({ slopeX: -slope }) }); return `${f(-s.final.pos[2], 1)} m long, ${f(s.offlineM, 2)} m right`; });
    console.log(`  ${f(slope * 100, 0)} percent: ${row.join('   |   ')}`);
  }
  const b1 = putt(1.5, { terrain: green({ slopeX: -0.01 }) }), b3 = putt(1.5, { terrain: green({ slopeX: -0.03 }) });
  console.log(`  ball breaks downhill and more on a steeper slope: ${check(b1.offlineM > 0.05 && b3.offlineM > b1.offlineM * 2)}`);
  const fast = putt(1.5, { terrain: green({ slopeX: -0.02 }), stimp: 12 }), slow = putt(1.5, { terrain: green({ slopeX: -0.02 }), stimp: 8 });
  console.log(`  2 percent, same stroke: stimp 8 breaks ${f(slow.offlineM, 2)} m, stimp 12 breaks ${f(fast.offlineM, 2)} m  ${check(fast.offlineM > slow.offlineM)}`);
}
console.log('Hole capture. A 3 m straight putt at the hole, by pace (how far past the ball would stop) and by miss distance from the centre');
console.log(`  capture speed limit: centre ${f(captureSpeed(0), 2)} m/s, 2 cm off ${f(captureSpeed(0.02), 2)}, 4 cm off ${f(captureSpeed(0.04), 2)}, 5 cm off ${f(captureSpeed(0.05), 2)} m/s`);
{
  const paces = [];
  for (let i = 0; i < 12; i++) paces.push(1.15 + 0.07 * i);
  const header = paces.map((v) => f(putt(v).totalM - 3, 1, 5)).join('');
  console.log(`  past the hole (m):${header}`);
  let centreSlowIn = false, centreFastOut = false, edgeNeedsSlower = true, prevMax = Infinity;
  for (const off of [0, 0.02, 0.04, 0.05, 0.06]) {
    let row = '';
    let maxIn = -Infinity;
    paces.forEach((v) => {
      const s = putt(v, { pin: [off, -3] });
      const short = s.totalM < 3 - 0.06 && !s.holed;
      row += (s.holed ? 'in' : short ? 'short' : 'out').padStart(5);
      if (s.holed) maxIn = v;
      if (off === 0 && s.holed) centreSlowIn = true;
      if (off === 0 && v > 1.85 && !s.holed) centreFastOut = true;
    });
    if (maxIn > prevMax) edgeNeedsSlower = false;
    prevMax = maxIn;
    console.log(`  ${f(off * 100, 0, 2)} cm off centre:  ${row}`);
  }
  console.log(`  centre putt at good pace drops: ${check(centreSlowIn)}   far too hard runs over: ${check(centreFastOut)}   off centre needs less pace: ${check(edgeNeedsSlower)}`);
}

// ---------------------------------------------------------------------------------------------
title('10. Repeatable and fast');
{
  const tree = makeTestTerrain({ bounds: big, obstacles: [{ kind: 'tree', pos: [0, -60], trunkRadius: 0.3, trunkHeight: 4, canopyRadius: 6, canopyY: 19 }] });
  const a = hit('7I', {}, { terrain: tree, seed: 7 }), b2 = hit('7I', {}, { terrain: tree, seed: 7 }), c = hit('7I', {}, { terrain: tree, seed: 8 });
  const same = JSON.stringify(a.points) === JSON.stringify(b2.points);
  console.log(`7 iron through a tree canopy at 60 m: total ${f(a.totalM, 1)} m with seed 7, ${f(c.totalM, 1)} m with seed 8, tree event: ${a.events.some((e) => e.type === 'tree')}`);
  console.log(`same seed gives the same shot: ${check(same)}   the tree costs distance: ${check(a.totalM < 120)}`);
  for (let i = 0; i < 30; i++) hit('DR');
  const t0 = performance.now();
  for (let i = 0; i < 100; i++) hit('DR', { faceDeg: (i % 5) - 2 });
  const ms = (performance.now() - t0) / 100;
  const t1 = performance.now();
  for (let i = 0; i < 100; i++) putt(2.5);
  const msP = (performance.now() - t1) / 100;
  console.log(`time per driver shot ${f(ms, 1)} ms, per long putt ${f(msP, 1)} ms on an analytic test terrain  ${check(ms < 30 && msP < 30)}`);
  const s = hit('DR');
  const dts = s.points.slice(1).map((p, i) => p[0] - s.points[i][0]);
  console.log(`points: ${s.points.length}, step ${f(Math.min(...dts), 4)} to ${f(Math.max(...dts), 4)} s, first at start: ${check(s.points[0][1] === 0 && s.points[0][3] === 0)}, last at rest: ${check(s.points[s.points.length - 1][3] === s.final.pos[2])}`);
}

console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll checks passed.');
process.exitCode = failed ? 1 : 0;
