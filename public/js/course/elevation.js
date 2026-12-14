// Owner: courses-render. Private helper. Pure.
// Base ground shape of a hole before greens, tees, bunkers and water are cut in.
// Used by build.js (to set water levels) and terrain.js (to fill the height grids).

import { bearingToDir } from '../shared/geom.js';

export const smoothstep = (a, b, x) => {
  if (a === b) return x < a ? 0 : 1;
  let t = (x - a) / (b - a);
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
};

function hash2(ix, iz, seed) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// Smooth value noise in [0, 1].
export function vnoise(x, z, seed) {
  const ix = Math.floor(x), iz = Math.floor(z);
  let u = x - ix, v = z - iz;
  u = u * u * u * (u * (u * 6 - 15) + 10);
  v = v * v * v * (v * (v * 6 - 15) + 10);
  const a = hash2(ix, iz, seed), b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed), d = hash2(ix + 1, iz + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

// Two octaves, in [-1, 1].
export function fbm(x, z, seed) {
  return (vnoise(x, z, seed) - 0.5) * 1.3 + (vnoise(x * 2.13 + 11.7, z * 2.13 - 4.2, seed + 7) - 0.5) * 0.7;
}

// Nearest point on a polyline. Returns distance, and signed lateral offset
// (+ = right of the direction of play) measured against the nearest segment's line.
const _np = { d: 0, lat: 0, s: 0 };
export function nearestOnPath(path, cum, x, z) {
  let best = Infinity, lat = 0, sBest = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const ax = path[i][0], az = path[i][1];
    const ex = path[i + 1][0] - ax, ez = path[i + 1][1] - az;
    const len2 = ex * ex + ez * ez || 1e-12;
    let t = ((x - ax) * ex + (z - az) * ez) / len2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = x - (ax + t * ex), pz = z - (az + t * ez);
    const d2 = px * px + pz * pz;
    if (d2 < best) {
      best = d2;
      const len = Math.sqrt(len2);
      // right vector of (ex, ez) is (-ez, ex)
      lat = ((x - ax) * -ez + (z - az) * ex) / len;
      sBest = cum[i] + t * len;
    }
  }
  _np.d = Math.sqrt(best); _np.lat = lat; _np.s = sBest;
  return _np;
}

export function cumulative(path) {
  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
  return cum;
}

// elevation = { base, slope, hills, steps, noise, walls, path }  (all positions absolute, see build.js)
// → { full(x, z), smooth(x, z) }. smooth leaves out the noise and the walls.
export function makeBase(elevation) {
  const e = elevation;
  const path = e.path;
  const cum = cumulative(path);
  const slope = e.slope && e.slope.percent ? e.slope : null;
  let sx = 0, sz = 0;
  if (slope) { const d = bearingToDir(slope.dirDeg); sx = d[0] * slope.percent / 100; sz = d[1] * slope.percent / 100; }
  const hills = (e.hills || []).map((h) => ({ x: h.pos[0], z: h.pos[1], r2: h.radius * h.radius, h: h.height, reach2: h.radius * h.radius * 9 }));
  const steps = (e.steps || []).map((s) => { const d = bearingToDir(s.dirDeg); return { x: s.pos[0], z: s.pos[1], dx: d[0], dz: d[1], h: s.height, w: s.width }; });
  const n = e.noise || { amp: 0, ampFar: 0, scale: 30, seed: 1 };
  const nNear = n.near ?? 14, nFar = n.far ?? 48;
  const w = e.walls && e.walls.height ? e.walls : null;
  const wSide = w ? (w.side || 'B') : 'B';
  const wRough = w ? (w.rough ?? 0.4) : 0;
  const wScale = w ? (w.scale ?? 38) : 38;

  function smooth(x, z) {
    let h = e.base - x * sx - z * sz;
    for (let i = 0; i < hills.length; i++) {
      const k = hills[i];
      const d2 = (x - k.x) * (x - k.x) + (z - k.z) * (z - k.z);
      if (d2 < k.reach2) h += k.h * Math.exp(-d2 / k.r2);
    }
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      h += s.h * smoothstep(-s.w / 2, s.w / 2, (x - s.x) * s.dx + (z - s.z) * s.dz);
    }
    return h;
  }

  function full(x, z) {
    let h = smooth(x, z);
    const np = nearestOnPath(path, cum, x, z);
    const amp = n.amp + (n.ampFar - n.amp) * smoothstep(nNear, nFar, np.d);
    if (amp) h += amp * fbm(x / n.scale, z / n.scale, n.seed);
    if (w) {
      const m = wSide === 'B' ? np.d : wSide === 'L' ? -np.lat : np.lat;
      const f = smoothstep(w.inner, w.outer, m);
      if (f > 0) h += w.height * f * (1 - wRough + wRough * (0.5 + 0.5 * fbm(x / wScale + 31.4, z / wScale - 17.2, n.seed + 3)) * 1.6);
    }
    return h;
  }

  return { full, smooth };
}
