// Owner: courses-render. Courses, terrain, the map painter, the camera rigs and a headless load of the 3D world.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

import { listCourses, getCourse, getRange } from '../public/js/course/index.js';
import { createTerrain } from '../public/js/course/terrain.js';
import { validateCourse, validateHole, validateRouting, shotsToGreen, lineDist, PAR_LENGTH, TEE_SHOT_M, GROUND_SHOT_M } from '../public/js/course/validate.js';
import { getClub } from '../public/js/shared/clubs.js';
import { surfaceExact, routedCenterline } from '../public/js/course/build.js';
import { SURFACE, SURFACES } from '../public/js/shared/constants.js';
import { pointInPolygon, distToPolygonEdge, groundDist } from '../public/js/shared/geom.js';
import { drawHoleMap, holeView } from '../public/js/render/holemap.js';
import { buildSurfaceMaps, SDF_RANGE_M, MAX_MAP_PX } from '../public/js/render/surfacemap.js';
import { poses, createCameraRigs } from '../public/js/render/cameras.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const COURSES = ['links', 'parkland', 'canyon'];
const slopePct = (n) => (Math.hypot(n[0], n[2]) / n[1]) * 100;

// A 2D context that accepts every call and counts them.
function fakeCanvas(width, height) {
  const calls = {};
  const ctx = new Proxy({}, {
    get: (t, k) => (k in t ? t[k] : k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : (...a) => { calls[k] = (calls[k] || 0) + 1; if (a.some((v) => typeof v === 'number' && !Number.isFinite(v))) calls.bad = (calls.bad || 0) + 1; }),
    set: (t, k, v) => { t[k] = v; return true; },
  });
  return { width, height, calls, getContext: () => ctx };
}

test('listCourses, getCourse and getRange follow the spec', () => {
  const list = listCourses();
  assert.deepEqual(list.map((c) => c.id), COURSES);
  assert.equal(new Set(list.map((c) => c.name)).size, 3);
  for (const info of list) {
    const c = getCourse(info.id);
    assert.equal(info.holes, 9);
    assert.equal(info.par, c.par);
    assert.equal(info.lengthM, c.lengthM);
    assert.equal(info.setting, info.id);
    assert.ok(info.description.length > 10 && !info.description.includes('—'));
    assert.ok(c.theme && c.holes.length === 9);
  }
  assert.throws(() => getCourse('nope'));
  const r = getRange();
  assert.equal(r.course.id, 'range');
  assert.equal(r.hole.par, 0);
  assert.deepEqual(r.hole.targets.map((t) => t.distanceM), [50, 100, 150, 200, 250]);
});

for (const id of COURSES) {
  test(`${id}: every hole and the routing validate`, () => {
    const course = getCourse(id);
    const r = validateCourse(course);
    assert.deepEqual(r.errors, []);
    assert.ok(course.par >= 34 && course.par <= 37);
    assert.ok(course.holes.filter((h) => h.par === 3).length >= 2);
    assert.ok(course.holes.filter((h) => h.par === 5).length >= 1);
    for (const h of r.holes) {
      assert.ok(h.lengthM >= PAR_LENGTH[h.par][0] && h.lengthM <= PAR_LENGTH[h.par][1], `${h.name} length`);
      assert.ok(h.usHeight < 2, `${h.name} heightAt ${h.usHeight} us`);
      assert.ok(h.pinSlope < 2 && h.nearLo >= 0.5 && h.nearHi <= 4, `${h.name} green slope`);
      assert.ok(h.shots <= h.par - 2, `${h.name} reachable`);
    }
  });
}

