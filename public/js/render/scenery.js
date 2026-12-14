// Owner: courses-render. Private helper of world.js.
// Everything round the ground mesh: sky, sun, clouds, land beyond the hole, water,
// trees, rocks, bushes, flags, tee markers, stakes and range signs.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { HOLE_RADIUS } from '../shared/constants.js';
import { bearingToDir, distToPolygonEdge } from '../shared/geom.js';
import { createRng, hashSeed } from '../shared/rng.js';
import { fbm, smoothstep } from '../course/elevation.js';

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();
const Y = new THREE.Vector3(0, 1, 0);

// Push every vertex in or out a little, the same for vertices that share a position.
function jitter(geo, amount, seed) {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const h = hashSeed(`${seed}:${x.toFixed(3)}:${y.toFixed(3)}:${z.toFixed(3)}`) / 4294967296;
    const k = 1 + (h - 0.5) * 2 * amount;
    pos.setXYZ(i, x * k, y * k, z * k);
  }
  geo.computeVertexNormals();
  return geo;
}

function cactusGeometry() {
  const parts = [];
  const col = new THREE.CylinderGeometry(1, 1.05, 1, 7); col.translate(0, 0.5, 0); parts.push(col);
  const cap = new THREE.SphereGeometry(1, 7, 4, 0, Math.PI * 2, 0, Math.PI / 2); cap.scale(1, 0.06, 1); cap.translate(0, 1, 0); parts.push(cap);
  for (const [side, at, up] of [[1, 0.42, 0.3], [-1, 0.55, 0.24]]) {
    const out = new THREE.CylinderGeometry(0.6, 0.6, 2.2, 6); out.rotateZ(Math.PI / 2); out.translate(side * 1.6, 0, 0); out.scale(1, 0.085, 1); out.translate(0, at, 0); parts.push(out);
    const arm = new THREE.CylinderGeometry(0.6, 0.6, 1, 6); arm.translate(0, 0.5, 0); arm.scale(1, up, 1); arm.translate(side * 2.5, at, 0); parts.push(arm);
  }
  const g = mergeGeometries(parts.map((p) => (p.index ? p.toNonIndexed() : p)));
  g.computeVertexNormals();
  return g;
}

