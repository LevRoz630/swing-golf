// Owner: courses-render. Pure. See SPEC.md section 7.
// Height comes from a 2 m grid of triangles. Cells that hold a green, tee, bunker or water edge
// are refined to 0.5 m. render/world.js builds its mesh from the same triangles, so the ball
// sits exactly on the drawn ground.

import { SURFACE } from '../shared/constants.js';
import { bearingToDir, pointInPolygon, distToPolygonEdge } from '../shared/geom.js';
import { makeBase, smoothstep } from './elevation.js';

export const CELL = 2;        // coarse cell, metres
export const SUB = 4;         // fine cells per coarse cell side (0.5 m)
const SUB1 = SUB + 1;
const SUBN = SUB1 * SUB1;
const SURF_STEP = 0.5;

export const SURFACE_CODES = [
  SURFACE.ROUGH, SURFACE.WASTE, SURFACE.FAIRWAY, SURFACE.FRINGE, SURFACE.TEE,
  SURFACE.BUNKER, SURFACE.GREEN, SURFACE.WATER, SURFACE.OB,
];
const CODE = Object.fromEntries(SURFACE_CODES.map((s, i) => [s, i]));

function prep(polygon, extra = {}) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of polygon) {
    if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
    if (p[1] < minZ) minZ = p[1]; if (p[1] > maxZ) maxZ = p[1];
  }
  return { polygon, minX, maxX, minZ, maxZ, ...extra };
}
const near = (q, x, z, pad) => x >= q.minX - pad && x <= q.maxX + pad && z >= q.minZ - pad && z <= q.maxZ + pad;
// signed distance: negative inside
const sdist = (q, x, z) => {
  const d = distToPolygonEdge(x, z, q.polygon);
  return pointInPolygon(x, z, q.polygon) ? -d : d;
};
const circlePoly = (c, r, n = 20) => Array.from({ length: n }, (_, i) => [c[0] + r * Math.cos((i / n) * 6.283185), c[1] + r * Math.sin((i / n) * 6.283185)]);

const GREEN_SKIRT = 13;
const TEE_SKIRT = 7;

// The true ground height function of a hole, before it is sampled into grids.
export function makeHeightFn(hole) {
  const base = makeBase(hole.elevation);
  const e = hole.elevation;
  const waters = hole.water.map((w) => prep(w.polygon, { level: w.level, follow: !!w.follow, offset: w.offset ?? -0.4, bank: w.bank ?? 8, depth: w.depth ?? 0.9 }));
  const waterLevel = (w, x, z) => (w.follow ? base.smooth(x, z) + w.offset : w.level);
  const bunkers = hole.bunkers.map((b) => prep(b.polygon, { depth: b.depth, ramp: b.ramp ?? 1.8 }));
  const g = hole.green;
  const gq = prep(g.polygon);
  const [tdx, tdz] = bearingToDir(g.tilt.dirDeg);
  const tk = g.tilt.percent / 100;
  let G = base.full(g.center[0], g.center[1]) + (e.greenRaise || 0);
  for (const w of waters) {
    if (near(w, g.center[0], g.center[1], 40)) G = Math.max(G, waterLevel(w, g.center[0], g.center[1]) + 0.9);
  }
  const unds = g.undulations.map((u) => ({ x: u.pos[0], z: u.pos[1], r2: u.radius * u.radius, h: u.height }));
  const greenSurf = (x, z) => {
    let h = G - tk * ((x - g.center[0]) * tdx + (z - g.center[1]) * tdz);
    for (let i = 0; i < unds.length; i++) {
      const u = unds[i];
      h += u.h * Math.exp(-((x - u.x) * (x - u.x) + (z - u.z) * (z - u.z)) / u.r2);
    }
    return h;
  };
  const tq = prep(hole.teeBox);
  const tee = hole.tees[0].pos;
  let T = base.full(tee[0], tee[1]) + (e.teeRaise || 0);
  for (const w of waters) if (near(w, tee[0], tee[1], 30)) T = Math.max(T, waterLevel(w, tee[0], tee[1]) + 0.8);

  function height(x, z) {
    let h = base.full(x, z);
    if (near(gq, x, z, GREEN_SKIRT)) {
      const sd = sdist(gq, x, z);
      if (sd < GREEN_SKIRT) h += (greenSurf(x, z) - h) * (1 - smoothstep(1.5, GREEN_SKIRT, sd));
    }
    if (near(tq, x, z, TEE_SKIRT)) {
      const sd = sdist(tq, x, z);
      if (sd < TEE_SKIRT) h += (T - h) * (1 - smoothstep(0.3, TEE_SKIRT, sd));
    }
    for (let i = 0; i < waters.length; i++) {
      const w = waters[i];
      if (!near(w, x, z, w.bank)) continue;
      const sd = sdist(w, x, z);
      if (sd >= w.bank) continue;
      const lvl = waterLevel(w, x, z);
      if (sd <= 0) h = lvl - 0.1 - w.depth * smoothstep(0, 4, -sd);
      else h = lvl + 0.1 + (h - lvl - 0.1) * smoothstep(0, w.bank, sd);
    }
    for (let i = 0; i < bunkers.length; i++) {
      const b = bunkers[i];
      if (!near(b, x, z, 1)) continue;
      const sd = sdist(b, x, z);
      if (sd <= 0) h -= b.depth * smoothstep(0, b.ramp, -sd);
      else if (sd < 1) h += 0.08 * b.depth * (1 - sd);
    }
    return h;
  }

  return { height, base, waterLevel: (i, x, z) => waterLevel(waters[i], x, z), greenHeight: G, teeHeight: T };
}

