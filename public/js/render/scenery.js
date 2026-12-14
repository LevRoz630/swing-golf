// Owner: courses-render. Private helper of world.js.
// Everything round the ground mesh: sky, land beyond the hole, water, trees, rocks, bushes, grasses,
// flags, the tee, stakes, range furniture and the landmarks of each course.

import * as THREE from 'three';
import { HOLE_RADIUS } from '../shared/constants.js';
import { bearingToDir, distToPolygonEdge, pointInPolygon } from '../shared/geom.js';
import { createRng, hashSeed } from '../shared/rng.js';
import { fbm, smoothstep } from '../course/elevation.js';
import { createGroundMaterial } from './ground.js';
import { makeSky } from './sky.js';
import { makeWaterMaterial } from './water.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { model, triangleCount, signPost } from './models.js';
import { lookOf, LANDMARKS, toHoleFrame } from './looks.js';

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();
const Y = new THREE.Vector3(0, 1, 0), X = new THREE.Vector3(1, 0, 0);
export const MAX_SCENE_TRIANGLES = 150000;     // SPEC section 8

// Collects instances per model and builds one InstancedMesh for each at the end.
function instancer(group, disposables) {
  const sets = new Map();
  const add = (name, opts = {}) => {
    if (!sets.has(name)) sets.set(name, { opts, items: [] });
    return sets.get(name).items;
  };
  const geoOf = (name, set) => model(set.opts.model || name);
  const count = () => { let n = 0; for (const [name, set] of sets) n += triangleCount(geoOf(name, set)) * set.items.length; return n; };
  const build = () => {
    let tris = 0;
    for (const [name, set] of sets) {
      if (!set.items.length) continue;
      const geo = geoOf(name, set);
      const mat = new THREE.MeshLambertMaterial({ flatShading: !set.opts.smooth, vertexColors: true, side: THREE.DoubleSide });
      disposables.push(mat);
      const mesh = new THREE.InstancedMesh(geo, mat, set.items.length);
      mesh.name = name;
      set.items.forEach((it, i) => {
        _q.setFromAxisAngle(Y, it.rot || 0);
        if (it.tilt) _q.multiply(_q2.setFromAxisAngle(X, it.tilt));
        _p.set(it.x, it.y, it.z); _s.set(it.sx, it.sy, it.sz ?? it.sx);
        mesh.setMatrixAt(i, _m.compose(_p, _q, _s));
        mesh.setColorAt(i, _c.set(it.color || '#ffffff'));
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.castShadow = set.opts.shadow !== false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = false;
      group.add(mesh);
      tris += triangleCount(geo) * set.items.length;
    }
    return tris;
  };
  return { add, build, count };
}

const CANOPY = {
  oak: ['#3f7d33', '#4a8a39', '#37702e', '#447f30'], beech: ['#4f8f3a', '#5b9a40', '#467f33'], birch: ['#7aa94a', '#86b552', '#93b85a'],
  pine: ['#2c5f37', '#27553a', '#32683a'], orchard: ['#6aa650', '#79b257', '#e9cfd6', '#f1e3e0'], scrub: ['#5f7a45', '#6b8450', '#56703f'],
  mesquite: ['#7d8f4c', '#8a9a55', '#6f8246'], far: ['#35702f', '#3d7a33', '#2f6530', '#447f38', '#2c5f37'],
};
const TRUNK = { birch: '#e2ddcf', default: '#6b4a32', mesquite: '#5b4636', scrub: '#5a4a3a', pine: '#5c3f2c' };
const ROCK = { links: ['#8d8a80', '#9a968a', '#7c7a72'], parkland: ['#8a8a84', '#7e7f7a'], canyon: ['#b5603e', '#c67148', '#a2543a', '#cf865a'], range: ['#8a8a84'] };
const pick = (list, rng) => list[rng.int(0, list.length - 1)];

function addObstacle(inst, o, base, setting, rng, tier, windRot) {
  const [x, z] = o.pos;
  const rot = rng.range(0, Math.PI * 2);
  if (o.kind === 'tree') {
    if (o.style === 'cactus') {
      inst.add('cactus').push({ x, y: base, z, sx: o.trunkRadius, sy: o.trunkHeight, sz: o.trunkRadius, rot, color: rng.next() < 0.5 ? '#4f8448' : '#5a8f50' });
      return;
    }
    const r = o.canopyRadius;
    inst.add('trunk').push({ x, y: base - 0.1, z, sx: Math.max(o.trunkRadius * 1.25, r * 0.07), sy: o.canopyY + 0.1, rot, color: TRUNK[o.style] || TRUNK.default });
    const color = pick(CANOPY[o.style] || CANOPY.oak, rng);
    if (o.style === 'pine') {
      // the tiers hang from above the ball's canopy sphere down past its lower edge
      inst.add('crown-pine', { shadow: true }).push({ x, y: base + o.canopyY + r * 0.25, z, sx: r, sy: r * 1.02, rot, color });
      return;
    }
    let name = `crown-${o.style}`;
    if (o.style === 'oak' || o.style === 'beech') name = tier === 'hi' ? name : tier === 'lo' ? `${name}-lo` : 'crown-far';
    else if (!['birch', 'orchard', 'scrub', 'mesquite'].includes(o.style)) name = tier === 'min' ? 'crown-far' : 'crown-oak-lo';
    // wind-shaped scrub leans the way the wind blows
    inst.add(name).push({ x, y: base + o.canopyY, z, sx: r, sy: r, rot: o.style === 'scrub' ? windRot + rng.range(-0.25, 0.25) : rot, color });
  } else if (o.kind === 'rock') {
    const color = pick(ROCK[setting] || ROCK.parkland, rng);
    if (o.style === 'spire') inst.add('spire').push({ x, y: base - 0.4, z, sx: o.radius, sy: o.height + 0.4, rot, color });
    else if (o.style === 'slab') inst.add('slab').push({ x, y: base + o.height * 0.25, z, sx: o.radius, sy: o.height * 1.3, sz: o.radius, rot, color });
    else inst.add('rock').push({ x, y: base + o.height * 0.3, z, sx: o.radius, sy: o.height * 0.7, sz: o.radius * rng.range(0.82, 1), rot, color });
  } else {
    const name = o.style === 'gorse' ? 'bush-gorse' : o.style === 'sage' ? 'bush-sage' : 'bush-shrub';
    const k = rng.range(0.88, 1.1);
    inst.add(name).push({ x, y: base + o.height * 0.42, z, sx: o.radius, sy: o.height * 0.7, sz: o.radius, rot, color: _c.setScalar(k).getStyle() });
  }
}

// ---------- land beyond the hole ----------

function makeApron(course, hole, terrain, seaLevel) {
  const theme = course.theme;
  const b = hole.bounds;
  const kind = theme.backdrop;
  const seed = hashSeed(`apron:${course.id}:${hole.number}`) % 1000;
  let seaX = 0, seaZ = 0;
  if (kind === 'sea') {
    const d = bearingToDir((theme.seaBearingDeg ?? 90) - (hole.routing ? hole.routing.bearingDeg : 0));
    seaX = d[0]; seaZ = d[1];
  }
  // height of the land outside the bounds
  function heightAt(x, z) {
    const cx = Math.min(b.maxX, Math.max(b.minX, x)), cz = Math.min(b.maxZ, Math.max(b.minZ, z));
    const dx = x - cx, dz = z - cz;
    const d = Math.hypot(dx, dz);
    const edge = terrain.heightAt(cx, cz);
    if (d < 0.01) return edge;
    const n = 0.5 + 0.5 * fbm(x / 46 + seed, z / 46, 5);
    const n1 = 0.5 + 0.5 * fbm(x / 270 + seed, z / 270, 9);
    if (kind === 'mesa') {
      // rock walls in steps: each cliff line wanders, with benches between
      const w = d + 26 * fbm(x / 70 + seed, z / 70, 13) + 9 * fbm(x / 19, z / 19 + seed, 17);
      const cliffs = 13 * smoothstep(14, 24, w) + 20 * smoothstep(62, 76, w) + 26 * smoothstep(150, 172, w) + 34 * smoothstep(300, 330, w);
      return edge + cliffs * (0.55 + 0.45 * n1) + 3 * smoothstep(0, 60, d) * n + 40 * smoothstep(350, 1100, d) * n1;
    }
    if (kind === 'sea') {
      // where the edge of the hole is already under the sea, the sea goes on: no land may rise out of it
      if (edge < seaLevel + 0.15) return Math.min(edge, seaLevel - 0.6) - 3 * smoothstep(0, 120, d);
      const toSea = smoothstep(-0.3, 0.5, (dx * seaX + dz * seaZ) / d);
      const dunes = 5.5 * smoothstep(4, 60, d) * n * (0.6 + 0.8 * Math.abs(fbm(x / 23, z / 31 + seed, 3)));
      const land = dunes + 11 * smoothstep(200, 800, d) * n1;
      const sea = (seaLevel - 3.5 - edge) * smoothstep(20, 200, d);
      return edge + land + (sea - land) * toSea;
    }
    return edge + 6 * smoothstep(8, 120, d) * n + 30 * smoothstep(120, 700, d) * (0.3 + 0.7 * n1);
  }

  // perimeter with outward directions; corners get a small fan
  const per = [];
  const step = 6;
  const edge = (x0, z0, x1, z1, ox, oz) => {
    const len = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.round(len / step));
    for (let i = 0; i <= n; i++) per.push([x0 + ((x1 - x0) * i) / n, z0 + ((z1 - z0) * i) / n, ox, oz]);
  };
  const fan = (x, z, a0) => { for (const t of [0.2, 0.4, 0.6, 0.8]) { const a = a0 + (t * Math.PI) / 2; per.push([x, z, Math.cos(a), Math.sin(a)]); } };
  // clockwise seen from above with +Z down the page: north edge west to east, then east, south, west
  edge(b.minX, b.minZ, b.maxX, b.minZ, 0, -1); fan(b.maxX, b.minZ, -Math.PI / 2);
  edge(b.maxX, b.minZ, b.maxX, b.maxZ, 1, 0); fan(b.maxX, b.maxZ, 0);
  edge(b.maxX, b.maxZ, b.minX, b.maxZ, 0, 1); fan(b.minX, b.maxZ, Math.PI / 2);
  edge(b.minX, b.maxZ, b.minX, b.minZ, -1, 0); fan(b.minX, b.minZ, Math.PI);

  const rings = kind === 'mesa' ? [0, 6, 13, 20, 28, 40, 56, 68, 82, 110, 145, 165, 185, 240, 300, 335, 420, 600, 900, 1500]
    : [0, 6, 16, 30, 50, 78, 115, 170, 250, 380, 560, 800, 1150, 1600];
  const P = per.length, K = rings.length;
  const pos = new Float32Array(P * K * 3);
  for (let i = 0; i < P; i++) {
    const [x0, z0, ox, oz] = per[i];
    for (let k = 0; k < K; k++) {
      const x = x0 + ox * rings[k], z = z0 + oz * rings[k];
      // the first ring sits just under the edge of the ground mesh so no gap can open between the two
      let y = k === 0 ? terrain.heightAt(x0, z0) - 0.2 : heightAt(x, z);
      if (k === K - 1) y -= 30;
      const o = (i * K + k) * 3;
      pos[o] = x; pos[o + 1] = y; pos[o + 2] = z;
    }
  }
  const idx = [];
  for (let i = 0; i < P; i++) {
    const j = (i + 1) % P;
    for (let k = 0; k < K - 1; k++) {
      const a = i * K + k, b2 = j * K + k, c2 = j * K + k + 1, d = i * K + k + 1;
      idx.push(a, d, c2, a, c2, b2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mat = createGroundMaterial(course, hole, null, { apron: true, seaLevel });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'apron';
  mesh.receiveShadow = false;
  return { mesh, heightAt, geo, mat, triangles: idx.length / 3 };
}

// ---------- small textures ----------

function boardTexture(lines, { w = 256, h = 192, bg = '#f4f1e6', fg = '#16301f', frame = '#243b2a' } = {}) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = frame; ctx.lineWidth = 8; ctx.strokeRect(6, 6, w - 12, h - 12);
  ctx.fillStyle = fg; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  lines.forEach(([text, size, y]) => { ctx.font = `bold ${size}px sans-serif`; ctx.fillText(String(text), w / 2, y); });
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function signTexture(labels) {
  const cv = document.createElement('canvas');
  cv.width = 128 * labels.length; cv.height = 64;
  const ctx = cv.getContext('2d');
  labels.forEach((t, i) => {
    ctx.fillStyle = '#f4f1e6'; ctx.fillRect(i * 128, 0, 128, 64);
    ctx.strokeStyle = '#243b2a'; ctx.lineWidth = 5; ctx.strokeRect(i * 128 + 3, 3, 122, 58);
    ctx.fillStyle = '#16301f'; ctx.font = 'bold 44px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(t), i * 128 + 64, 34);
  });
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ---------- flags ----------

function makeFlag(color) {
  const group = new THREE.Group();
  const stick = new THREE.CylinderGeometry(0.014, 0.016, 2.15, 6); stick.translate(0, 1.075, 0);
  const knobGeo = new THREE.SphereGeometry(0.03, 8, 6); knobGeo.translate(0, 2.17, 0);
  const poleGeo = mergeGeometries([stick, knobGeo]);
  stick.dispose(); knobGeo.dispose();
  const poleMat = new THREE.MeshLambertMaterial({ color: '#f8f5e6', emissive: '#55524a' });
  const pole = new THREE.Mesh(poleGeo, poleMat); pole.castShadow = true;
  const clothGeo = new THREE.PlaneGeometry(0.66, 0.42, 8, 3); clothGeo.translate(0.33 + 0.014, 1.92, 0);
  const clothMat = new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide, emissive: color, emissiveIntensity: 0.4 });
  const cloth = new THREE.Mesh(clothGeo, clothMat); cloth.castShadow = true;
  const rest = clothGeo.attributes.position.array.slice();
  group.add(pole, cloth);
  return {
    group, dispose: [poleGeo, poleMat, clothGeo, clothMat],
    wave(t, speed) {
      const p = clothGeo.attributes.position;
      const lift = Math.min(1, speed / 4);            // hangs when calm
      const amp = 0.025 + 0.035 * Math.min(1, speed / 8), w = 3 + speed * 1.1;
      for (let i = 0; i < p.count; i++) {
        const x = rest[i * 3] - 0.014, y = rest[i * 3 + 1];
        const k = x / 0.66;
        const droop = (1 - lift) * x * 0.8;
        p.setXYZ(i, 0.014 + x * (1 - 0.3 * (1 - lift)), y - droop + Math.sin(x * 7 - t * w * 0.7) * amp * 0.4 * k, Math.sin(x * 9 - t * w) * amp * k * (0.4 + lift));
      }
      p.needsUpdate = true;
      clothGeo.computeVertexNormals();
    },
  };
}

// ---------- the whole scene round one hole ----------

export function buildScenery(course, hole, terrain, { groundY, ground, sunDir }) {
  const theme = course.theme;
  const look = lookOf(course);
  const group = new THREE.Group();
  group.name = 'scenery';
  const disposables = [];
  const rng = createRng(hashSeed(`scenery:${course.id}:${hole.number}`));
  const b = hole.bounds;
  const setting = course.setting;
  let triangles = 0;
  const inBounds = (x, z, pad = 0) => x > b.minX - pad && x < b.maxX + pad && z > b.minZ - pad && z < b.maxZ + pad;

  // sky
  const sky = makeSky(theme, look, sunDir);
  const skyGroup = new THREE.Group();
  skyGroup.add(sky.mesh);
  group.add(skyGroup);
  disposables.push(sky);

  // sea level, if this hole has sea
  let seaLevel = 0, hasSea = theme.backdrop === 'sea';
  for (const w of hole.water) if (w.sea) seaLevel = w.level;

  // land outside the bounds
  const apron = makeApron(course, hole, terrain, seaLevel);
  group.add(apron.mesh);
  disposables.push(apron.geo, apron.mat);
  triangles += apron.triangles;
  const landY = (x, z) => (inBounds(x, z) ? groundY(x, z) : apron.heightAt(x, z));

  // water
  const water = makeWaterMaterial(theme, look, sunDir, ground.maps, { sea: false });
  const seaWater = hasSea ? makeWaterMaterial(theme, look, sunDir, ground.maps, { sea: true }) : null;
  disposables.push(water);
  if (seaWater) disposables.push(seaWater);
  const ponds = [];
  hole.water.forEach((w, i) => {
    if (w.dry || w.sea) return;
    const contour = w.polygon.map((p) => new THREE.Vector2(p[0], p[1]));
    const faces = THREE.ShapeUtils.triangulateShape(contour, []);
    const pos = new Float32Array(w.polygon.length * 3);
    w.polygon.forEach((p, k) => {
      pos[k * 3] = p[0]; pos[k * 3 + 1] = (w.follow ? terrain.waterLevelOf(i, p[0], p[1]) : w.level) + 0.02; pos[k * 3 + 2] = p[1];
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(faces.flat());
    const mesh = new THREE.Mesh(geo, water.mat);
    mesh.name = 'water'; mesh.renderOrder = 1;
    group.add(mesh); disposables.push(geo);
    triangles += faces.length;
    if (!w.follow) ponds.push(w);
  });
  if (hasSea) {
    const geo = new THREE.PlaneGeometry(7000, 7000, 1, 1);
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, seaWater.mat);
    mesh.position.set((b.minX + b.maxX) / 2, seaLevel + 0.02, (b.minZ + b.maxZ) / 2);
    mesh.name = 'sea'; mesh.renderOrder = 1;
    group.add(mesh); disposables.push(geo);
    triangles += 2;
  }

  // ---- how much detail fits: the ground mesh of a long hole leaves less room (SPEC: 150 000 triangles a hole)
  const nBig = terrain.obstacles.filter((o) => o.kind === 'tree' && (o.style === 'oak' || o.style === 'beech')).length;
  // The ground mesh is most of a long hole. Everything else gets 30 000 triangles (more on a short hole, up to 100 000 in all), and never past the limit.
  const cap = Math.min(MAX_SCENE_TRIANGLES * 0.955, Math.max(ground.triangles + 30000, 100000));
  const room = cap - ground.triangles - apron.triangles - 7000 - terrain.obstacles.length * 85;
  const tier = room > nBig * 120 + 9000 ? 'hi' : room > nBig * 60 + 6000 ? 'lo' : 'min';
  const inst = instancer(group, disposables);
  const windRot = Math.atan2(-bearingToDir(hole.wind.dirDeg)[1], bearingToDir(hole.wind.dirDeg)[0]);

  // trees, rocks, bushes that the ball can hit
  for (const o of terrain.obstacles) addObstacle(inst, o, o.base, setting, rng, tier, windRot);

  // ---- decoration outside the bounds
  const decor = theme.decor || { n: 0 };
  const outside = (reach = 260) => {
    for (let t = 0; t < 20; t++) {
      const x = rng.range(b.minX - reach, b.maxX + reach), z = rng.range(b.minZ - reach, b.maxZ + reach);
      if (inBounds(x, z, 4)) continue;
      const y = apron.heightAt(x, z);
      if (hasSea && y < seaLevel + 0.9) continue;
      return [x, y, z];
    }
    return null;
  };
  const budget = () => cap - ground.triangles - triangles - inst.count() - 4500;
  if (decor.kind === 'tree') {
    // a wood all round: thick near the hole, thinning with distance
    const each = triangleCount(model('crown-far')) + triangleCount(model('trunk')) * 0.5;
    const n = Math.max(40, Math.min(decor.n + (hole.targets ? 0 : 160), Math.floor(budget() / each)));
    for (let i = 0; i < n; i++) {
      const p = outside(i % 3 ? 110 : 300); if (!p) continue;
      const pine = rng.next() < 0.22, r = rng.range(3.8, 6.6), h = rng.range(4, 7.5);
      const near = inBounds(p[0], p[2], 130);
      if (near || pine) inst.add('decor-trunk', { model: 'trunk', shadow: false }).push({ x: p[0], y: p[1] - 0.2, z: p[2], sx: 0.45, sy: h + r * 0.6, color: TRUNK.default });
      if (pine) inst.add('decor-pine', { model: 'crown-pine', shadow: false }).push({ x: p[0], y: p[1] + h + r * 0.7, z: p[2], sx: r * 0.62, sy: r * 0.9, rot: rng.range(0, 6), color: pick(CANOPY.pine, rng) });
      else inst.add('crown-far', { shadow: false }).push({ x: p[0], y: p[1] + h + r * 0.5, z: p[2], sx: r, sy: r * rng.range(0.85, 1.1), rot: rng.range(0, 6), color: pick(CANOPY.far, rng) });
    }
  } else if (decor.kind === 'rock') {
    const n = Math.min(decor.n, Math.floor(budget() / 40));
    for (let i = 0; i < n; i++) {
      const p = outside(240); if (!p) continue;
      const color = pick(ROCK.canyon, rng), u = rng.next();
      if (u < 0.14) { const r = rng.range(2.5, 5), h = rng.range(9, 22); inst.add('hoodoo', { shadow: false }).push({ x: p[0], y: p[1] - 1, z: p[2], sx: r, sy: h, rot: rng.range(0, 6), color }); }
      else if (u < 0.75) { const r = rng.range(1.5, 5); inst.add('rock-far', { shadow: false }).push({ x: p[0], y: p[1] + r * 0.2, z: p[2], sx: r, sy: r * rng.range(0.5, 0.9), rot: rng.range(0, 6), color }); }
      else if (u < 0.9) inst.add('bush-sage', { shadow: false }).push({ x: p[0], y: p[1] + 0.35, z: p[2], sx: rng.range(0.8, 1.4), sy: rng.range(0.6, 0.9), rot: rng.range(0, 6), color: '#ffffff' });
      else { const h = rng.range(3.5, 6); inst.add('decor-cactus', { model: 'cactus', shadow: false }).push({ x: p[0], y: p[1], z: p[2], sx: 0.32, sy: h, sz: 0.32, rot: rng.range(0, 6), color: '#4f8448' }); }
    }
    // dry grass clumps on the desert floor, inside the hole and out
    const tn = Math.min(700, Math.floor(budget() / 8));
    for (let i = 0; i < tn; i++) {
      const x = rng.range(b.minX, b.maxX), z = rng.range(b.minZ, b.maxZ);
      const s = terrain.surfaceAt(x, z);
      if (s !== 'rough' && s !== 'waste') continue;
      const k = rng.range(0.5, 1.0);
      inst.add('tuft-desert', { shadow: false, smooth: true }).push({ x, y: groundY(x, z) - 0.03, z, sx: 0.8 * k, sy: 0.7 * k, rot: rng.range(0, 6), color: rng.next() < 0.3 ? '#c9d0a0' : '#ffffff' });
    }
  }
  if (look.tuft) {
    // marram grass: on the dunes, in the rough away from the line of play, and on the land outside
    const path = hole.centerline;
    const tn = Math.min(look.tuft.n, Math.floor(budget() / 8));
    for (let i = 0; i < tn; i++) {
      let x, y, z;
      if (i % 4 === 0) { const p = outside(140); if (!p) continue; [x, y, z] = p; } else {
        x = rng.range(b.minX, b.maxX); z = rng.range(b.minZ, b.maxZ);
        if (terrain.surfaceAt(x, z) !== 'rough') continue;
        if (distToPolygonEdge(x, z, path) < 19) continue;
        y = groundY(x, z);
      }
      const k = rng.range(look.tuft.h[0], look.tuft.h[1]);
      inst.add('tuft-marram', { shadow: false, smooth: true }).push({ x, y: y - 0.04, z, sx: 0.9 * k, sy: k, rot: rng.range(0, 6), tilt: 0, color: rng.next() < 0.35 ? '#e3ecc0' : '#ffffff' });
    }
  }
  // reeds and lily pads round the ponds
  for (const w of ponds) {
    const poly = w.polygon;
    let per = 0;
    for (let i = 0; i < poly.length; i++) { const a = poly[i], c = poly[(i + 1) % poly.length]; per += Math.hypot(c[0] - a[0], c[1] - a[1]); }
    if (look.reeds) {
      const n = Math.min(220, Math.round(per / 0.9));
      const clump = rng.range(0, 10);
      for (let i = 0; i < n; i++) {
        const t = rng.next() * poly.length, k = Math.floor(t), f = t - k;
        // reeds grow in stands, not as an even fringe
        if (Math.sin(t * 1.7 + clump) + 0.4 * Math.sin(t * 5.1) < 0.15) continue;
        const a = poly[k], c = poly[(k + 1) % poly.length];
        const ex = c[0] - a[0], ez = c[1] - a[1], el = Math.hypot(ex, ez) || 1;
        const inward = pointInPolygon(a[0] + ex * 0.5 - (ez / el) * 0.5, a[1] + ez * 0.5 + (ex / el) * 0.5, poly) ? 1 : -1;
        const off = rng.range(-0.3, 1.5) * inward;
        const x = a[0] + ex * f - (ez / el) * off, z = a[1] + ez * f + (ex / el) * off;
        if (!inBounds(x, z)) continue;
        const h = rng.range(1.1, 1.9);
        inst.add('tuft-reed', { shadow: false, smooth: true }).push({ x, y: Math.min(groundY(x, z), w.level) - 0.05, z, sx: 0.7, sy: h, rot: rng.range(0, 6), color: '#ffffff' });
      }
    }
    if (look.pads) {
      const n = Math.min(60, Math.round(per / 3));
      let cx = 0, cz = 0;
      for (const p of poly) { cx += p[0]; cz += p[1]; }
      cx /= poly.length; cz /= poly.length;
      for (let i = 0; i < n; i++) {
        const p = poly[rng.int(0, poly.length - 1)], f = rng.range(0.12, 0.42);
        const x = p[0] + (cx - p[0]) * f + rng.range(-1.5, 1.5), z = p[1] + (cz - p[1]) * f + rng.range(-1.5, 1.5);
        if (!pointInPolygon(x, z, poly) || distToPolygonEdge(x, z, poly) < 1.2) continue;
        const s = rng.range(0.22, 0.42);
        inst.add('pad', { shadow: false, smooth: true }).push({ x, y: w.level + 0.035, z, sx: s, sy: 1, sz: s, rot: rng.range(0, 6), color: rng.next() < 0.5 ? '#4d8a3e' : '#5d9a48' });
      }
    }
  }

  // ---- stakes: white = out of bounds, red = penalty area (ponds, streams and dry washes)
  const stakeRow = (poly, color, gap, closed = true) => {
    const m = closed ? poly.length : poly.length - 1;
    let carry = 0;
    for (let i = 0; i < m; i++) {
      const a = poly[i], c = poly[(i + 1) % poly.length];
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
      let d = carry;
      for (; d < len; d += gap) {
        const x = a[0] + ((c[0] - a[0]) * d) / len, z = a[1] + ((c[1] - a[1]) * d) / len;
        if (x <= b.minX + 0.5 || x >= b.maxX - 0.5 || z <= b.minZ + 0.5 || z >= b.maxZ - 0.5) continue;
        inst.add('stake', { shadow: false }).push({ x, y: groundY(x, z) - 0.05, z, sx: 1, sy: color === '#f7f7f2' ? 1.15 : 0.8, color });
      }
      carry = d - len;
    }
  };
  for (const poly of hole.ob) stakeRow(poly, '#f7f7f2', 12);
  for (const w of hole.water) if (!w.sea) stakeRow(w.polygon, '#d8402c', w.follow ? 16 : 11);
  // the edge of the hole rectangle is out of bounds too: a line of white stakes marks it, except in the sea
  {
    const edge = [[b.minX + 0.6, b.minZ + 0.6], [b.maxX - 0.6, b.minZ + 0.6], [b.maxX - 0.6, b.maxZ - 0.6], [b.minX + 0.6, b.maxZ - 0.6]];
    for (let i = 0; i < 4; i++) {
      const a = edge[i], c = edge[(i + 1) % 4];
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]), n = Math.round(len / 18);
      for (let k = 0; k < n; k++) {
        const x = a[0] + ((c[0] - a[0]) * k) / n, z = a[1] + ((c[1] - a[1]) * k) / n;
        const s = terrain.surfaceAt(x, z);
        if (s === 'water' || s === 'ob') continue;
        inst.add('stake', { shadow: false }).push({ x, y: groundY(x, z) - 0.05, z, sx: 1.4, sy: 1.25, color: '#f7f7f2' });
      }
    }
  }

  // ---- the tee: markers either side of the ball, and a sign with the hole number, par and length
  const tee = hole.tees[0].pos, nextPt = hole.centerline[1];
  const tl = Math.hypot(nextPt[0] - tee[0], nextPt[1] - tee[1]) || 1;
  const tdx = (nextPt[0] - tee[0]) / tl, tdz = (nextPt[1] - tee[1]) / tl;
  const faceTee = Math.atan2(-tdx, -tdz);            // a thing turned by this looks back down the line at the player
  {
    const half = hole.targets ? 10.5 : 2.6;
    for (const s of [-1, 1]) {
      const x = tee[0] - tdz * s * half - tdx * 0.35, z = tee[1] + tdx * s * half - tdz * 0.35;
      inst.add(`marker-${look.markerShape}`).push({ x, y: groundY(x, z), z, sx: 1, sy: 1, rot: faceTee, color: look.marker });
    }
  }
  if (!hole.targets) {
    const x = tee[0] - tdz * -5.2 + tdx * 4.2, z = tee[1] + tdx * -5.2 + tdz * 4.2;
    const H = 1.55, bw = 0.92, bh = 0.66, y = groundY(x, z);
    const postGeo = signPost(H, bw, bh);
    const postMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    const post = new THREE.Mesh(postGeo, postMat);
    post.position.set(x, y - 0.05, z); post.rotation.y = faceTee - 0.35; post.castShadow = true;
    const tex = boardTexture([[hole.number, 92, 62], [`Par ${hole.par}`, 36, 126], [`${hole.lengthM} m`, 30, 162]]);
    const faceGeo = new THREE.PlaneGeometry(bw, bh);
    faceGeo.translate(0, H - bh / 2, 0.001);
    const faceMat = new THREE.MeshBasicMaterial({ map: tex, color: '#e6e6e6' });   // not lit: it must be readable with the sun behind it
    const face = new THREE.Mesh(faceGeo, faceMat);
    post.add(face);
    post.name = 'tee-sign';
    group.add(post);
    disposables.push(postGeo, postMat, tex, faceGeo, faceMat);
    triangles += triangleCount(postGeo) + 2;
  }

  // ---- pins: cup and flag. The range has one on every target.
  const flags = [];
  const pins = hole.targets ? hole.targets.map((t) => t.pos) : [hole.pin];
  // the cup: a dark disc with a white liner rim, one mesh
  const cupGeo = (() => {
    const disc = new THREE.CircleGeometry(HOLE_RADIUS, 16).toNonIndexed(), rim = new THREE.RingGeometry(HOLE_RADIUS, HOLE_RADIUS + 0.012, 16).toNonIndexed();
    const tint = (g, v) => g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 3).fill(v), 3));
    tint(disc, 0.004); tint(rim, 0.85);
    const g = mergeGeometries([disc, rim]);
    disc.dispose(); rim.dispose();
    g.rotateX(-Math.PI / 2);
    return g;
  })();
  const cupMat = new THREE.MeshBasicMaterial({ vertexColors: true });
  disposables.push(cupGeo, cupMat);
  const flagColors = ['#e3382c', '#f0c22e', '#2f6fd0', '#f2f2f2', '#e3382c'];
  pins.forEach((p, i) => {
    const y = groundY(p[0], p[1]);
    const cup = new THREE.Mesh(cupGeo, cupMat);
    cup.position.set(p[0], y + 0.006, p[1]);
    group.add(cup);
    const f = makeFlag(hole.targets ? flagColors[i % flagColors.length] : look.flag);
    f.group.position.set(p[0], y, p[1]);
    f.pos = new THREE.Vector3(p[0], y, p[1]);
    group.add(f.group);
    disposables.push(...f.dispose);
    flags.push(f);
  });

  // ---- range: a distance board beside each target, hitting bays along the tee line
  if (hole.targets) {
    const tex = signTexture(hole.targets.map((t) => t.distanceM));
    const mat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide });
    const postMat = new THREE.MeshLambertMaterial({ color: '#3a3a36' });
    const boards = [], posts = [];
    hole.targets.forEach((t, i) => {
      const w = 2.2 + t.distanceM / 50, h = w / 2;
      const geo = new THREE.PlaneGeometry(w, h);
      const uv = geo.attributes.uv;
      for (let k = 0; k < uv.count; k++) uv.setX(k, (i + uv.getX(k)) / hole.targets.length);
      const side = t.pos[0] > 0 ? 1 : -1;
      const x = t.pos[0] + side * (t.radiusM + w / 2 + 1.5), z = t.pos[1];
      const y = groundY(x, z);
      geo.translate(x, y + h / 2 + 0.9, z);
      boards.push(geo);
      for (const s of [-1, 1]) { const pg = new THREE.BoxGeometry(0.12, h + 0.9, 0.12); pg.translate(x + s * (w / 2 - 0.1), y + (h + 0.9) / 2, z - 0.07); posts.push(pg); }
      triangles += 2 + 24;
    });
    const boardGeo = mergeGeometries(boards), postGeo = mergeGeometries(posts);
    for (const g of [...boards, ...posts]) g.dispose();
    group.add(new THREE.Mesh(boardGeo, mat), new THREE.Mesh(postGeo, postMat));
    disposables.push(tex, mat, postMat, boardGeo, postGeo);
    // bays: a mat and a divider rail for each, one mesh for the lot
    const tb = hole.teeBox;
    let x0 = Infinity, x1 = -Infinity;
    for (const p of tb) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); }
    const bays = 7, bw = (x1 - x0) / bays;
    const posA = [], colA = [];
    const quad = (ax, az, cx, cz, y, rgb) => { posA.push(ax, y, az, ax, y, cz, cx, y, cz, ax, y, az, cx, y, cz, cx, y, az); for (let k = 0; k < 6; k++) colA.push(...rgb); };
    const box = (ax, az, cx, cz, y0, y1, rgb) => {
      quad(ax, az, cx, cz, y1, rgb);
      const side = (px, pz, qx, qz) => { posA.push(px, y0, pz, qx, y0, qz, qx, y1, qz, px, y0, pz, qx, y1, qz, px, y1, pz); for (let k = 0; k < 6; k++) colA.push(rgb[0] * 0.75, rgb[1] * 0.75, rgb[2] * 0.75); };
      side(ax, az, cx, az); side(cx, az, cx, cz); side(cx, cz, ax, cz); side(ax, cz, ax, az);
    };
    const gy = groundY(tee[0], tee[1]);
    for (let i = 0; i < bays; i++) {
      const cx = x0 + (i + 0.5) * bw;
      quad(cx - 0.85, tee[1] - 0.95, cx + 0.85, tee[1] + 0.95, gy + 0.004, i === Math.floor(bays / 2) ? [0.035, 0.13, 0.07] : [0.03, 0.1, 0.055]);     // mat, flush with the turf
      quad(cx - 0.85, tee[1] + 0.95, cx + 0.85, tee[1] + 1.01, gy + 0.005, [0.85, 0.85, 0.8]);                                                    // white edge behind it
      box(cx + 1.15, tee[1] + 0.3, cx + 1.45, tee[1] + 0.6, gy, gy + 0.2, [0.55, 0.42, 0.25]);                                                     // ball basket
      quad(cx + 1.17, tee[1] + 0.32, cx + 1.43, tee[1] + 0.58, gy + 0.205, [0.95, 0.93, 0.8]);
    }
    for (let i = 0; i <= bays; i++) {
      const x = x0 + i * bw;
      box(x - 0.035, tee[1] - 0.9, x + 0.035, tee[1] + 1.1, gy, gy + 0.1, [0.8, 0.8, 0.74]);
    }
    const bayGeo = new THREE.BufferGeometry();
    bayGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(posA), 3));
    bayGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colA), 3));
    bayGeo.computeVertexNormals();
    const bayMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const bayMesh = new THREE.Mesh(bayGeo, bayMat);
    bayMesh.name = 'bays'; bayMesh.receiveShadow = true;
    group.add(bayMesh);
    disposables.push(bayGeo, bayMat);
    triangles += posA.length / 9;
  }

  // ---- landmarks: the same thing in the same place from every hole of a course
  const marks = (LANDMARKS[setting] || []).slice();
  if (setting === 'canyon') {
    // a ring of buttes on the skyline, fixed in the course frame
    const r2 = createRng(hashSeed(`skyline:${course.id}`));
    for (let i = 0; i < 11; i++) {
      const a = (i / 11) * Math.PI * 2 + r2.range(-0.15, 0.15), d = r2.range(1300, 2000);
      marks.push({ kind: 'butte', pos: [-100 + Math.cos(a) * d, -40 + Math.sin(a) * d], scale: r2.range(0.8, 1.5) });
    }
  }
  const r3 = createRng(hashSeed(`marks:${course.id}`));
  for (const mk of marks) {
    const [x, z] = setting === 'range' ? mk.pos : toHoleFrame(hole, mk.pos);
    const k = mk.scale || 1, rot0 = r3.range(0, 6.28), tone = r3.next();
    if (inBounds(x, z, 12)) continue;                 // never inside the playing area: nothing there could stop a ball
    const y = apron.heightAt(x, z);
    const roll = ((hole.routing ? hole.routing.bearingDeg : 0) * Math.PI) / 180;
    if (mk.kind === 'butte') {
      const r = 80 * k, h = (70 + 55 * tone) * k;
      inst.add('butte', { shadow: false }).push({ x, y: y - 18, z, sx: r, sy: h, sz: r * (0.65 + 0.35 * tone), rot: rot0 - roll, color: ROCK.canyon[Math.floor(tone * 3.99)] });
    } else if (mk.kind === 'stack') {
      inst.add('stack', { shadow: false }).push({ x, y: seaLevel - 2, z, sx: 9 * k, sy: 26 * k, rot: rot0 - roll, color: '#8a8780' });
    } else if (mk.kind === 'lighthouse') {
      inst.add('lighthouse', { shadow: false }).push({ x, y: Math.max(y, seaLevel) - 1, z, sx: k, sy: k, rot: -roll, color: '#ffffff' });
    } else if (mk.kind === 'arch') {
      inst.add('arch', { shadow: false }).push({ x, y: y - 3, z, sx: k, sy: k, rot: 0.6 - roll, color: ROCK.canyon[1] });
    } else {
      const name = mk.kind === 'spire' ? 'church' : mk.kind;
      if (hasSea && y < seaLevel + 0.5) continue;
      inst.add(name, { shadow: false }).push({ x, y: y - 0.3, z, sx: k, sy: k, rot: (mk.rot || 0.4) - roll, color: '#ffffff' });
    }
  }

  triangles += inst.build();

  let windX = 0, windZ = 0, windSpeed = 0, t = 0;
  return {
    group, skyGroup, sunDir, triangles, flags, tier, apronMat: apron.mat,
    setWind(wind) {
      const d = bearingToDir(wind.dirDeg);
      windX = d[0]; windZ = d[1]; windSpeed = wind.speed;
      for (const f of flags) f.group.rotation.y = Math.atan2(-d[1], d[0]);
      sky.setWind(windX, windZ);
      water.setWind(windX, windZ, windSpeed);
      if (seaWater) seaWater.setWind(windX, windZ, windSpeed);
    },
    update(dt, camera) {
      t += dt;
      skyGroup.position.copy(camera.position);
      for (const f of flags) {
        f.wave(t, windSpeed);
        // far flags are drawn larger so the pin can be seen from the tee
        const k = Math.min(4.5, Math.max(1, camera.position.distanceTo(f.pos) / 55));
        f.group.scale.setScalar(k);
      }
      sky.update(dt, windSpeed);
      water.update(dt, windSpeed);
      if (seaWater) seaWater.update(dt, windSpeed);
    },
    dispose() { for (const d of disposables) d.dispose(); },
  };
}
