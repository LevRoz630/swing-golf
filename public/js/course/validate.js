// Owner: courses-render. Private helper. Pure.
// Checks course data and terrain. Used by check.mjs and tests/course.test.mjs.

import { SURFACE, SURFACES } from '../shared/constants.js';
import { pointInPolygon, distToPolygonEdge, groundDist } from '../shared/geom.js';
import { getClub } from '../shared/clubs.js';
import { createTerrain } from './terrain.js';
import { pathLength, pathPoint, routedCenterline, surfaceExact } from './build.js';

export const PAR_LENGTH = { 3: [110, 200], 4: [250, 410], 5: [430, 510] };
export const WIND_RANGE = { links: [5, 9], parkland: [1, 3], canyon: [2, 5] };
export const MAX_TRIANGLES = 150000;
// Reference player, read from shared/clubs.js so the check follows the clubs: driver total from the tee,
// 3 wood total from the ground. (These were fixed at 220 and 200 and went stale when the clubs were retuned
// to 203 and 189, which let two par 4 holes through that needed three full shots.)
export const TEE_SHOT_M = getClub('DR').typicalTotalM, GROUND_SHOT_M = getClub('3W').typicalTotalM;
const ROLL_M = 12;

const slopePct = (n) => (Math.hypot(n[0], n[2]) / n[1]) * 100;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const polys = (hole) => [
  ['teeBox', hole.teeBox], ['green', hole.green.polygon],
  ...hole.fairway.map((p, i) => [`fairway ${i}`, p]),
  ...hole.bunkers.map((b, i) => [`bunker ${i}`, b.polygon]),
  ...hole.water.map((w, i) => [`water ${i}`, w.polygon]),
  ...hole.waste.map((p, i) => [`waste ${i}`, p]),
  ...hole.ob.map((p, i) => [`ob ${i}`, p]),
];

// Fewest shots of the reference player along the centerline from the tee to the green.
// A shot may fly over anything but must come down and roll out on playable ground.
export function shotsToGreen(hole, terrain) {
  const line = hole.centerline;
  const L = pathLength(line);
  const n = Math.floor(L);
  const ok = new Uint8Array(n + 1);
  let carry = 0, longestCarry = 0;
  for (let s = 0; s <= n; s++) {
    const p = pathPoint(line, s === n ? L : s);
    const surf = terrain.surfaceAt(p.x, p.z);
    ok[s] = surf !== SURFACE.WATER && surf !== SURFACE.OB && surf !== SURFACE.BUNKER ? 1 : 0;
    if (surf === SURFACE.WATER || surf === SURFACE.OB) { carry++; if (carry > longestCarry) longestCarry = carry; } else carry = 0;
  }
  const bad = new Int32Array(n + 2);   // prefix count of unplayable metres
  for (let s = 0; s <= n; s++) bad[s + 1] = bad[s] + (ok[s] ? 0 : 1);
  const landable = (s) => ok[s] && bad[s + 1] - bad[Math.max(0, s - ROLL_M)] === 0;
  const shots = new Int32Array(n + 1).fill(99);
  shots[0] = 0;
  for (let s = 0; s <= n; s++) {
    if (shots[s] >= 99) continue;
    const reach = s === 0 ? TEE_SHOT_M : GROUND_SHOT_M;
    for (let t = s + 1; t <= Math.min(n, s + reach); t++) {
      if (t !== n && !landable(t)) continue;
      if (shots[s] + 1 < shots[t]) shots[t] = shots[s] + 1;
    }
  }
  return { shots: shots[n], longestCarryM: longestCarry };
}