// Collects instances per model and builds one InstancedMesh for each at the end.
function instancer(group, disposables) {
  const sets = new Map();
  const add = (key, geoFn, matFn, opts = {}) => {
    if (!sets.has(key)) sets.set(key, { geoFn, matFn, opts, items: [] });
    return sets.get(key).items;
  };
  const build = () => {
    let tris = 0;
    for (const [key, set] of sets) {
      if (!set.items.length) continue;
      const geo = set.geoFn(), mat = set.matFn();
      disposables.push(geo, mat);
      const mesh = new THREE.InstancedMesh(geo, mat, set.items.length);
      mesh.name = key;
      set.items.forEach((it, i) => {
        _q.setFromAxisAngle(Y, it.rot || 0);
        _p.set(it.x, it.y, it.z); _s.set(it.sx, it.sy, it.sz);
        mesh.setMatrixAt(i, _m.compose(_p, _q, _s));
        mesh.setColorAt(i, _c.set(it.color));
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.castShadow = set.opts.shadow !== false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = false;
      group.add(mesh);
      const n = geo.index ? geo.index.count / 3 : geo.attributes.position.count / 3;
      tris += n * set.items.length;
    }
    return tris;
  };
  return { add, build };
}

const flat = (extra = {}) => () => new THREE.MeshLambertMaterial({ flatShading: true, ...extra });
const GEO = {
  trunk: () => { const g = new THREE.CylinderGeometry(0.75, 1, 1, 6, 1, true); g.translate(0, 0.5, 0); return g; },
  round: () => jitter(new THREE.IcosahedronGeometry(1, 1), 0.13, 'round'),
  roundFar: () => jitter(new THREE.IcosahedronGeometry(1, 0), 0.12, 'roundFar'),
  cone: () => { const g = new THREE.ConeGeometry(1, 1, 7, 1, false); return g; },
  cactus: cactusGeometry,
  rock: () => jitter(new THREE.DodecahedronGeometry(1, 0), 0.16, 'rock'),
  spire: () => { const g = jitter(new THREE.CylinderGeometry(0.5, 1, 1, 6, 2).toNonIndexed(), 0.1, 'spire'); g.translate(0, 0.5, 0); return g; },
  bush: () => jitter(new THREE.IcosahedronGeometry(1, 0), 0.15, 'bush'),
  tuft: () => { const g = new THREE.ConeGeometry(1, 1, 4, 1, true); g.translate(0, 0.5, 0); return g; },
  stake: () => { const g = new THREE.BoxGeometry(0.09, 1, 0.09); g.translate(0, 0.5, 0); return g; },
  mesa: () => { const g = jitter(new THREE.CylinderGeometry(0.82, 1, 1, 8, 1).toNonIndexed(), 0.07, 'mesa'); g.translate(0, 0.5, 0); return g; },
};

const CANOPY = {
  oak: ['#3f7d33', '#4a8a39', '#37702e'], beech: ['#4f8f3a', '#5b9a40', '#467f33'], birch: ['#7aa94a', '#86b552'],
  pine: ['#2c5f37', '#27553a', '#32683a'], orchard: ['#6aa650', '#79b257'], scrub: ['#5f7a45', '#6b8450'],
  mesquite: ['#7d8f4c', '#8a9a55', '#6f8246'], apron: ['#35702f', '#3d7a33', '#2f6530', '#447f38'],
};
const TRUNK = { birch: '#d9d4c4', default: '#6b4a32', mesquite: '#5b4636' };
const BUSH = { gorse: ['#8a9a35', '#a3a737', '#74883a'], sage: ['#8f9a78', '#9aa583', '#7f8c6c'], shrub: ['#3f7a3a', '#4b8742'] };
const ROCK = { links: ['#8d8a80', '#9a968a'], parkland: ['#8a8a84', '#7e7f7a'], canyon: ['#a85a3c', '#b96a45', '#96503a', '#c27a52'], range: ['#8a8a84'] };

function addObstacle(inst, o, base, setting, rng) {
  const [x, z] = o.pos;
  const rot = rng.range(0, Math.PI * 2);
  if (o.kind === 'tree') {
    if (o.style === 'cactus') {
      inst.add('cactus', GEO.cactus, flat()).push({ x, y: base, z, sx: o.trunkRadius, sy: o.trunkHeight, sz: o.trunkRadius, rot, color: rng.next() < 0.5 ? '#4f8448' : '#5a8f50' });
      return;
    }
    inst.add('trunk', GEO.trunk, flat()).push({ x, y: base, z, sx: o.trunkRadius, sy: o.canopyY, sz: o.trunkRadius, rot, color: TRUNK[o.style] || TRUNK.default });
    const cols = CANOPY[o.style] || CANOPY.oak;
    const color = cols[rng.int(0, cols.length - 1)];
    const r = o.canopyRadius;
    if (o.style === 'pine') {
      const h = r * 3.3;
      inst.add('cone', GEO.cone, flat()).push({ x, y: base + o.canopyY + r * 0.25, z, sx: r, sy: h, sz: r, rot, color });
    } else {
      const squash = o.style === 'mesquite' ? 0.55 : o.style === 'scrub' ? 0.7 : 0.9;
      inst.add('round', GEO.round, flat()).push({ x, y: base + o.canopyY, z, sx: r, sy: r * squash, sz: r, rot, color });
    }
  } else if (o.kind === 'rock') {
    const cols = ROCK[setting] || ROCK.parkland;
    const color = cols[rng.int(0, cols.length - 1)];
    if (o.style === 'spire') inst.add('spire', GEO.spire, flat()).push({ x, y: base - 0.3, z, sx: o.radius, sy: o.height + 0.3, sz: o.radius, rot, color });
    else inst.add('rock', GEO.rock, flat()).push({ x, y: base + o.height * 0.32, z, sx: o.radius, sy: o.height * 0.68, sz: o.radius * rng.range(0.8, 1), rot, color });
  } else {
    const cols = BUSH[o.style] || BUSH.shrub;
    inst.add('bush', GEO.bush, flat()).push({ x, y: base + o.height * 0.4, z, sx: o.radius, sy: o.height * 0.62, sz: o.radius, rot, color: cols[rng.int(0, cols.length - 1)] });
  }
}

// ---------- land beyond the hole ----------

function makeApron(course, hole, terrain) {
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
    if (kind === 'mesa') return edge + 15 * smoothstep(0, 80, d) * (0.5 + 0.5 * n) + 75 * smoothstep(140, 700, d) * (0.25 + 0.75 * n1);
    if (kind === 'sea') {
      const toSea = smoothstep(-0.3, 0.5, (dx * seaX + dz * seaZ) / d);
      const land = 3.5 * smoothstep(4, 60, d) * n + 9 * smoothstep(200, 800, d) * n1;
      const sea = (-edge - 3) * smoothstep(25, 220, d);
      return edge + land + (sea - land) * toSea;
    }
    return edge + 5 * smoothstep(8, 120, d) * n + 26 * smoothstep(120, 700, d) * (0.35 + 0.65 * n1);
  }

  // perimeter with outward directions; corners get a small fan
  const per = [];
  const step = 8;
  const edge = (x0, z0, x1, z1, ox, oz) => {
    const len = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.round(len / step));
    for (let i = 0; i <= n; i++) per.push([x0 + ((x1 - x0) * i) / n, z0 + ((z1 - z0) * i) / n, ox, oz]);
  };
  const fan = (x, z, a0) => { for (const t of [0.25, 0.5, 0.75]) { const a = a0 + (t * Math.PI) / 2; per.push([x, z, Math.cos(a), Math.sin(a)]); } };
  // clockwise seen from above with +Z down the page: north edge west to east, then east, south, west
  edge(b.minX, b.minZ, b.maxX, b.minZ, 0, -1); fan(b.maxX, b.minZ, -Math.PI / 2);
  edge(b.maxX, b.minZ, b.maxX, b.maxZ, 1, 0); fan(b.maxX, b.maxZ, 0);
  edge(b.maxX, b.maxZ, b.minX, b.maxZ, 0, 1); fan(b.minX, b.maxZ, Math.PI / 2);
  edge(b.minX, b.maxZ, b.minX, b.minZ, -1, 0); fan(b.minX, b.minZ, Math.PI);

  const rings = [0, 7, 28, 75, 170, 380, 800, 1500];
  const P = per.length, K = rings.length;
  const pos = new Float32Array(P * K * 3), col = new Float32Array(P * K * 3);
  const near = new THREE.Color(theme.colors.rough), far = new THREE.Color(theme.colors.far), bed = new THREE.Color(theme.colors.waterBed), fogc = new THREE.Color(theme.fog.color);
  const c = new THREE.Color();
  for (let i = 0; i < P; i++) {
    const [x0, z0, ox, oz] = per[i];
    for (let k = 0; k < K; k++) {
      const x = x0 + ox * rings[k], z = z0 + oz * rings[k];
      let y = k === 0 ? terrain.heightAt(x0, z0) - 0.35 : heightAt(x, z);
      if (k === K - 1) y -= 30;
      const o = (i * K + k) * 3;
      pos[o] = x; pos[o + 1] = y; pos[o + 2] = z;
      c.copy(near).lerp(far, smoothstep(0, 140, rings[k]));
      const shade = 0.88 + 0.24 * (0.5 + 0.5 * fbm(x / 60, z / 60, 21));
      c.multiplyScalar(shade);
      if (kind === 'sea' && y < 0.4) c.copy(bed);
      c.lerp(fogc, 0.35 * smoothstep(500, 1500, rings[k]));
      col[o] = c.r; col[o + 1] = c.g; col[o + 2] = c.b;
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
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, flatShading: kind === 'mesa' });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'apron';
  mesh.receiveShadow = false;
  return { mesh, heightAt, geo, mat, triangles: idx.length / 3 };
}