test('the settings play differently', () => {
  const links = getCourse('links'), park = getCourse('parkland'), canyon = getCourse('canyon');
  assert.ok(links.holes.every((h) => h.wind.speed >= 5 && h.wind.speed <= 9));
  assert.ok(park.holes.every((h) => h.wind.speed >= 1 && h.wind.speed <= 3));
  assert.ok(canyon.holes.every((h) => h.wind.speed >= 2 && h.wind.speed <= 5));
  assert.ok(links.firmness > 0.7 && park.firmness < 0.4 && canyon.firmness > 0.7);
  // links: sea and pot bunkers, few trees. parkland: many trees and ponds. canyon: rock, waste, dry washes, big height changes.
  const count = (c, f) => c.holes.reduce((a, h) => a + f(h), 0);
  const trees = (h) => h.obstacles.filter((o) => o.kind === 'tree').length;
  const rocks = (h) => h.obstacles.filter((o) => o.kind === 'rock').length;
  assert.ok(count(links, (h) => h.water.filter((w) => w.sea).length) >= 3);
  assert.ok(links.holes.every((h) => h.bunkers.every((b) => b.depth >= 1.2)));
  assert.ok(count(park, trees) > 8 * count(links, trees));
  assert.ok(count(park, (h) => h.water.length) >= 4);
  assert.ok(count(canyon, rocks) > 150 && count(park, rocks) === 0);
  assert.ok(count(canyon, (h) => h.waste.length) >= 8);
  assert.ok(canyon.holes.filter((h) => h.water.length).every((h) => h.water.every((w) => w.dry)));
  const drop = (c) => Math.max(...c.holes.map((h) => { const t = createTerrain(c, h); return Math.abs(t.heightAt(0, 0) - t.heightAt(h.pin[0], h.pin[1])); }));
  assert.ok(drop(canyon) > 12, 'canyon has big elevation changes');
  assert.ok(drop(park) < 9);
  // wind is one prevailing wind seen from each hole's direction of play
  const w = links.holes.map((h) => (h.wind.dirDeg + h.routing.bearingDeg) % 360);
  assert.ok(w.every((d) => Math.abs(d - w[0]) < 1));
});

test('terrain queries', () => {
  const course = getCourse('parkland');
  const hole = course.holes[1];   // Mill Pond: par 3 over water
  const t = createTerrain(course, hole);
  const b = hole.bounds;
  assert.equal(t.course, course);
  assert.equal(t.hole, hole);
  assert.deepEqual(t.bounds, b);
  assert.equal(t.surfaceAt(0, 0), SURFACE.TEE);
  assert.equal(t.surfaceAt(hole.pin[0], hole.pin[1]), SURFACE.GREEN);
  assert.equal(t.surfaceAt(b.minX - 0.5, 0), SURFACE.OB);
  assert.equal(t.surfaceAt(0, b.maxZ + 0.5), SURFACE.OB);
  // outside the bounds the height is the edge value
  assert.equal(t.heightAt(b.maxX + 40, -50), t.heightAt(b.maxX, -50));
  assert.equal(t.heightAt(10, b.minZ - 40), t.heightAt(10, b.minZ));
  // water: found on the line of play, has a level, and the bed is under it
  let wet = 0;
  for (let z = 0; z > hole.pin[1]; z -= 1) {
    const x = (hole.pin[0] * z) / hole.pin[1];
    const s = t.surfaceAt(x, z), lvl = t.waterLevelAt(x, z);
    assert.equal(s === SURFACE.WATER, lvl !== null);
    if (lvl !== null) {
      wet++;
      // right at the bank the 0.5 m grid may sit a little above the level; further in the bed is under it
      const inFrom = distToPolygonEdge(x, z, hole.water[0].polygon);
      assert.ok(t.heightAt(x, z) < lvl + (inFrom > 1.5 ? 0 : 0.2), `bed under water at ${z}`);
    }
  }
  assert.ok(wet > 40, 'the pond is in play');
  assert.ok(t.heightAt(hole.pin[0], hole.pin[1]) > hole.water[0].level + 0.5, 'green above the pond');
  // fringe ring
  const g = hole.green;
  let fringe = 0;
  for (let a = 0; a < 64; a++) {
    for (let r = 5; r < 30; r += 0.25) {
      const x = g.center[0] + r * Math.cos(a), z = g.center[1] + r * Math.sin(a);
      if (!pointInPolygon(x, z, g.polygon)) {
        // 0.75 m past the edge of the green is fringe, unless a bunker sits there
        const fx = g.center[0] + (r + 0.75) * Math.cos(a), fz = g.center[1] + (r + 0.75) * Math.sin(a);
        if (surfaceExact(hole, fx, fz) === 'fringe' && distToPolygonEdge(fx, fz, g.polygon) < 1.2) { assert.equal(t.surfaceAt(fx, fz), SURFACE.FRINGE); fringe++; }
        break;
      }
    }
  }
  assert.ok(fringe > 20);
  // normals are unit vectors and match the height gradient
  for (const [x, z] of [[0, 0], hole.pin, [20, -60], [-30, -120]]) {
    const n = t.normalAt(x, z);
    assert.ok(Math.abs(Math.hypot(...n) - 1) < 1e-9 && n[1] > 0);
    const dx = (t.heightAt(x + 0.5, z) - t.heightAt(x - 0.5, z));
    assert.ok(Math.abs(-n[0] / n[1] - dx) < 1e-9);
  }
  // obstacles carry their base height
  assert.equal(t.obstacles.length, hole.obstacles.length);
  for (const o of t.obstacles) assert.equal(o.base, t.heightAt(o.pos[0], o.pos[1]));
  // same input, same terrain
  const t2 = createTerrain(course, hole);
  for (let i = 0; i < 500; i++) {
    const x = b.minX + ((i * 13.7) % (b.maxX - b.minX)), z = b.minZ + ((i * 29.3) % (b.maxZ - b.minZ));
    assert.equal(t.heightAt(x, z), t2.heightAt(x, z));
    assert.equal(t.surfaceAt(x, z), t2.surfaceAt(x, z));
  }
});