export function validateHole(course, hole, { range = false } = {}) {
  const errors = [], warnings = [];
  const err = (m) => errors.push(`${course.id} ${hole.number} ${hole.name}: ${m}`);
  const warn = (m) => warnings.push(`${course.id} ${hole.number} ${hole.name}: ${m}`);
  const b = hole.bounds;
  const tee = hole.tees[0].pos, pin = hole.pin;

  // data shape
  if (!range) {
    if (![3, 4, 5].includes(hole.par)) err(`par ${hole.par}`);
    const lim = PAR_LENGTH[hole.par];
    const L = pathLength(hole.centerline);
    if (Math.abs(L - hole.lengthM) > 1) err(`lengthM ${hole.lengthM} does not match the centerline ${L.toFixed(1)}`);
    if (lim && (hole.lengthM < lim[0] || hole.lengthM > lim[1])) err(`length ${hole.lengthM} m is outside ${lim[0]} to ${lim[1]} for par ${hole.par}`);
    const wr = WIND_RANGE[course.setting];
    if (wr && (hole.wind.speed < wr[0] || hole.wind.speed > wr[1])) err(`wind ${hole.wind.speed} outside ${wr[0]} to ${wr[1]}`);
  }
  if (!isNum(hole.wind.speed) || !isNum(hole.wind.dirDeg) || hole.wind.dirDeg < 0 || hole.wind.dirDeg >= 360) err('bad wind');
  if (hole.tees[0].id !== 'main') err('tees[0] must be main');
  if (groundDist(tee, [0, 0]) > 5) err('tee is not near the origin');
  const c0 = hole.centerline[0], c1 = hole.centerline[hole.centerline.length - 1];
  if (groundDist(c0, tee) > 0.01 || groundDist(c1, pin) > 0.01) err('centerline must run from the tee to the pin');
  if (!range && pin[1] > -100) err('play should run toward -Z');

  for (const [name, poly] of polys(hole)) {
    if (!Array.isArray(poly) || poly.length < 3) { err(`${name}: fewer than 3 points`); continue; }
    for (const p of poly) {
      if (!isNum(p[0]) || !isNum(p[1])) { err(`${name}: bad point`); break; }
      if (p[0] < b.minX - 0.01 || p[0] > b.maxX + 0.01 || p[1] < b.minZ - 0.01 || p[1] > b.maxZ + 0.01) { err(`${name}: outside bounds`); break; }
    }
  }
  // 30 m margin round the hole itself (tee, fairway, green, bunkers)
  const core = [hole.teeBox, hole.green.polygon, ...hole.fairway, ...hole.bunkers.map((k) => k.polygon), hole.centerline];
  let margin = Infinity;
  for (const poly of core) for (const p of poly) margin = Math.min(margin, p[0] - b.minX, b.maxX - p[0], p[1] - b.minZ, b.maxZ - p[1]);
  if (!range && margin < 30) err(`margin round the hole is ${margin.toFixed(1)} m, need 30`);
  for (const w of hole.water) if (!isNum(w.level)) err('water without a level');
  for (const k of hole.bunkers) {
    if (!isNum(k.depth) || k.depth <= 0) err('bunker without depth');
    for (const p of k.polygon) if (pointInPolygon(p[0], p[1], hole.green.polygon)) { err('bunker overlaps the green'); break; }
    if (k.polygon.some((p) => distToPolygonEdge(p[0], p[1], hole.green.polygon) < 1.6)) warn('bunker touches the fringe');
  }
  for (const w of hole.water) {
    const d = pointInPolygon(pin[0], pin[1], w.polygon) ? 0 : distToPolygonEdge(pin[0], pin[1], w.polygon);
    if (d < 6) err(`water ${d.toFixed(1)} m from the pin`);
    if (w.polygon.some((p) => pointInPolygon(p[0], p[1], hole.green.polygon))) err('water overlaps the green');
    if (w.polygon.some((p) => pointInPolygon(p[0], p[1], hole.teeBox))) err('water overlaps the tee');
  }
  // hazards must not run into each other, the tee or the green surrounds
  const touch = (a, c) => a.some((q) => pointInPolygon(q[0], q[1], c)) || c.some((q) => pointInPolygon(q[0], q[1], a));
  hole.bunkers.forEach((k, i) => {
    hole.bunkers.forEach((k2, j) => { if (j > i && touch(k.polygon, k2.polygon)) err(`bunker ${i} overlaps bunker ${j}`); });
    hole.water.forEach((w, j) => { if (touch(k.polygon, w.polygon)) err(`bunker ${i} overlaps water ${j}`); });
    if (touch(k.polygon, hole.teeBox)) err(`bunker ${i} overlaps the tee`);
  });
  for (const w of hole.waste) { if (touch(w, hole.green.polygon)) err('waste overlaps the green'); if (touch(w, hole.teeBox)) err('waste overlaps the tee'); }
  for (const o of hole.ob) {
    if (touch(o, hole.green.polygon) || touch(o, hole.teeBox)) err('out of bounds overlaps the tee or the green');
    for (const f of hole.fairway) if (touch(o, f)) err('out of bounds overlaps a fairway');
  }
  const g = hole.green;
  if (!pointInPolygon(g.center[0], g.center[1], g.polygon)) err('green centre outside the green');
  if (!isNum(g.tilt.dirDeg) || !isNum(g.tilt.percent)) err('bad green tilt');
  if (distToPolygonEdge(pin[0], pin[1], g.polygon) < 3.5) err('pin is under 3.5 m from the green edge');

  // obstacles
  for (const o of hole.obstacles) {
    if (!['tree', 'rock', 'bush'].includes(o.kind)) { err(`obstacle kind ${o.kind}`); continue; }
    const need = o.kind === 'tree' ? ['trunkRadius', 'trunkHeight', 'canopyRadius', 'canopyY'] : ['radius', 'height'];
    if (need.some((k) => !isNum(o[k]) || o[k] <= 0)) err(`obstacle with a bad size at ${o.pos}`);
    const s = surfaceExact(hole, o.pos[0], o.pos[1]);
    if (s === 'green' || s === 'tee' || s === 'fringe' || s === 'water' || s === 'ob' || s === 'bunker') err(`obstacle on ${s} at ${o.pos}`);
  }
  if (hole.obstacles.length > 320) err(`${hole.obstacles.length} obstacles, limit 320`);

  // terrain
  const terrain = createTerrain(course, hole);
  const sAt = (p) => terrain.surfaceAt(p[0], p[1]);
  if (sAt(tee) !== SURFACE.TEE) err(`tee is on ${sAt(tee)}`);
  if (sAt(pin) !== SURFACE.GREEN) err(`pin is on ${sAt(pin)}`);
  for (const p of hole.centerline) {
    const s = sAt(p);
    if (s === SURFACE.WATER || s === SURFACE.OB || s === SURFACE.BUNKER) err(`centerline point ${p} is on ${s}`);
  }
  if (terrain.surfaceAt(b.minX - 1, tee[1]) !== SURFACE.OB || terrain.surfaceAt(tee[0], b.maxZ + 1) !== SURFACE.OB) err('outside bounds must be ob');
  if (terrain.waterLevelAt(pin[0], pin[1]) !== null) err('waterLevelAt must be null on the green');
  if (terrain.obstacles.length !== hole.obstacles.length || terrain.obstacles.some((o) => !isNum(o.base))) err('terrain.obstacles need a base height');
  if (terrain.grid.triangles > MAX_TRIANGLES * 0.85) err(`ground mesh ${terrain.grid.triangles} triangles is too many`);

  // heights: no NaN, continuous, normals up, surfaces known, grid agrees with the polygons
  const counts = {};
  let lo = Infinity, hi = -Infinity, maxJump = 0, mismatch = 0, samples = 0, wet = 0;
  const stepX = (b.maxX - b.minX) / 97, stepZ = (b.maxZ - b.minZ) / 211;
  for (let z = b.minZ + 0.37; z < b.maxZ; z += stepZ) {
    for (let x = b.minX + 0.41; x < b.maxX; x += stepX) {
      const h = terrain.heightAt(x, z);
      if (!isNum(h)) { err(`height is not a number at ${x.toFixed(1)}, ${z.toFixed(1)}`); return { errors, warnings, terrain }; }
      if (h < lo) lo = h; if (h > hi) hi = h;
      const j = Math.max(Math.abs(terrain.heightAt(x + 0.05, z) - h), Math.abs(terrain.heightAt(x, z + 0.05) - h));
      if (j > maxJump) maxJump = j;
      const n = terrain.normalAt(x, z);
      if (!(n[1] > 0) || Math.abs(Math.hypot(n[0], n[1], n[2]) - 1) > 1e-6) err(`bad normal at ${x.toFixed(1)}, ${z.toFixed(1)}`);
      const s = terrain.surfaceAt(x, z);
      if (!SURFACES.includes(s)) err(`unknown surface ${s}`);
      counts[s] = (counts[s] || 0) + 1;
      samples++;
      if (s !== surfaceExact(hole, x, z)) mismatch++;
      const lvl = terrain.waterLevelAt(x, z);
      if ((s === SURFACE.WATER) !== (lvl !== null)) err(`waterLevelAt disagrees with surfaceAt at ${x.toFixed(1)}, ${z.toFixed(1)}`);
      if (lvl !== null) { wet++; if (h > lvl + 0.35) warn(`ground ${(h - lvl).toFixed(2)} m above the water level at ${x.toFixed(1)}, ${z.toFixed(1)}`); }
    }
  }
  if (maxJump > 0.3) err(`height jumps ${maxJump.toFixed(2)} m over 5 cm`);
  if (mismatch / samples > 0.01) err(`surface grid disagrees with the polygons at ${(100 * mismatch / samples).toFixed(1)} percent of samples`);
  // outside bounds: clamped to the edge value
  if (terrain.heightAt(b.minX - 50, tee[1]) !== terrain.heightAt(b.minX, tee[1])) err('height outside bounds is not clamped');

  // ball rests on the ground at the tee and the pin, above any water
  const teeY = terrain.heightAt(tee[0], tee[1]), pinY = terrain.heightAt(pin[0], pin[1]);
  for (const w of hole.water) {
    if (w.follow) continue;
    if (distToPolygonEdge(pin[0], pin[1], w.polygon) < 40 && pinY < w.level + 0.3) err('green is at water level');
    if (distToPolygonEdge(tee[0], tee[1], w.polygon) < 40 && teeY < w.level + 0.3) err('tee is at water level');
  }
  const teeSlope = slopePct(terrain.normalAt(tee[0], tee[1]));
  if (teeSlope > 1) err(`tee slope ${teeSlope.toFixed(2)} percent, must be flat`);

  // green slopes
  const pinSlope = slopePct(terrain.normalAt(pin[0], pin[1]));
  let nearLo = Infinity, nearHi = 0, greenHi = 0;
  for (let a = 0; a < 16; a++) for (const r of [1, 2, 3]) {
    const x = pin[0] + r * Math.cos(a * Math.PI / 8), z = pin[1] + r * Math.sin(a * Math.PI / 8);
    const s = slopePct(terrain.normalAt(x, z));
    if (s < nearLo) nearLo = s; if (s > nearHi) nearHi = s;
  }
  for (const p of g.polygon) {
    for (const k of [0.3, 0.6, 0.85]) {
      const x = g.center[0] + (p[0] - g.center[0]) * k, z = g.center[1] + (p[1] - g.center[1]) * k;
      greenHi = Math.max(greenHi, slopePct(terrain.normalAt(x, z)));
    }
  }
  if (!range) {
    if (pinSlope >= 2) err(`slope at the pin ${pinSlope.toFixed(2)} percent, must be under 2`);
    if (nearLo < 0.5 || nearHi > 4) err(`slope near the pin ${nearLo.toFixed(2)} to ${nearHi.toFixed(2)} percent, must stay in 0.5 to 4`);
    if (greenHi > 6) err(`green slope reaches ${greenHi.toFixed(1)} percent`);
  }

  // reachable
  let reach = null;
  if (!range) {
    reach = shotsToGreen(hole, terrain);
    if (reach.shots > hole.par - 2) err(`green needs ${reach.shots} shots, par ${hole.par} allows ${hole.par - 2}`);
    if (reach.longestCarryM > 150) err(`forced carry of ${reach.longestCarryM} m`);
  } else {
    const ts = hole.targets || [];
    if (ts.length !== 5) err('range needs 5 targets');
    ts.forEach((t, i) => {
      if (Math.abs(groundDist(tee, t.pos) - t.distanceM) > 0.5) err(`target ${t.distanceM} is at ${groundDist(tee, t.pos).toFixed(1)} m`);
      if (t.distanceM !== 50 * (i + 1)) err('targets must be at 50, 100, 150, 200, 250');
      if (terrain.surfaceAt(t.pos[0], t.pos[1]) !== SURFACE.GREEN) err(`target ${t.distanceM} is not a green`);
    });
    if (ts.length && groundDist(pin, ts[0].pos) > 0.01) err('range pin must be on the nearest target');
    if (hole.par !== 0) err('range par must be 0');
    if (hole.wind.speed !== 0) err('range must be calm');
    if (teeSlope > 0.2 || hi - lo > 2.5) err('range must be flat');
    const w = b.maxX - b.minX, len = b.maxZ - b.minZ;
    if (Math.abs(w - 140) > 10 || Math.abs(len - 330) > 15) err(`range bounds ${w} x ${len}`);
  }

  // speed of the hot calls
  let acc = 0;
  const N = 200000;
  const t0 = performance.now();
  for (let i = 0; i < N; i++) acc += terrain.heightAt(b.minX + ((i * 7.31) % (b.maxX - b.minX)), b.minZ + ((i * 3.77) % (b.maxZ - b.minZ)));
  const usHeight = ((performance.now() - t0) * 1000) / N;
  if (!isNum(acc)) err('height sum is not a number');

  return {
    errors, warnings, terrain,
    stats: {
      number: hole.number, name: hole.name, par: hole.par, lengthM: hole.lengthM,
      width: b.maxX - b.minX, length: b.maxZ - b.minZ,
      lowM: lo, highM: hi, teeY, pinY, pinSlope, nearLo, nearHi, greenHi,
      triangles: terrain.grid.triangles, obstacles: hole.obstacles.length,
      shots: reach ? reach.shots : 0, carryM: reach ? reach.longestCarryM : 0,
      usHeight, wind: hole.wind, surfaces: counts,
    },
  };
}

