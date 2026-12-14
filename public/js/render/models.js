// Owner: courses-render. Private helper of scenery.js.
// Low-poly models built in code. Every model is one flat-shaded geometry with vertex colours, so a
// whole kind of tree or rock is one instanced draw call. Canopies and rocks are grey-scale (shading only)
// and take their colour per instance; furniture and landmarks carry their real colours.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createRng, hashSeed } from '../shared/rng.js';

const _c = new THREE.Color();

// Push every vertex in or out a little, the same for vertices that share a position.
export function jitter(geo, amount, seed) {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const h = hashSeed(`${seed}:${x.toFixed(3)}:${y.toFixed(3)}:${z.toFixed(3)}`) / 4294967296;
    const k = 1 + (h - 0.5) * 2 * amount;
    pos.setXYZ(i, x * k, y * k, z * k);
  }
  return geo;
}

// Gives a geometry a colour per triangle. fn(cx, cy, cz, faceIndex, normalY) → [r, g, b] or a number (grey).
function paint(geo, fn) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const pos = g.attributes.position;
  const col = new Float32Array(pos.count * 3);
  for (let f = 0; f < pos.count; f += 3) {
    const ax = pos.getX(f), ay = pos.getY(f), az = pos.getZ(f);
    const bx = pos.getX(f + 1), by = pos.getY(f + 1), bz = pos.getZ(f + 1);
    const cx = pos.getX(f + 2), cy = pos.getY(f + 2), cz = pos.getZ(f + 2);
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    let v = fn((ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3, f / 3, ny / nl);
    if (typeof v === 'number') v = [v, v, v];
    for (let k = 0; k < 3; k++) { col[(f + k) * 3] = v[0]; col[(f + k) * 3 + 1] = v[1]; col[(f + k) * 3 + 2] = v[2]; }
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  return g;
}

function join(parts) {
  const g = mergeGeometries(parts.map((p) => {
    const q = p.index ? p.toNonIndexed() : p;
    if (q.attributes.uv) q.deleteAttribute('uv');
    if (q.attributes.normal) q.deleteAttribute('normal');
    return q;
  }));
  g.computeVertexNormals();
  return g;
}

const hex = (h) => { _c.set(h); return [_c.r, _c.g, _c.b]; };
const shade = (rgb, k) => [rgb[0] * k, rgb[1] * k, rgb[2] * k];
const tri = (pts) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts.flat()), 3)); return g; };

// ---------- trees ----------

// A crown made of several lumps. lobes: [x, y, z, radius, squash]. The crown fits a sphere of radius 1 at the origin.
function crown(lobes, seed, { detail = 0, lo = 0.56, hi = 1.12 } = {}) {
  const rng = createRng(hashSeed(`crown:${seed}`));
  const parts = lobes.map(([x, y, z, r, sq = 0.9], i) => {
    const g = jitter(new THREE.IcosahedronGeometry(1, i === 0 ? detail : 0), 0.14, `${seed}:${i}`);
    g.rotateY(rng.range(0, 6.28)); g.rotateX(rng.range(-0.4, 0.4));
    g.scale(r, r * sq, r);
    g.translate(x, y, z);
    return g;
  });
  // darker underneath and inside, lighter on top: reads as depth without any texture
  return join(parts.map((g) => paint(g, (cx, cy, cz, f, ny) => {
    const up = Math.min(1, Math.max(0, (cy + 0.9) / 1.7));
    const core = Math.min(1, Math.hypot(cx, cz) * 0.9 + 0.35);
    return (lo + (hi - lo) * up) * (0.86 + 0.14 * core) * (0.93 + 0.14 * rng.next()) * (0.92 + 0.08 * Math.max(0, ny));
  })));
}