test('terrain shape: bunkers are hollows, tees are flat, greens tilt the way the data says', () => {
  for (const id of COURSES) {
    const course = getCourse(id);
    for (const hole of course.holes) {
      const t = createTerrain(course, hole);
      for (const k of hole.bunkers) {
        const c = k.polygon.reduce((a, p) => [a[0] + p[0] / k.polygon.length, a[1] + p[1] / k.polygon.length], [0, 0]);
        assert.equal(t.surfaceAt(c[0], c[1]), SURFACE.BUNKER);
        const rim = Math.max(...k.polygon.map((p) => t.heightAt(p[0], p[1])));
        assert.ok(t.heightAt(c[0], c[1]) < rim - k.depth * 0.5, `${id} ${hole.number} bunker is a hollow`);
      }
      assert.ok(slopePct(t.normalAt(0, 0)) < 1, `${id} ${hole.number} tee flat`);
      // moving down the tilt bearing from the green centre loses height
      const g = hole.green, a = (g.tilt.dirDeg * Math.PI) / 180;
      const hi = t.heightAt(g.center[0] - Math.sin(a) * 4, g.center[1] + Math.cos(a) * 4);
      const lo = t.heightAt(g.center[0] + Math.sin(a) * 4, g.center[1] - Math.cos(a) * 4);
      assert.ok(hi > lo, `${id} ${hole.number} green tilt`);
    }
  }
});

test('heightAt is continuous across fine and coarse cells', () => {
  const course = getCourse('links');
  const hole = course.holes[2];
  const t = createTerrain(course, hole);
  assert.ok(t.grid.fineCells > 100);
  let worst = 0;
  for (let i = 0; i < 40000; i++) {
    const x = hole.pin[0] - 40 + ((i * 0.6180339) % 1) * 80, z = hole.pin[1] - 40 + ((i * 0.7548776) % 1) * 80;
    const h = t.heightAt(x, z);
    worst = Math.max(worst, Math.abs(t.heightAt(x + 0.01, z) - h), Math.abs(t.heightAt(x, z + 0.01) - h));
  }
  assert.ok(worst < 0.05, `largest step over 1 cm is ${worst}`);
});