function segDist(a, b, c, d) {
  // distance between segments ab and cd in 2D, 0 when they cross
  const cross = (o, p, q) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
  const pt = (p, u, v) => {
    const ex = v[0] - u[0], ez = v[1] - u[1];
    const t = Math.max(0, Math.min(1, ((p[0] - u[0]) * ex + (p[1] - u[1]) * ez) / (ex * ex + ez * ez || 1e-12)));
    return Math.hypot(p[0] - u[0] - t * ex, p[1] - u[1] - t * ez);
  };
  return Math.min(pt(a, c, d), pt(b, c, d), pt(c, a, b), pt(d, a, b));
}

export function lineDist(l1, l2) {
  let best = Infinity;
  for (let i = 0; i < l1.length - 1; i++) for (let j = 0; j < l2.length - 1; j++) best = Math.min(best, segDist(l1[i], l1[i + 1], l2[j], l2[j + 1]));
  return best;
}

// The nine holes laid out on the property: no hole may cross or crowd another.
export const MIN_HOLE_GAP_M = 55;      // between the lines of play of two holes
export const MIN_NEXT_GAP_M = 25;      // between a hole and the next one (its tee is beside the last green)
export function validateRouting(course) {
  const errors = [], warnings = [];
  const lines = course.holes.map(routedCenterline);
  const gaps = [];
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const d = lineDist(lines[i], lines[j]);
      const next = j === i + 1;
      gaps.push({ a: i + 1, b: j + 1, d });
      if (d === 0) errors.push(`${course.id}: hole ${i + 1} crosses hole ${j + 1}`);
      else if (d < (next ? MIN_NEXT_GAP_M : MIN_HOLE_GAP_M)) errors.push(`${course.id}: hole ${i + 1} is ${d.toFixed(0)} m from hole ${j + 1}`);
    }
  }
  const walks = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    const green = lines[i][lines[i].length - 1], tee = lines[i + 1][0];
    const w = groundDist(green, tee);
    walks.push(w);
    if (w > 160) errors.push(`${course.id}: ${w.toFixed(0)} m walk from green ${i + 1} to tee ${i + 2}`);
  }
  const home = groundDist(lines[8][lines[8].length - 1], lines[0][0]);
  if (home > 350) warnings.push(`${course.id}: the 9th green is ${home.toFixed(0)} m from the 1st tee`);
  const minGap = gaps.reduce((m, g) => (g.d < m.d ? g : m), { d: Infinity });
  return { errors, warnings, stats: { minGap, longestWalk: Math.max(...walks), homeM: home } };
}