// ---------- sky ----------

function makeSky(theme) {
  const geo = new THREE.SphereGeometry(2400, 24, 14);
  const pos = geo.attributes.position;
  const col = new Float32Array(pos.count * 3);
  const top = new THREE.Color(theme.sky.top), hor = new THREE.Color(theme.sky.horizon), bot = new THREE.Color(theme.sky.bottom), c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const t = pos.getY(i) / 2400;
    if (t >= 0) c.copy(hor).lerp(top, Math.pow(t, 0.55)); else c.copy(hor).lerp(bot, Math.min(1, -t * 4));
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'sky';
  mesh.renderOrder = -10;
  mesh.frustumCulled = false;
  return { mesh, geo, mat };
}

function radialTexture(inner, outer) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 128;
  const ctx = cv.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, inner); g.addColorStop(0.18, inner); g.addColorStop(1, outer);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function rippleTexture(color) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 256;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 256, 256);
  const rng = createRng(77);
  for (let i = 0; i < 150; i++) {
    const x = rng.next() * 256, y = rng.next() * 256, w = 10 + rng.next() * 34;
    ctx.strokeStyle = i % 3 ? 'rgba(255,255,255,0.16)' : 'rgba(0,20,40,0.14)';
    ctx.lineWidth = 1 + rng.next() * 1.5;
    for (const [ox, oy] of [[0, 0], [256, 0], [-256, 0], [0, 256], [0, -256]]) {
      ctx.beginPath();
      ctx.moveTo(x + ox - w / 2, y + oy);
      ctx.quadraticCurveTo(x + ox, y + oy - 3, x + ox + w / 2, y + oy);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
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
  const poleGeo = new THREE.CylinderGeometry(0.022, 0.022, 2.2, 6); poleGeo.translate(0, 1.1, 0);
  const poleMat = new THREE.MeshLambertMaterial({ color: '#f6f2df' });
  const pole = new THREE.Mesh(poleGeo, poleMat); pole.castShadow = true;
  const clothGeo = new THREE.PlaneGeometry(0.72, 0.44, 6, 2); clothGeo.translate(0.36, 1.96, 0);
  const clothMat = new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide });
  const cloth = new THREE.Mesh(clothGeo, clothMat); cloth.castShadow = true;
  const rest = clothGeo.attributes.position.array.slice();
  group.add(pole, cloth);
  return {
    group, dispose: [poleGeo, poleMat, clothGeo, clothMat],
    wave(t, speed) {
      const p = clothGeo.attributes.position;
      const lift = Math.min(1, speed / 4);            // hangs when calm
      const amp = 0.03 + 0.03 * Math.min(1, speed / 8), w = 3 + speed * 1.1;
      for (let i = 0; i < p.count; i++) {
        const x = rest[i * 3], y = rest[i * 3 + 1];
        const droop = (1 - lift) * x * 0.75;
        p.setXYZ(i, x * (1 - 0.3 * (1 - lift)), y - droop, Math.sin(x * 9 - t * w) * amp * (x / 0.72) * (0.4 + lift));
      }
      p.needsUpdate = true;
    },
  };
}