test('the validator catches broken holes', () => {
  const course = getCourse('parkland');
  const good = course.holes[1];
  const clone = (h) => JSON.parse(JSON.stringify(h));
  // pin moved into the pond
  const a = clone(good);
  const pond = a.water[0].polygon;
  a.pin = [pond.reduce((s, p) => s + p[0], 0) / pond.length, pond.reduce((s, p) => s + p[1], 0) / pond.length];
  a.centerline[a.centerline.length - 1] = a.pin;
  assert.ok(validateHole(course, a).errors.some((e) => /pin is on water/.test(e)));
  // too long for a par 3
  const b = clone(good); b.lengthM = 240;
  assert.ok(validateHole(course, b).errors.some((e) => /length/.test(e)));
  // a tree on the green
  const c = clone(good); c.obstacles.push({ kind: 'tree', pos: c.green.center, trunkRadius: 0.3, trunkHeight: 4, canopyRadius: 3, canopyY: 6 });
  assert.ok(validateHole(course, c).errors.some((e) => /obstacle on green/.test(e)));
  // a lake across the whole hole cannot be carried
  const d = clone(course.holes[0]);
  d.water.push({ polygon: [[-200, -40], [200, -40], [200, -260], [-200, -260]].map(([x, z]) => [Math.max(d.bounds.minX, Math.min(d.bounds.maxX, x)), z]), level: 20 });
  const rd = validateHole(course, d);
  assert.ok(rd.errors.some((e) => /forced carry|needs/.test(e)));
  // two holes on top of each other
  const crossed = { ...course, holes: course.holes.map((h, i) => (i === 4 ? { ...h, routing: course.holes[0].routing } : h)) };
  assert.ok(validateRouting(crossed).errors.length > 0);
  assert.equal(lineDist([[0, 0], [10, 0]], [[5, -5], [5, 5]]), 0);
  assert.equal(lineDist([[0, 0], [10, 0]], [[0, 3], [10, 3]]), 3);
});

test('routing: tees follow greens and no hole crosses another', () => {
  for (const id of COURSES) {
    const course = getCourse(id);
    const r = validateRouting(course);
    assert.deepEqual(r.errors, []);
    assert.ok(r.stats.minGap.d >= 25);
    const lines = course.holes.map(routedCenterline);
    lines.forEach((l, i) => assert.ok(Math.abs(groundDist(l[0], l[l.length - 1]) - groundDist(course.holes[i].tees[0].pos, course.holes[i].pin)) < 1e-6));
  }
});

test('par against length: the reference swing reaches every green in regulation', () => {
  // The reach numbers follow the clubs. They were once fixed at 220 and 200 m and went stale.
  assert.equal(TEE_SHOT_M, getClub('DR').typicalTotalM);
  assert.equal(GROUND_SHOT_M, getClub('3W').typicalTotalM);
  for (const id of COURSES) {
    const course = getCourse(id);
    for (const hole of course.holes) {
      const reach = TEE_SHOT_M + (hole.par - 3) * GROUND_SHOT_M;
      // lengthM is rounded, so a hole may read 1 m over (Alderwick 5 is 392.7 m against a reach of 392 m)
      assert.ok(hole.lengthM <= reach + 1, `${id} ${hole.number}: ${hole.lengthM} m is past ${reach} m, the reach of par ${hole.par}`);
      assert.ok(shotsToGreen(hole, createTerrain(course, hole)).shots <= hole.par - 2, `${id} ${hole.number}`);
    }
  }
  // a hazard laid over another one, or over the tee, is an error
  const course = getCourse('parkland');
  const hole = structuredClone(course.holes[0]);
  hole.bunkers.push({ polygon: hole.bunkers[0].polygon.map((p) => [p[0] + 1, p[1] + 1]), depth: 0.7 });
  assert.ok(validateHole(course, hole).errors.some((e) => /bunker \d+ overlaps bunker/.test(e)));
  const hole2 = structuredClone(course.holes[0]);
  hole2.bunkers.push({ polygon: [[-2, -2], [2, -2], [2, 2], [-2, 2]], depth: 0.7 });
  assert.ok(validateHole(course, hole2).errors.some((e) => /overlaps the tee/.test(e)));
});