export function createTerrain(course, hole) {
  const b = hole.bounds;
  const bounds = { minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ };
  const { minX, maxX, minZ, maxZ } = bounds;
  const nx = Math.max(1, Math.round((maxX - minX) / CELL));
  const nz = Math.max(1, Math.round((maxZ - minZ) / CELL));
  const hf = makeHeightFn(hole);
  const H = hf.height;

  // coarse nodes
  const cw = nx + 1;
  const coarse = new Float32Array(cw * (nz + 1));
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) coarse[j * cw + i] = H(minX + i * CELL, minZ + j * CELL);

  // which cells need the fine grid
  const refine = new Uint8Array(nx * nz);
  const mark = (polygon, pad, edgeOnly) => {
    const q = prep(polygon);
    const reachM = pad + CELL * 0.75;
    const i0 = Math.max(0, Math.floor((q.minX - reachM - minX) / CELL)), i1 = Math.min(nx - 1, Math.floor((q.maxX + reachM - minX) / CELL));
    const j0 = Math.max(0, Math.floor((q.minZ - reachM - minZ) / CELL)), j1 = Math.min(nz - 1, Math.floor((q.maxZ + reachM - minZ) / CELL));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = minX + (i + 0.5) * CELL, z = minZ + (j + 0.5) * CELL;
      const d = distToPolygonEdge(x, z, polygon);
      if (d < reachM || (!edgeOnly && pointInPolygon(x, z, polygon))) refine[j * nx + i] = 1;
    }
  };
  mark(hole.green.polygon, 3, false);
  mark(hole.teeBox, 2, false);
  for (const k of hole.bunkers) mark(k.polygon, 2, false);
  for (const w of hole.water) if (!w.sea) mark(w.polygon, w.follow ? 1.2 : 0.8, true);
  for (const t of hole.targets || []) mark(circlePoly(t.pos, t.radiusM), 2, false);

  const fineIdx = new Int32Array(nx * nz).fill(-1);
  let nFine = 0;
  for (let c = 0; c < refine.length; c++) if (refine[c]) fineIdx[c] = nFine++;
  const fine = new Float32Array(nFine * SUBN);
  const isFine = (i, j) => i >= 0 && j >= 0 && i < nx && j < nz && fineIdx[j * nx + i] >= 0;
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const f = fineIdx[j * nx + i];
    if (f < 0) continue;
    const h00 = coarse[j * cw + i], h10 = coarse[j * cw + i + 1];
    const h01 = coarse[(j + 1) * cw + i], h11 = coarse[(j + 1) * cw + i + 1];
    const west = isFine(i - 1, j), east = isFine(i + 1, j), north = isFine(i, j - 1), south = isFine(i, j + 1);
    for (let b2 = 0; b2 <= SUB; b2++) for (let a = 0; a <= SUB; a++) {
      const u = a / SUB, v = b2 / SUB;
      let h;
      const onW = a === 0, onE = a === SUB, onN = b2 === 0, onS = b2 === SUB;
      if ((onW || onE) && (onN || onS)) h = onW ? (onN ? h00 : h01) : (onN ? h10 : h11);
      else if (onW && !west) h = h00 + (h01 - h00) * v;
      else if (onE && !east) h = h10 + (h11 - h10) * v;
      else if (onN && !north) h = h00 + (h10 - h00) * u;
      else if (onS && !south) h = h01 + (h11 - h01) * u;
      else h = H(minX + (i + u) * CELL, minZ + (j + v) * CELL);
      fine[f * SUBN + b2 * SUB1 + a] = h;
    }
  }

  const invCell = 1 / CELL;
  function heightAt(x, z) {
    if (x < minX) x = minX; else if (x > maxX) x = maxX;
    if (z < minZ) z = minZ; else if (z > maxZ) z = maxZ;
    let fx = (x - minX) * invCell, fz = (z - minZ) * invCell;
    let ix = fx | 0, iz = fz | 0;
    if (ix >= nx) ix = nx - 1;
    if (iz >= nz) iz = nz - 1;
    let u = fx - ix, v = fz - iz;
    const f = fineIdx[iz * nx + ix];
    let h00, h10, h01, h11;
    if (f < 0) {
      const k = iz * cw + ix;
      h00 = coarse[k]; h10 = coarse[k + 1]; h01 = coarse[k + cw]; h11 = coarse[k + cw + 1];
    } else {
      u *= SUB; v *= SUB;
      let a = u | 0, c = v | 0;
      if (a >= SUB) a = SUB - 1;
      if (c >= SUB) c = SUB - 1;
      u -= a; v -= c;
      const k = f * SUBN + c * SUB1 + a;
      h00 = fine[k]; h10 = fine[k + 1]; h01 = fine[k + SUB1]; h11 = fine[k + SUB1 + 1];
    }
    return u >= v ? h00 + u * (h10 - h00) + v * (h11 - h10) : h00 + u * (h11 - h01) + v * (h01 - h00);
  }

  function normalAt(x, z) {
    const e = 0.5;
    const dx = (heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e);
    const dz = (heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e);
    const inv = 1 / Math.sqrt(dx * dx + 1 + dz * dz);
    return [-dx * inv, inv, -dz * inv];
  }

  // surface grid, 0.5 m, painted in reverse priority so later layers win
  const sw = Math.ceil((maxX - minX) / SURF_STEP), sh = Math.ceil((maxZ - minZ) / SURF_STEP);
  const surf = new Uint8Array(sw * sh);            // 0 = rough
  const waterIdx = new Uint8Array(sw * sh);        // 1 + index into hole.water
  const paint = (polygon, code, test, pad = 0, wIdx = 0) => {
    const q = prep(polygon);
    const i0 = Math.max(0, Math.floor((q.minX - pad - minX) / SURF_STEP)), i1 = Math.min(sw - 1, Math.floor((q.maxX + pad - minX) / SURF_STEP));
    const j0 = Math.max(0, Math.floor((q.minZ - pad - minZ) / SURF_STEP)), j1 = Math.min(sh - 1, Math.floor((q.maxZ + pad - minZ) / SURF_STEP));
    for (let j = j0; j <= j1; j++) {
      const z = minZ + (j + 0.5) * SURF_STEP;
      for (let i = i0; i <= i1; i++) {
        const x = minX + (i + 0.5) * SURF_STEP;
        if (test(x, z)) { surf[j * sw + i] = code; if (wIdx) waterIdx[j * sw + i] = wIdx; }
      }
    }
  };
  // scanline fill: same result as testing every cell centre, much faster
  const fill = (polygon, code, wIdx = 0) => {
    const q = prep(polygon);
    const j0 = Math.max(0, Math.floor((q.minZ - minZ) / SURF_STEP)), j1 = Math.min(sh - 1, Math.floor((q.maxZ - minZ) / SURF_STEP));
    const xs = [];
    const n = polygon.length;
    for (let j = j0; j <= j1; j++) {
      const z = minZ + (j + 0.5) * SURF_STEP;
      xs.length = 0;
      for (let a = 0, c = n - 1; a < n; c = a++) {
        const za = polygon[a][1], zc = polygon[c][1];
        if ((za > z) !== (zc > z)) xs.push(polygon[a][0] + ((z - za) * (polygon[c][0] - polygon[a][0])) / (zc - za));
      }
      xs.sort((u, v) => u - v);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const i0 = Math.max(0, Math.ceil((xs[k] - minX) / SURF_STEP - 0.5));
        const i1 = Math.min(sw - 1, Math.ceil((xs[k + 1] - minX) / SURF_STEP - 0.5) - 1);
        for (let i = i0; i <= i1; i++) { surf[j * sw + i] = code; if (wIdx) waterIdx[j * sw + i] = wIdx; }
      }
    }
  };
  const targets = hole.targets || [];
  for (const p of hole.waste) fill(p, CODE.waste);
  for (const p of hole.fairway) fill(p, CODE.fairway);
  paint(hole.green.polygon, CODE.fringe, (x, z) => distToPolygonEdge(x, z, hole.green.polygon) <= 1.5, 1.5);
  for (const t of targets) fill(circlePoly(t.pos, t.radiusM + 1.5, 32), CODE.fringe);
  fill(hole.teeBox, CODE.tee);
  for (const k of hole.bunkers) fill(k.polygon, CODE.bunker);
  fill(hole.green.polygon, CODE.green);
  for (const t of targets) fill(circlePoly(t.pos, t.radiusM, 32), CODE.green);
  hole.water.forEach((w, i) => fill(w.polygon, CODE.water, i + 1));
  for (const p of hole.ob) fill(p, CODE.ob);

  const invS = 1 / SURF_STEP;
  function surfaceAt(x, z) {
    if (x < minX || x > maxX || z < minZ || z > maxZ) return SURFACE.OB;
    let i = ((x - minX) * invS) | 0, j = ((z - minZ) * invS) | 0;
    if (i >= sw) i = sw - 1;
    if (j >= sh) j = sh - 1;
    return SURFACE_CODES[surf[j * sw + i]];
  }

  function waterLevelAt(x, z) {
    if (x < minX || x > maxX || z < minZ || z > maxZ) return null;
    let i = ((x - minX) * invS) | 0, j = ((z - minZ) * invS) | 0;
    if (i >= sw) i = sw - 1;
    if (j >= sh) j = sh - 1;
    const k = j * sw + i;
    if (surf[k] !== CODE.water || !waterIdx[k]) return null;
    return hf.waterLevel(waterIdx[k] - 1, x, z);
  }

  const obstacles = hole.obstacles.map((o) => ({ ...o, base: heightAt(o.pos[0], o.pos[1]) }));

  return {
    course, hole, bounds,
    heightAt, normalAt, surfaceAt, waterLevelAt,
    obstacles,
    // private to courses-render: the grids the mesh is built from
    grid: { cell: CELL, sub: SUB, nx, nz, coarse, fineIdx, fine, fineCells: nFine, triangles: (nx * nz - nFine) * 2 + nFine * SUB * SUB * 2 },
    greenHeight: hf.greenHeight, teeHeight: hf.teeHeight,
    // level of water body i at a point (follows the ground for streams and washes)
    waterLevelOf: (i, x, z) => hf.waterLevel(i, x, z),
  };
}