export function validateCourse(course) {
  const errors = [], warnings = [], holes = [];
  if (course.holes.length !== 9) errors.push(`${course.id}: ${course.holes.length} holes`);
  if (course.par < 34 || course.par > 37) errors.push(`${course.id}: par ${course.par}`);
  const pars = course.holes.map((h) => h.par);
  if (course.par !== pars.reduce((a, c) => a + c, 0)) errors.push(`${course.id}: par does not add up`);
  if (course.lengthM !== course.holes.reduce((a, h) => a + h.lengthM, 0)) errors.push(`${course.id}: length does not add up`);
  if (pars.filter((p) => p === 3).length < 2) errors.push(`${course.id}: needs two par 3 holes`);
  if (pars.filter((p) => p === 5).length < 1) errors.push(`${course.id}: needs a par 5`);
  if (!(course.stimp >= 8 && course.stimp <= 11)) errors.push(`${course.id}: stimp ${course.stimp}`);
  if (!(course.firmness >= 0 && course.firmness <= 1)) errors.push(`${course.id}: firmness ${course.firmness}`);
  if (new Set(course.holes.map((h) => h.name)).size !== 9) errors.push(`${course.id}: hole names repeat`);
  course.holes.forEach((h, i) => { if (h.number !== i + 1) errors.push(`${course.id}: hole number ${h.number} at index ${i}`); });
  for (const hole of course.holes) {
    const r = validateHole(course, hole);
    errors.push(...r.errors); warnings.push(...r.warnings); holes.push(r.stats);
  }
  const routing = validateRouting(course);
  errors.push(...routing.errors); warnings.push(...routing.warnings);
  return { errors, warnings, holes, routing: routing.stats };
}