test('range: flat, calm, five target greens', () => {
  const { course, hole } = getRange();
  const r = validateHole(course, hole, { range: true });
  assert.deepEqual(r.errors, []);
  const t = r.terrain;
  for (const tg of hole.targets) {
    assert.equal(t.surfaceAt(tg.pos[0], tg.pos[1]), SURFACE.GREEN);
    assert.ok(Math.abs(groundDist([0, 0], tg.pos) - tg.distanceM) < 0.5);
    assert.equal(t.surfaceAt(tg.pos[0] + tg.radiusM + 0.8, tg.pos[1]), SURFACE.FRINGE);
  }
  assert.deepEqual(hole.pin, hole.targets[0].pos);
  assert.equal(t.surfaceAt(0, -120), SURFACE.FAIRWAY);
  assert.ok(Math.abs(t.heightAt(0, 0) - t.heightAt(0, -250)) < 0.05);
  assert.equal(shotsToGreen(hole, t).shots, 1);
});

test('overhead map paints every hole', () => {
  const all = [...COURSES.map(getCourse).flatMap((c) => c.holes.map((h) => [c, h])), [getRange().course, getRange().hole]];
  for (const [c, h] of all) {
    const cv = fakeCanvas(220, 400);
    const view = drawHoleMap(cv, c, h, { balls: [{ pos: [0, 0, 0], color: '#e8553a' }, { pos: h.pin, color: '#3a7be8' }], aim: { from: [0, 0, 0], aimDeg: 0, lengthM: 180 } });
    assert.ok(cv.calls.fill > 5 && !cv.calls.bad, `${c.id} ${h.number} map`);
    // the tee and the pin are inside the picture, tee below the pin
    const tee = view.toPx(0, 0), pin = view.toPx(h.pin[0], h.pin[1]);
    for (const p of [tee, pin]) assert.ok(p[0] > 0 && p[0] < 220 && p[1] > 0 && p[1] < 400, `${c.id} ${h.number} in view`);
    assert.ok(tee[1] > pin[1]);
    const back = view.toWorld(pin[0], pin[1]);
    assert.ok(Math.abs(back[0] - h.pin[0]) < 1e-6 && Math.abs(back[1] - h.pin[1]) < 1e-6);
  }
  assert.ok(holeView(getCourse('links').holes[0], 200, 400).scale > 0);
});

test('surface maps: the drawn surfaces are the physics surfaces', () => {
  // The ground shader draws each surface from a distance map. A point that physics calls fairway, green,
  // bunker, tee, waste or water must lie inside (negative distance) in the matching channel.
  const channel = { fairway: ['a', 0], green: ['a', 1], bunker: ['a', 2], tee: ['a', 3], water: ['b', 0], waste: ['b', 1], ob: ['b', 3] };
  const all = [...COURSES.map(getCourse).flatMap((c) => c.holes.map((h) => [c, h])), [getRange().course, getRange().hole]];
  for (const [c, h] of all) {
    const t = createTerrain(c, h);
    const m = buildSurfaceMaps(h, t, { sun: { dx: 0.6, dz: 0.8, tan: 0.7 } });
    assert.ok(m.width <= MAX_MAP_PX && m.height <= MAX_MAP_PX && m.a.length === m.width * m.height * 4 && m.b.length === m.a.length);
    const b = h.bounds;
    let n = 0, wrong = 0;
    for (let z = b.minZ + 1.3; z < b.maxZ - 1; z += 3.1) for (let x = b.minX + 1.1; x < b.maxX - 1; x += 2.9) {
      const s = t.surfaceAt(x, z);
      if (!channel[s]) continue;
      const d = m.sample(m[channel[s][0]], channel[s][1], x, z);
      assert.ok(d >= -SDF_RANGE_M - 1e-6 && d <= SDF_RANGE_M + 1e-6);
      n++;
      if (d > 0.75) wrong++;            // within one map pixel and one surface cell of the edge is fine
    }
    assert.ok(n > 50 && wrong / n < 0.005, `${c.id} ${h.number}: ${wrong} of ${n} points drawn as another surface`);
    // the pin is well inside the green, the tee inside the tee box, and neither is drawn as sand or water
    assert.ok(m.sample(m.a, 1, h.pin[0], h.pin[1]) < -3 && m.sample(m.a, 3, 0, 0) < -2);
    assert.ok(m.sample(m.a, 2, h.pin[0], h.pin[1]) > 0 && m.sample(m.b, 0, h.pin[0], h.pin[1]) > 0);
    // shade: dark under a tree, none in the middle of the green
    const tree = t.obstacles.find((o) => o.kind === 'tree' && o.style !== 'cactus');
    const shadeAt = (x, z) => m.b[(Math.min(m.height - 1, Math.floor((z - b.minZ) * m.ppm)) * m.width + Math.min(m.width - 1, Math.floor((x - b.minX) * m.ppm))) * 4 + 2];
    if (tree) assert.ok(shadeAt(tree.pos[0], tree.pos[1]) > 100, `${c.id} ${h.number}: shade under a tree`);
    assert.equal(shadeAt(h.green.center[0], h.green.center[1]), 0);
  }
});