// ---------- the whole scene round one hole ----------

export function buildScenery(course, hole, terrain, { groundY }) {
  const theme = course.theme;
  const group = new THREE.Group();
  group.name = 'scenery';
  const disposables = [];
  const rng = createRng(hashSeed(`scenery:${course.id}:${hole.number}`));
  const b = hole.bounds;
  let triangles = 0;

  // sky, sun disc, clouds
  const sky = makeSky(theme);
  disposables.push(sky.geo, sky.mat);
  const skyGroup = new THREE.Group();
  skyGroup.add(sky.mesh);
  const sunBear = theme.sun.bearingDeg - (hole.routing ? hole.routing.bearingDeg : 0);
  const sd = bearingToDir(sunBear), el = (theme.sun.elevDeg * Math.PI) / 180;
  const sunDir = new THREE.Vector3(sd[0] * Math.cos(el), Math.sin(el), sd[1] * Math.cos(el)).normalize();
  const sunTex = radialTexture('rgba(255,250,230,1)', 'rgba(255,240,200,0)');
  const sunMat = new THREE.SpriteMaterial({ map: sunTex, fog: false, depthWrite: false, depthTest: true, transparent: true });
  const sun = new THREE.Sprite(sunMat);
  sun.scale.set(420, 420, 1);
  sun.position.copy(sunDir).multiplyScalar(2200);
  sun.renderOrder = -9;
  skyGroup.add(sun);
  disposables.push(sunTex, sunMat);
  const cloudGeo = jitter(new THREE.IcosahedronGeometry(1, 1), 0.2, 'cloud');
  const cloudMat = new THREE.MeshBasicMaterial({ color: '#ffffff', fog: false, transparent: true, opacity: 0.9, depthWrite: false });
  const nCloud = theme.clouds || 0;
  const clouds = new THREE.InstancedMesh(cloudGeo, cloudMat, Math.max(1, nCloud * 3));
  let ci = 0;
  for (let i = 0; i < nCloud; i++) {
    const a = rng.range(0, Math.PI * 2), r = rng.range(700, 1900), y = rng.range(380, 620);
    for (let k = 0; k < 3; k++) {
      _p.set(Math.cos(a) * r + rng.range(-90, 90), y + rng.range(-15, 15), Math.sin(a) * r + rng.range(-60, 60));
      _s.set(rng.range(90, 170), rng.range(16, 28), rng.range(60, 110));
      _q.setFromAxisAngle(Y, rng.range(0, 3));
      clouds.setMatrixAt(ci++, _m.compose(_p, _q, _s));
    }
  }
  clouds.count = ci;
  clouds.frustumCulled = false;
  clouds.renderOrder = -8;
  skyGroup.add(clouds);
  disposables.push(cloudGeo, cloudMat);
  group.add(skyGroup);

  // land outside the bounds
  const apron = makeApron(course, hole, terrain);
  group.add(apron.mesh);
  disposables.push(apron.geo, apron.mat);
  triangles += apron.triangles;

  // water
  const ripple = rippleTexture(theme.colors.water);
  disposables.push(ripple);
  const waterMats = [];
  const waterMat = (repeat) => {
    const map = ripple.clone();
    map.needsUpdate = true;
    map.repeat.set(repeat, repeat);
    const m = new THREE.MeshPhongMaterial({ color: '#ffffff', map, transparent: true, opacity: 0.86, shininess: 70, specular: new THREE.Color('#8fa7b5'), side: THREE.DoubleSide });
    waterMats.push(m); disposables.push(m, map);
    return m;
  };
  let seaLevel = null;
  hole.water.forEach((w, i) => {
    if (w.dry) return;
    if (w.sea) { seaLevel = w.level; return; }
    const contour = w.polygon.map((p) => new THREE.Vector2(p[0], p[1]));
    const faces = THREE.ShapeUtils.triangulateShape(contour, []);
    const pos = new Float32Array(w.polygon.length * 3), uv = new Float32Array(w.polygon.length * 2);
    w.polygon.forEach((p, k) => {
      pos[k * 3] = p[0]; pos[k * 3 + 1] = (w.follow ? terrain.waterLevelOf(i, p[0], p[1]) : w.level) + 0.02; pos[k * 3 + 2] = p[1];
      uv[k * 2] = p[0] / 14; uv[k * 2 + 1] = p[1] / 14;
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(faces.flat());
    geo.computeVertexNormals();
    // the surface must face up whatever the winding
    const nrm = geo.attributes.normal;
    for (let k = 0; k < nrm.count; k++) nrm.setXYZ(k, 0, 1, 0);
    const mesh = new THREE.Mesh(geo, waterMat(1));
    mesh.name = 'water'; mesh.receiveShadow = true;
    group.add(mesh); disposables.push(geo);
    triangles += faces.length;
  });
  if (theme.backdrop === 'sea') {
    const geo = new THREE.PlaneGeometry(6000, 6000, 1, 1);
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, waterMat(420));
    mesh.position.set((b.minX + b.maxX) / 2, (seaLevel ?? 0) + 0.02, (b.minZ + b.maxZ) / 2);
    mesh.name = 'sea'; mesh.receiveShadow = true;
    group.add(mesh); disposables.push(geo);
    triangles += 2;
  }

  // trees, rocks, bushes that the ball can hit
  const inst = instancer(group, disposables);
  for (const o of terrain.obstacles) addObstacle(inst, o, o.base, course.setting, rng);

  // decoration outside the bounds, and grass tufts on links
  const decor = theme.decor || { n: 0 };
  const outside = () => {
    // a point in the band outside the bounds
    for (let t = 0; t < 20; t++) {
      const x = rng.range(b.minX - 260, b.maxX + 260), z = rng.range(b.minZ - 260, b.maxZ + 260);
      if (x > b.minX - 4 && x < b.maxX + 4 && z > b.minZ - 4 && z < b.maxZ + 4) continue;
      const y = apron.heightAt(x, z);
      if (theme.backdrop === 'sea' && y < 0.8) continue;
      return [x, y, z];
    }
    return null;
  };
  if (decor.kind === 'tree') {
    for (let i = 0; i < decor.n; i++) {
      const p = outside(); if (!p) continue;
      const pine = rng.next() < 0.3, r = rng.range(3.5, 6), h = rng.range(4, 7);
      const color = CANOPY.apron[rng.int(0, CANOPY.apron.length - 1)];
      inst.add('trunk', GEO.trunk, flat()).push({ x: p[0], y: p[1], z: p[2], sx: 0.4, sy: h + r * 0.6, sz: 0.4, color: TRUNK.default });
      if (pine) inst.add('cone', GEO.cone, flat()).push({ x: p[0], y: p[1] + h + r * 1.2, z: p[2], sx: r * 0.6, sy: r * 2.6, sz: r * 0.6, color: CANOPY.pine[i % 3] });
      else inst.add('roundFar', GEO.roundFar, flat(), { shadow: false }).push({ x: p[0], y: p[1] + h + r * 0.6, z: p[2], sx: r, sy: r * 0.9, sz: r, rot: rng.range(0, 6), color });
    }
  } else if (decor.kind === 'rock') {
    for (let i = 0; i < decor.n; i++) {
      const p = outside(); if (!p) continue;
      const color = ROCK.canyon[rng.int(0, ROCK.canyon.length - 1)];
      if (rng.next() < 0.18) { const r = rng.range(2.5, 5), h = rng.range(8, 20); inst.add('spire', GEO.spire, flat()).push({ x: p[0], y: p[1] - 1, z: p[2], sx: r, sy: h, sz: r, rot: rng.range(0, 6), color }); } else { const r = rng.range(1.5, 5); inst.add('rock', GEO.rock, flat()).push({ x: p[0], y: p[1] + r * 0.2, z: p[2], sx: r, sy: r * rng.range(0.5, 0.9), sz: r, rot: rng.range(0, 6), color }); }
    }
    // far mesas on the skyline
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2 + rng.range(-0.15, 0.15), d = rng.range(520, 1150);
      const x = (b.minX + b.maxX) / 2 + Math.cos(a) * (d + (b.maxX - b.minX) / 2), z = (b.minZ + b.maxZ) / 2 + Math.sin(a) * (d + (b.maxZ - b.minZ) / 2);
      const r = rng.range(70, 190);
      inst.add('mesa', GEO.mesa, flat(), { shadow: false }).push({ x, y: apron.heightAt(x, z) - 25, z, sx: r, sy: rng.range(90, 170), sz: r * rng.range(0.6, 1), rot: rng.range(0, 6), color: ROCK.canyon[i % 4] });
    }
  } else if (decor.kind === 'grass') {
    const path = hole.centerline;
    for (let i = 0; i < decor.n; i++) {
      let x, y, z;
      if (i % 3 === 0) { const p = outside(); if (!p) continue; [x, y, z] = p; } else {
        x = rng.range(b.minX, b.maxX); z = rng.range(b.minZ, b.maxZ);
        if (terrain.surfaceAt(x, z) !== 'rough') continue;
        if (distToPolygonEdge(x, z, path) < 22) continue;
        y = groundY(x, z);
      }
      const s = rng.range(0.5, 1.0);
      inst.add('tuft', GEO.tuft, () => new THREE.MeshLambertMaterial({ flatShading: true, side: THREE.DoubleSide }), { shadow: false }).push({ x, y: y - 0.05, z, sx: 0.5 * s, sy: 0.9 * s, sz: 0.5 * s, rot: rng.range(0, 6), color: i % 2 ? decor.color : '#a39a58' });
    }
  }

  // out of bounds stakes
  for (const poly of hole.ob) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], c = poly[(i + 1) % poly.length];
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]), n = Math.floor(len / 12);
      for (let k = 0; k <= n; k++) {
        const x = a[0] + ((c[0] - a[0]) * k) / (n + 1), z = a[1] + ((c[1] - a[1]) * k) / (n + 1);
        if (x <= b.minX + 0.5 || x >= b.maxX - 0.5 || z <= b.minZ + 0.5 || z >= b.maxZ - 0.5) continue;
        inst.add('stake', GEO.stake, flat(), { shadow: false }).push({ x, y: groundY(x, z), z, sx: 1, sy: 1.1, sz: 1, color: '#f7f7f2' });
      }
    }
  }

  // tee markers
  {
    const t = hole.tees[0].pos, n = hole.centerline[1];
    const len = Math.hypot(n[0] - t[0], n[1] - t[1]) || 1;
    const dx = (n[0] - t[0]) / len, dz = (n[1] - t[1]) / len;
    const geo = new THREE.SphereGeometry(0.11, 10, 8), mat = new THREE.MeshLambertMaterial({ color: course.setting === 'canyon' ? '#d7572f' : course.setting === 'links' ? '#f2efe2' : '#2f6fd0' });
    disposables.push(geo, mat);
    const half = hole.targets ? 9 : 2.4;
    for (const s of [-1, 1]) {
      const x = t[0] - dz * s * half - dx * 0.4, z = t[1] + dx * s * half - dz * 0.4;
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, groundY(x, z) + 0.1, z);
      m.castShadow = true;
      group.add(m);
    }
  }

  // pins: cup and flag. The range has one on every target.
  const flags = [];
  const pins = hole.targets ? hole.targets.map((t) => t.pos) : [hole.pin];
  const cupGeo = new THREE.CircleGeometry(HOLE_RADIUS, 16); cupGeo.rotateX(-Math.PI / 2);
  const cupMat = new THREE.MeshBasicMaterial({ color: '#0c0f0c' });
  disposables.push(cupGeo, cupMat);
  const flagColors = ['#e3382c', '#f0c22e', '#2f6fd0', '#f2f2f2', '#e3382c'];
  pins.forEach((p, i) => {
    const y = groundY(p[0], p[1]);
    const cup = new THREE.Mesh(cupGeo, cupMat);
    cup.position.set(p[0], y + 0.006, p[1]);
    group.add(cup);
    const f = makeFlag(hole.targets ? flagColors[i % flagColors.length] : '#e3382c');
    f.group.position.set(p[0], y, p[1]);
    f.pos = new THREE.Vector3(p[0], y, p[1]);
    group.add(f.group);
    disposables.push(...f.dispose);
    flags.push(f);
  });

  // range: a distance board beside each target
  if (hole.targets) {
    const tex = signTexture(hole.targets.map((t) => t.distanceM));
    const mat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide });
    const postMat = new THREE.MeshLambertMaterial({ color: '#3a3a36' });
    disposables.push(tex, mat, postMat);
    hole.targets.forEach((t, i) => {
      const w = 2.2 + t.distanceM / 50, h = w / 2;
      const geo = new THREE.PlaneGeometry(w, h);
      const uv = geo.attributes.uv;
      for (let k = 0; k < uv.count; k++) uv.setX(k, (i + uv.getX(k)) / hole.targets.length);
      const side = t.pos[0] > 0 ? 1 : -1;
      const x = t.pos[0] + side * (t.radiusM + w / 2 + 1.5), z = t.pos[1];
      const y = groundY(x, z);
      const board = new THREE.Mesh(geo, mat);
      board.position.set(x, y + h / 2 + 0.9, z);
      group.add(board);
      const postGeo = new THREE.BoxGeometry(0.12, h + 0.9, 0.12);
      for (const s of [-1, 1]) { const post = new THREE.Mesh(postGeo, postMat); post.position.set(x + s * (w / 2 - 0.1), y + (h + 0.9) / 2, z - 0.07); group.add(post); }
      disposables.push(geo, postGeo);
      triangles += 2 + 24;
    });
  }

  triangles += inst.build();

  let windX = 0, windZ = 0, windSpeed = 0, t = 0;
  return {
    group, skyGroup, sunDir, triangles, flags,
    setWind(wind) {
      const d = bearingToDir(wind.dirDeg);
      windX = d[0]; windZ = d[1]; windSpeed = wind.speed;
      for (const f of flags) f.group.rotation.y = Math.atan2(-d[1], d[0]);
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
      const drift = 0.012 + windSpeed * 0.006;
      for (const m of waterMats) {
        m.map.offset.x -= windX * drift * dt * (m.map.repeat.x > 10 ? 6 : 1);
        m.map.offset.y -= windZ * drift * dt * (m.map.repeat.x > 10 ? 6 : 1);
      }
      clouds.rotation.y += dt * 0.0006 * (1 + windSpeed);
    },
    dispose() { for (const d of disposables) d.dispose(); },
  };
}