const CROWNS = {
  oak: [[0, 0.02, 0, 0.74, 0.85], [0.52, -0.12, 0.12, 0.5], [-0.46, -0.06, 0.28, 0.52], [-0.14, -0.1, -0.55, 0.5], [0.3, 0.1, -0.4, 0.46], [0.05, 0.42, 0.08, 0.5]],
  beech: [[0, 0.05, 0, 0.72, 1.05], [0.42, -0.3, 0.2, 0.46], [-0.4, -0.28, -0.22, 0.48], [0.05, -0.34, -0.46, 0.42], [0, 0.52, 0, 0.5, 1.0], [-0.2, 0.2, 0.42, 0.42]],
  birch: [[0, 0.1, 0, 0.58, 1.2], [0.3, -0.32, 0.1, 0.4, 1.0], [-0.28, -0.2, -0.16, 0.42, 1.1], [0.02, 0.58, 0, 0.36, 1.2]],
  orchard: [[0, 0, 0, 0.78, 0.72], [0.4, 0.06, 0.25, 0.48, 0.8], [-0.42, 0.02, -0.2, 0.5, 0.8]],
  scrub: [[0.1, 0, 0, 0.66, 0.6], [0.52, -0.1, 0.05, 0.5, 0.5], [-0.28, 0.02, 0.1, 0.46, 0.62], [0.85, -0.22, 0, 0.3, 0.4]],   // leans along +x: turned to the wind
  mesquite: [[0, 0.05, 0, 0.7, 0.42], [0.5, 0, 0.2, 0.52, 0.4], [-0.5, 0.02, -0.15, 0.54, 0.4], [0.05, 0.02, -0.52, 0.46, 0.38], [-0.1, 0, 0.52, 0.44, 0.38]],
  far: [[0, 0, 0, 0.82, 0.92], [0.42, -0.1, 0.2, 0.52], [-0.38, 0.05, -0.3, 0.5]],
};

function pineCrown(seed) {
  const rng = createRng(hashSeed(`pine:${seed}`));
  // tiers of an open cone, each a little smaller, the lowest drooping widest. Units of canopy radius.
  const tiers = [[-1.35, 1.0, 1.25], [-0.55, 0.8, 1.2], [0.25, 0.58, 1.15], [0.95, 0.34, 1.0]];
  return join(tiers.map(([y, r, h], i) => {
    const g = new THREE.ConeGeometry(r, h, 7, 1, true);
    g.translate(0, y + h / 2, 0);
    g.rotateY(i * 0.45 + rng.range(0, 0.3));
    return paint(g, (cx, cy) => (0.6 + 0.4 * (i / 3)) * (0.85 + 0.25 * Math.min(1, Math.max(0, (cy - y) / h))) * (0.94 + 0.12 * rng.next()));
  }));
}

function trunk() {
  // flared at the root, thinner at the top. Height 1, base radius 1.
  const pts = [new THREE.Vector2(1.25, 0), new THREE.Vector2(0.85, 0.07), new THREE.Vector2(0.72, 0.35), new THREE.Vector2(0.55, 1)];
  const g = new THREE.LatheGeometry(pts, 6);
  return paint(g, (cx, cy, cz, f) => 0.78 + 0.3 * ((f * 7) % 5) / 5 - 0.12 * cy);
}

function cactus() {
  const parts = [];
  const col = new THREE.CylinderGeometry(0.92, 1.05, 1, 7); col.translate(0, 0.5, 0); parts.push(col);
  const cap = new THREE.SphereGeometry(0.92, 7, 3, 0, Math.PI * 2, 0, Math.PI / 2); cap.scale(1, 0.09, 1); cap.translate(0, 1, 0); parts.push(cap);
  for (const [side, at, up] of [[1, 0.42, 0.3], [-1, 0.55, 0.24]]) {
    const out = new THREE.CylinderGeometry(0.6, 0.6, 2.2, 6); out.rotateZ(Math.PI / 2); out.translate(side * 1.6, 0, 0); out.scale(1, 0.085, 1); out.translate(0, at, 0); parts.push(out);
    const arm = new THREE.CylinderGeometry(0.55, 0.6, 1, 6); arm.translate(0, 0.5, 0); arm.scale(1, up, 1); arm.translate(side * 2.5, at, 0); parts.push(arm);
    const tip = new THREE.SphereGeometry(0.55, 6, 2, 0, Math.PI * 2, 0, Math.PI / 2); tip.scale(1, 0.06, 1); tip.translate(side * 2.5, at + up, 0); parts.push(tip);
  }
  // ribs: alternate faces a little darker
  return join(parts.map((p) => paint(p, (cx, cy, cz, f) => (Math.floor(f / 2) % 2 ? 0.86 : 1.04))));
}

// ---------- rocks ----------