test('camera rigs stay above the ground and look the right way', () => {
  for (const id of COURSES) {
    const course = getCourse(id);
    for (const hole of [course.holes[0], course.holes[2], course.holes[3]]) {
      const t = createTerrain(course, hole);
      const tee = [0, t.heightAt(0, 0), 0];
      const pin3 = [hole.pin[0], t.heightAt(hole.pin[0], hole.pin[1]), hole.pin[1]];
      const list = [
        poses.address(t, tee, 0), poses.putt(t, [pin3[0] + 4, pin3[1], pin3[2] + 5], hole.pin), poses.green(t, hole, tee),
        poses.landing(t, pin3, tee), poses.overhead(t, hole), poses.replay(t, tee, 0, 'R', 'face'), poses.replay(t, tee, 0, 'L', 'line'),
        ...[0, 0.25, 0.5, 0.75, 1].map((u) => poses.flyover(t, hole, u)),
      ];
      for (const p of list) {
        assert.ok([...p.position, ...p.target].every(Number.isFinite));
        assert.ok(p.position[1] >= t.heightAt(p.position[0], p.position[2]) + 0.49, `${id} ${hole.number} camera above ground`);
      }
      // address: 4 m behind the ball and 2 m up on flat ground, looking along the aim
      const a = poses.address(t, tee, 0);
      assert.ok(Math.abs(a.position[2] - 4) < 1e-9 && Math.abs(a.position[0]) < 1e-9 && a.target[2] < -30);
      assert.ok(a.position[1] >= tee[1] + 1.2);
      // putt view is low and behind the ball
      const ball = [pin3[0], pin3[1], pin3[2] + 6];
      const pv = poses.putt(t, ball, hole.pin);
      assert.ok(pv.position[2] > ball[2] && pv.position[1] - ball[1] < 2.5);
      // overhead sees the whole hole from straight above
      const o = poses.overhead(t, hole);
      assert.ok(o.position[1] - o.target[1] > hole.lengthM * 0.8 && o.up[2] === -1);
    }
  }
  // follow rig: tracks a flying ball and never dips under the ground
  const course = getCourse('canyon'), hole = course.holes[0], t = createTerrain(course, hole);
  const cam = { position: { x: 0, y: t.heightAt(0, 4) + 2, z: 4, set(x, y, z) { this.x = x; this.y = y; this.z = z; } }, up: { set() {} }, lookAt(x, y, z) { this.look = [x, y, z]; }, aspect: 16 / 9 };
  const rigs = createCameraRigs(cam, () => t);
  for (let i = 0; i <= 360; i++) {
    const s = i / 360, z = -220 * s, y = t.heightAt(0, 0) + 30 * Math.sin(Math.PI * s) * (1 - s) + (t.heightAt(0, z) - t.heightAt(0, 0)) * s;
    rigs.follow([0, Math.max(y, t.heightAt(0, z)), z], 1 / 60, { aimDeg: 0 });
    assert.ok(cam.position.y >= t.heightAt(cam.position.x, cam.position.z) + 0.49);
  }
  assert.ok(cam.position.z < -150 && cam.position.z > -220 + -1, 'camera followed the ball down the hole');
  assert.ok(Math.abs(cam.look[2] - -220) < 3);
});