function boulder(seed, detail = 1, jit = 0.2) {
  const g = jitter(detail > 0 ? new THREE.IcosahedronGeometry(1, detail) : new THREE.DodecahedronGeometry(1, 0), jit, seed);
  const rng = createRng(hashSeed(`rock:${seed}`));
  return join([paint(g, (cx, cy, cz, f, ny) => (0.68 + 0.26 * Math.min(1, Math.max(0, cy * 0.5 + 0.5)) + 0.12 * Math.max(0, ny)) * (0.9 + 0.2 * rng.next()))]);
}

// Layered rock tower. bands colour by height; cap adds a wider block on a narrow neck (a balanced rock).
function tower(seed, { sides = 7, profile, bands = 7, cap = false } = {}) {
  const rng = createRng(hashSeed(`tower:${seed}`));
  const pts = profile.map(([r, y]) => new THREE.Vector2(r, y));
  const parts = [jitter(new THREE.LatheGeometry(pts, sides), 0.07, seed)];
  const top = pts[pts.length - 1];
  const lid = new THREE.CircleGeometry(top.x, sides); lid.rotateX(-Math.PI / 2); lid.translate(0, top.y, 0); parts.push(lid);
  if (cap) {
    const block = jitter(new THREE.DodecahedronGeometry(0.62, 0), 0.16, `${seed}:cap`);
    block.scale(1, 0.62, 1); block.translate(0.08, top.y + 0.28, 0); parts.push(block);
  }
  const tone = Array.from({ length: bands + 4 }, () => rng.range(0.72, 1.12));
  return join(parts.map((p) => paint(p, (cx, cy, cz, f, ny) => tone[Math.min(tone.length - 1, Math.max(0, Math.floor(cy * bands + rng.range(-0.15, 0.15))))] * (0.9 + 0.16 * Math.max(0, ny)))));
}

// ---------- bushes and grasses ----------

function bush(kind, seed) {
  const rng = createRng(hashSeed(`bush:${kind}:${seed}`));
  const lobes = kind === 'sage' ? [[0, 0, 0, 0.8, 0.7], [0.5, -0.1, 0.2, 0.5, 0.6], [-0.45, -0.08, -0.25, 0.52, 0.6]]
    : [[0, 0.05, 0, 0.75, 0.8], [0.5, -0.1, 0.15, 0.55, 0.7], [-0.42, -0.05, 0.3, 0.56, 0.7], [-0.1, -0.1, -0.52, 0.5, 0.7]];
  const leaf = kind === 'gorse' ? hex('#5f7a33') : kind === 'sage' ? hex('#8f9b78') : hex('#40793b');
  const bloom = kind === 'gorse' ? hex('#e8c62c') : kind === 'sage' ? hex('#b3bb9c') : hex('#5a9648');
  const parts = lobes.map(([x, y, z, r, sq], i) => {
    const g = jitter(new THREE.IcosahedronGeometry(1, 0), 0.16, `${kind}:${seed}:${i}`);
    g.rotateY(rng.range(0, 6.28));
    g.scale(r, r * sq, r); g.translate(x, y, z);
    return paint(g, (cx, cy, cz, f, ny) => {
      const up = Math.min(1, Math.max(0, (cy + 0.6) / 1.2));
      const flower = ny > 0.15 && rng.next() < (kind === 'gorse' ? 0.42 : 0.3);
      return shade(flower ? bloom : leaf, (0.62 + 0.5 * up) * (0.92 + 0.16 * rng.next()));
    });
  });
  return join(parts);
}

// A clump of blades. Height 1, footprint about 0.5.
function tuft(seed, { blades = 6, lean = 0.5, width = 0.07, base = '#7f8a48', tip = '#d6c57c', head = null } = {}) {
  const rng = createRng(hashSeed(`tuft:${seed}`));
  const b = hex(base), t = hex(tip);
  const pos = [], col = [];
  for (let i = 0; i < blades; i++) {
    const a = (i / blades) * Math.PI * 2 + rng.range(-0.3, 0.3), h = rng.range(0.65, 1), l = rng.range(0.25, 1) * lean;
    const dx = Math.cos(a), dz = Math.sin(a), w = width;
    const bx = dx * 0.14, bz = dz * 0.14;
    pos.push(bx - dz * w, 0, bz + dx * w, bx + dz * w, 0, bz - dx * w, bx + dx * l * h, h, bz + dz * l * h);
    const k = rng.range(0.85, 1.1);
    col.push(...shade(b, k * 0.9), ...shade(b, k * 0.9), ...shade(t, k));
    if (head && i % 3 === 0) {
      // seed head: a short dark spike near the tip
      const hx = bx + dx * l * h * 0.92, hz = bz + dz * l * h * 0.92, hc = hex(head);
      pos.push(hx - 0.035, h * 0.78, hz, hx + 0.035, h * 0.78, hz, hx, h * 1.02, hz);
      col.push(...hc, ...hc, ...shade(hc, 0.8));
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 3));
  g.computeVertexNormals();
  // blades are lit as if they faced up, so a clump is not half black
  const n = g.attributes.normal;
  for (let i = 0; i < n.count; i++) n.setXYZ(i, 0, 1, 0);
  return g;
}

function lilyPad() {
  const pts = [];
  const N = 8;
  for (let i = 1; i < N - 1; i++) {
    const a0 = (i / N) * Math.PI * 2, a1 = ((i + 1) / N) * Math.PI * 2;
    pts.push([0, 0, 0], [Math.cos(a1), 0, Math.sin(a1)], [Math.cos(a0), 0, Math.sin(a0)]);
  }
  const g = tri(pts);
  const out = paint(g, (cx, cy, cz, f) => 0.85 + 0.2 * (f % 2));
  out.computeVertexNormals();
  return out;
}

// ---------- flag, markers, signs ----------

function stake() {
  const g = new THREE.BoxGeometry(0.09, 1, 0.09); g.translate(0, 0.5, 0);
  // the top fifth is dark, like a painted cap
  return join([paint(g, (cx, cy) => (cy > 0.9 ? 0.35 : 1))]);
}

function teeMarker(shape) {
  if (shape === 'stone') return join([paint(jitter(new THREE.DodecahedronGeometry(0.13, 0), 0.12, 'stone').scale(1.25, 0.72, 1), (cx, cy) => 0.8 + 1.2 * Math.max(0, cy))]);
  if (shape === 'rock') return join([paint(jitter(new THREE.IcosahedronGeometry(0.13, 0), 0.18, 'mrock').scale(1.1, 0.8, 1), (cx, cy) => 0.78 + 1.4 * Math.max(0, cy))]);
  // a painted block on two short pegs
  const block = new THREE.BoxGeometry(0.3, 0.11, 0.11); block.translate(0, 0.115, 0);
  const pegs = [-0.09, 0.09].map((x) => { const p = new THREE.CylinderGeometry(0.014, 0.014, 0.08, 5); p.translate(x, 0.04, 0); return paint(p, () => 0.35); });
  return join([paint(block, (cx, cy, cz, f, ny) => (ny > 0.5 ? 1.12 : 0.9)), ...pegs]);
}

// Sign beside the tee: a post and a board. The board face takes a canvas texture, so it is a separate mesh.
export function signPost(height, boardW, boardH) {
  const post = new THREE.BoxGeometry(0.09, height, 0.09); post.translate(0, height / 2, -0.06);
  const back = new THREE.BoxGeometry(boardW + 0.08, boardH + 0.08, 0.04); back.translate(0, height - boardH / 2, -0.025);
  const wood = hex('#6a4a2e');
  return join([paint(post, () => shade(wood, 0.9)), paint(back, (cx, cy, cz, f, ny) => shade(wood, ny > 0.5 ? 1.15 : 1))]);
}

// ---------- landmarks ----------

function lighthouse() {
  const white = hex('#f2efe6'), red = hex('#c8402e'), dark = hex('#2b2f33'), stone = hex('#77756c'), glass = hex('#ffe9a8');
  const parts = [];
  const rock = jitter(new THREE.ConeGeometry(26, 14, 9, 2), 0.14, 'lh-rock'); rock.translate(0, 3, 0);
  parts.push(paint(rock, (cx, cy, cz, f, ny) => shade(stone, 0.75 + 0.3 * Math.max(0, ny) + 0.1 * (f % 3) / 3)));
  // tower in bands
  const H = 30, r0 = 4.6, r1 = 3.2, bands = 5;
  for (let i = 0; i < bands; i++) {
    const a = i / bands, b = (i + 1) / bands;
    const g = new THREE.CylinderGeometry(r0 + (r1 - r0) * b, r0 + (r1 - r0) * a, H / bands, 10, 1, true);
    g.translate(0, 9 + (a + b) / 2 * H, 0);
    parts.push(paint(g, (cx, cy, cz, f) => shade(i % 2 ? red : white, 0.9 + 0.12 * ((f >> 1) % 2))));
  }
  const gallery = new THREE.CylinderGeometry(4.3, 4.3, 0.8, 10); gallery.translate(0, 9 + H + 0.4, 0); parts.push(paint(gallery, () => dark));
  const lamp = new THREE.CylinderGeometry(2.4, 2.4, 3.4, 8); lamp.translate(0, 9 + H + 2.5, 0); parts.push(paint(lamp, () => glass));
  const roof = new THREE.ConeGeometry(3.1, 2.8, 8); roof.translate(0, 9 + H + 5.6, 0); parts.push(paint(roof, () => red));
  return join(parts);
}