test('world.js builds every hole without WebGL', async () => {
  // world.js imports the bare name "three"; map it to the vendored file for Node.
  const three = pathToFileURL(path.join(publicDir, 'vendor/three/build/three.module.js')).href;
  const addons = pathToFileURL(path.join(publicDir, 'vendor/three/addons/')).href;
  register(`data:text/javascript,${encodeURIComponent(`export async function resolve(s, c, n) {
    if (s === 'three') return { url: ${JSON.stringify(three)}, shortCircuit: true };
    if (s.startsWith('three/addons/')) return { url: ${JSON.stringify(addons)} + s.slice(13), shortCircuit: true };
    return n(s, c); }`)}`);
  const hadDocument = 'document' in globalThis;
  if (!hadDocument) globalThis.document = { createElement: () => fakeCanvas(0, 0) };
  try {
    const THREE = await import('three');
    const { createWorld } = await import('../public/js/render/world.js');
    const rcalls = {};
    const renderer = new Proxy({ shadowMap: {}, autoClear: true }, { get: (t, k) => (k in t ? t[k] : () => { rcalls[k] = (rcalls[k] || 0) + 1; }), set: (t, k, v) => { t[k] = v; return true; } });
    const world = createWorld({ clientWidth: 1280, clientHeight: 720 }, { renderer });
    assert.ok(world.scene.isScene && world.camera.isPerspectiveCamera && world.renderer === renderer);
    const all = [...COURSES.map(getCourse).flatMap((c) => c.holes.map((h) => [c, h])), [getRange().course, getRange().hole]];
    for (const [c, h] of all) {
      const terrain = createTerrain(c, h);
      const stats = await world.loadHole(c, h, terrain);
      assert.ok(stats.triangles <= 150000, `${c.id} ${h.number}: ${stats.triangles} triangles`);
      world.setWind(h.wind);
      const tee = [0, terrain.heightAt(0, 0), 0];
      world.setBall(1, tee, { color: '#e8553a' });
      world.setBall(2, [h.pin[0], terrain.heightAt(h.pin[0], h.pin[1]), h.pin[1]], { color: '#3a7be8' });
      world.setTrail(1, Array.from({ length: 5000 }, (_, i) => [i / 60, 0, tee[1] + 20, -i / 20]), { color: '#e8553a' });
      world.setAimLine(tee, 3, 200);
      world.setGreenGrid(true);
      world.cameras.address(tee, 0);
      world.render(1 / 60);
      world.renderInset(new THREE.PerspectiveCamera(40, 1, 0.1, 100), { x: 10, y: 10, w: 300, h: 200 });
      assert.ok(world.drawMap(fakeCanvas(200, 360)));
      let bad = 0, off = 0, ground = 0, hasGrid = false;
      world.scene.traverse((o) => {
        if (!o.geometry || !o.geometry.attributes.position) return;
        const a = o.geometry.attributes.position.array;
        const n = o.isLine && Number.isFinite(o.geometry.drawRange.count) ? o.geometry.drawRange.count * 3 : a.length;
        for (let i = 0; i < n; i++) if (!Number.isFinite(a[i])) bad++;
        if (o.isInstancedMesh) for (let i = 0; i < o.count * 16; i++) if (!Number.isFinite(o.instanceMatrix.array[i])) bad++;
        if (o.name === 'greenGrid') hasGrid = o.visible && a.length > 100;
        if (o.name === 'ground') {
          ground++;
          // the drawn ground is the physics ground
          for (let i = 0; i < a.length; i += 3) if (Math.abs(a[i + 1] - terrain.heightAt(a[i], a[i + 2])) > 1e-4) off++;
          assert.equal(o.geometry.index.count / 3, terrain.grid.triangles);
        }
      });
      // cheap to draw: few draw calls (one mesh is one call, instanced kinds count once), no heavy textures
      let meshes = 0, instanced = 0;
      const names = new Set();
      world.scene.traverse((o) => { if (o.isMesh || o.isLine || o.isLineSegments) { meshes++; names.add(o.name); if (o.isInstancedMesh) instanced += o.count; } });
      assert.ok(meshes <= 60, `${c.id} ${h.number}: ${meshes} draw calls`);
      // a short hole may spend what its small ground mesh leaves, up to 100 000 in all; a long one gets about 30 000 on top of its ground
      assert.ok(stats.triangles <= Math.max(stats.groundTriangles + 36000, 101000), `${c.id} ${h.number}: ${stats.sceneryTriangles} triangles round the ground`);
      assert.ok(names.has('sky') && names.has('apron') && names.has('stake'));
      if (c.setting !== 'range') assert.ok(world.scene.getObjectByName('tee-sign'), 'tee sign');
      if (h.water.some((w) => w.sea)) assert.ok(names.has('sea'));
      if (h.water.some((w) => !w.sea && !w.dry)) assert.ok(names.has('water'));
      // nothing that could look solid stands inside the playing area unless physics knows it
      for (const key of ['lighthouse', 'clubhouse', 'church', 'hut', 'arch', 'butte', 'stack']) {
        const lm = world.scene.getObjectByName(key);
        if (!lm) continue;
        const mtx = new THREE.Matrix4(), pos = new THREE.Vector3();
        for (let i = 0; i < lm.count; i++) {
          lm.getMatrixAt(i, mtx); pos.setFromMatrixPosition(mtx);
          const bb = h.bounds;
          assert.ok(pos.x < bb.minX || pos.x > bb.maxX || pos.z < bb.minZ || pos.z > bb.maxZ, `${c.id} ${h.number}: ${key} inside the bounds`);
        }
      }
      assert.equal(bad, 0, `${c.id} ${h.number}: bad numbers in geometry`);
      assert.equal(off, 0, `${c.id} ${h.number}: mesh differs from heightAt`);
      assert.equal(ground, 1);
      assert.ok(hasGrid);
      // ball: far away it is drawn bigger, and it sits on the ground
      const ball = world.scene.getObjectByName('ball-2');
      assert.ok(ball.visible && ball.scale.x >= 1);
      assert.ok(ball.position.y > terrain.heightAt(h.pin[0], h.pin[1]));
    }
    world.setBall(1, null);
    assert.equal(world.scene.getObjectByName('ball-1').visible, false);
    world.clearTrails();
    assert.equal(world.scene.getObjectByName('trail-1').visible, false);
    world.setAimLine(null);
    world.resize(800, 600);
    assert.ok(Math.abs(world.camera.aspect - 800 / 600) < 1e-9);
    assert.ok(rcalls.render >= 2 * all.length && rcalls.setScissor >= all.length);
    world.dispose();
    assert.equal(world.scene.getObjectByName('ground'), undefined);
  } finally {
    if (!hadDocument) delete globalThis.document;
  }
});

test('surface ids are the shared ones', () => {
  const course = getCourse('canyon');
  const seen = new Set();
  for (const hole of course.holes) {
    const t = createTerrain(course, hole);
    const b = hole.bounds;
    for (let z = b.minZ + 1; z < b.maxZ; z += 3) for (let x = b.minX + 1; x < b.maxX; x += 3) seen.add(t.surfaceAt(x, z));
  }
  for (const s of seen) assert.ok(SURFACES.includes(s));
  for (const s of ['tee', 'fairway', 'fringe', 'green', 'rough', 'bunker', 'waste', 'water']) assert.ok(seen.has(s), `canyon has ${s}`);
});