function house({ w = 16, d = 9, h = 4.2, roof = 3.2, wall = '#efe6d2', tile = '#8a4a36', porch = false, chimney = true } = {}) {
  const wc = hex(wall), tc = hex(tile), dk = hex('#2f3a3f');
  const parts = [];
  const box = new THREE.BoxGeometry(w, h, d); box.translate(0, h / 2, 0);
  parts.push(paint(box, (cx, cy, cz, f, ny) => shade(wc, ny > 0.5 ? 1.05 : 0.93 + 0.08 * (f % 2))));
  // gable roof: two slopes and two ends
  const hw = w / 2 + 0.6, hd = d / 2 + 0.6;
  const A = [-hw, h, -hd], B = [hw, h, -hd], C = [hw, h, hd], D = [-hw, h, hd], E = [-hw, h + roof, 0], F = [hw, h + roof, 0];
  parts.push(paint(tri([A, E, F, A, F, B, D, C, F, D, F, E, A, D, E, B, F, C]), (cx, cy, cz, f) => shade(tc, f < 2 ? 1.08 : f < 4 ? 0.82 : 0.95)));
  // windows and a door on the long sides
  for (const side of [-1, 1]) {
    for (let i = 0; i < 5; i++) {
      const x = -w / 2 + (i + 0.5) * (w / 5), isDoor = i === 2 && side === 1;
      const q = new THREE.PlaneGeometry(isDoor ? 1.3 : 1.6, isDoor ? 2.4 : 1.4);
      if (side < 0) q.rotateY(Math.PI);
      q.translate(x, isDoor ? 1.2 : h * 0.58, side * (d / 2 + 0.03));
      parts.push(paint(q, () => dk));
    }
  }
  if (chimney) { const c = new THREE.BoxGeometry(1.1, 2.6, 1.1); c.translate(w * 0.28, h + roof * 0.75, 0); parts.push(paint(c, () => shade(tc, 0.7))); }
  if (porch) {
    const deck = new THREE.BoxGeometry(w * 0.7, 0.3, 3); deck.translate(0, h * 0.72, d / 2 + 1.5); parts.push(paint(deck, () => shade(tc, 0.9)));
    for (const x of [-w * 0.33, 0, w * 0.33]) { const p = new THREE.BoxGeometry(0.22, h * 0.72, 0.22); p.translate(x, h * 0.36, d / 2 + 2.8); parts.push(paint(p, () => shade(wc, 0.9))); }
  }
  return join(parts);
}

function church() {
  const stone = hex('#c9c3b2'), slate = hex('#4c5560');
  const parts = [];
  const nave = house({ w: 18, d: 8, h: 6, roof: 4.5, wall: '#c9c3b2', tile: '#4c5560', chimney: false });
  nave.translate(-6, 0, 0); parts.push(nave);
  const twr = new THREE.BoxGeometry(6, 17, 6); twr.translate(6, 8.5, 0); parts.push(paint(twr, (cx, cy, cz, f) => shade(stone, 0.9 + 0.1 * (f % 2))));
  const sp = new THREE.ConeGeometry(4.3, 15, 4); sp.rotateY(Math.PI / 4); sp.translate(6, 24.5, 0); parts.push(paint(sp, (cx, cy, cz, f) => shade(slate, 0.85 + 0.2 * (f % 2))));
  return join(parts);
}

function arch() {
  const rng = createRng(77);
  const tone = () => rng.range(0.78, 1.1);
  const parts = [];
  const block = (w, h, d, x, y, z, seed) => {
    const g = jitter(new THREE.BoxGeometry(w, h, d, 2, 3, 1), 0.06, seed); g.translate(x, y, z);
    const t = [tone(), tone(), tone(), tone(), tone(), tone()];
    return paint(g, (cx, cy) => t[Math.min(5, Math.max(0, Math.floor(((cy - y) / h + 0.5) * 6)))]);
  };
  parts.push(block(16, 44, 18, -24, 22, 0, 'arch-a'), block(14, 40, 16, 24, 20, 0, 'arch-b'), block(70, 13, 17, 0, 46, 0, 'arch-c'));
  return join(parts);
}

function seaStack() {
  return tower('stack', { sides: 7, bands: 5, profile: [[1.25, -0.25], [1.0, 0.1], [0.82, 0.5], [0.7, 0.85], [0.42, 1.0]] });
}

// ---------- the catalogue ----------

const cache = new Map();
const BUILDERS = {
  trunk,
  'crown-oak': () => crown(CROWNS.oak, 'oak', { detail: 1 }),
  'crown-beech': () => crown(CROWNS.beech, 'beech', { detail: 1 }),
  'crown-birch': () => crown(CROWNS.birch, 'birch', { lo: 0.7, hi: 1.15 }),
  'crown-orchard': () => crown(CROWNS.orchard, 'orchard', { lo: 0.66 }),
  'crown-scrub': () => crown(CROWNS.scrub, 'scrub', { lo: 0.6 }),
  'crown-mesquite': () => crown(CROWNS.mesquite, 'mesquite', { lo: 0.62 }),
  'crown-oak-lo': () => crown(CROWNS.oak, 'oak'),
  'crown-beech-lo': () => crown(CROWNS.beech, 'beech'),
  'crown-far': () => crown(CROWNS.far, 'far', { lo: 0.6 }),
  'crown-pine': () => pineCrown('pine'),
  cactus,
  rock: () => boulder('rock', 1, 0.2),
  'rock-far': () => boulder('rock-far', 0, 0.16),
  slab: () => { const g = boulder('slab', 0, 0.14); g.scale(1, 0.55, 0.8); return g; },
  spire: () => tower('spire', { sides: 6, bands: 7, cap: true, profile: [[1.05, 0], [0.8, 0.18], [0.62, 0.45], [0.5, 0.7], [0.34, 0.86], [0.3, 0.92]] }),
  hoodoo: () => tower('hoodoo', { sides: 6, bands: 8, profile: [[1.0, 0], [0.74, 0.2], [0.66, 0.5], [0.5, 0.8], [0.38, 1.0]] }),
  butte: () => tower('butte', { sides: 10, bands: 9, profile: [[1.55, 0], [1.05, 0.34], [0.98, 0.42], [0.92, 0.96], [0.86, 1.0]] }),
  'bush-gorse': () => bush('gorse', 1),
  'bush-sage': () => bush('sage', 1),
  'bush-shrub': () => bush('shrub', 1),
  'tuft-marram': () => tuft('marram', { blades: 11, lean: 0.6, width: 0.1, base: '#a3a55f', tip: '#f0e3a6' }),
  'tuft-reed': () => tuft('reed', { blades: 6, lean: 0.16, base: '#4f7a3c', tip: '#8fa858', head: '#4a3524' }),
  'tuft-desert': () => tuft('desert', { blades: 8, lean: 0.75, width: 0.09, base: '#b3a468', tip: '#f0dfa6' }),
  pad: lilyPad,
  stake,
  'marker-block': () => teeMarker('block'), 'marker-stone': () => teeMarker('stone'), 'marker-rock': () => teeMarker('rock'),
  lighthouse, stack: seaStack, arch, church,
  hut: () => house({ w: 5, d: 3.6, h: 2.4, roof: 1.5, wall: '#e9e4d6', tile: '#3d4a52', chimney: false }),
  clubhouse: () => house({ w: 26, d: 11, h: 4.6, roof: 3.6, wall: '#f1ead9', tile: '#7d4634', porch: true }),
};

// Geometries are shared by every hole and kept for the life of the page.
export function model(name) {
  if (!cache.has(name)) {
    const make = BUILDERS[name];
    if (!make) throw new Error(`no model ${name}`);
    cache.set(name, make());
  }
  return cache.get(name);
}
export const triangleCount = (geo) => (geo.index ? geo.index.count : geo.attributes.position.count) / 3;
export function disposeModels() { for (const g of cache.values()) g.dispose(); cache.clear(); }
