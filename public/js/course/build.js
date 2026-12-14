// Owner: courses-render. Private helper. Pure.
// Turns a short hole description into the Hole object of SPEC section 7.
// Positions in a description are written as distance along the hole (s, metres from the tee,
// negative = measured back from the pin) and offset (off, metres right of the line of play).

import { bearingToDir, dirToBearing, pointInPolygon, distToPolygonEdge, clamp } from '../shared/geom.js';
import { createRng, hashSeed } from '../shared/rng.js';
import { makeBase, cumulative } from './elevation.js';

// ---------- polyline helpers ----------

export function pathLength(line) {
  let L = 0;
  for (let i = 1; i < line.length; i++) L += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
  return L;
}

// Point and unit direction at distance s along a polyline. Extends straight past both ends.
export function pathPoint(line, s) {
  let acc = 0;
  const last = line.length - 2;
  for (let i = 0; i <= last; i++) {
    const ax = line[i][0], az = line[i][1];
    const ex = line[i + 1][0] - ax, ez = line[i + 1][1] - az;
    const len = Math.hypot(ex, ez) || 1e-9;
    if (s <= acc + len || i === last) {
      const t = (s - acc) / len;   // under 0 before the first point, over 1 past the last
      return { x: ax + ex * t, z: az + ez * t, dx: ex / len, dz: ez / len };
    }
    acc += len;
  }
  return { x: line[0][0], z: line[0][1], dx: 0, dz: -1 };
}

// Point at (s, off) where off is metres to the right of the direction of travel.
export function pathAt(line, s, off = 0) {
  const p = pathPoint(line, s);
  return [p.x - p.dz * off, p.z + p.dx * off];
}

// Replace each corner by a short curve so fairways bend smoothly.
export function roundCorners(line, cut = 38, steps = 7) {
  if (line.length < 3) return line.map((p) => [p[0], p[1]]);
  const out = [[line[0][0], line[0][1]]];
  for (let i = 1; i < line.length - 1; i++) {
    const a = line[i - 1], b = line[i], c = line[i + 1];
    const la = Math.hypot(b[0] - a[0], b[1] - a[1]), lc = Math.hypot(c[0] - b[0], c[1] - b[1]);
    const ca = Math.min(cut, la * 0.45), cc = Math.min(cut, lc * 0.45);
    const p0 = [b[0] + (a[0] - b[0]) * (ca / la), b[1] + (a[1] - b[1]) * (ca / la)];
    const p2 = [b[0] + (c[0] - b[0]) * (cc / lc), b[1] + (c[1] - b[1]) * (cc / lc)];
    for (let k = 0; k <= steps; k++) {
      const t = k / steps, u = 1 - t;
      out.push([u * u * p0[0] + 2 * u * t * b[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * b[1] + t * t * p2[1]]);
    }
  }
  const e = line[line.length - 1];
  out.push([e[0], e[1]]);
  return out;
}

// ---------- shapes ----------

export function blob(c, a, b, bearDeg, rng, n = 18, wob = 0.08) {
  const [fx, fz] = bearingToDir(bearDeg);
  const rx = -fz, rz = fx;
  const p1 = rng.range(0, Math.PI * 2), p2 = rng.range(0, Math.PI * 2);
  const pts = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const rad = 1 + wob * (0.6 * Math.sin(2 * t + p1) + 0.4 * Math.sin(3 * t + p2));
    const u = a * Math.cos(t) * rad, v = b * Math.sin(t) * rad;
    pts.push([round2(c[0] + rx * u + fx * v), round2(c[1] + rz * u + fz * v)]);
  }
  return pts;
}

// Band of varying width round a list of points. widths: one number or one per point.
export function ribbon(points, widths) {
  const left = [], right = [];
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const a = points[Math.max(0, i - 1)], b = points[Math.min(n - 1, i + 1)];
    let dx = b[0] - a[0], dz = b[1] - a[1];
    const len = Math.hypot(dx, dz) || 1e-9;
    dx /= len; dz /= len;
    const w = (Array.isArray(widths) ? widths[i] : widths) / 2;
    left.push([round2(points[i][0] + dz * w), round2(points[i][1] - dx * w)]);
    right.push([round2(points[i][0] - dz * w), round2(points[i][1] + dx * w)]);
  }
  return left.concat(right.reverse());
}

function rect(c, halfW, halfL, bearDeg) {
  const [fx, fz] = bearingToDir(bearDeg);
  const rx = -fz, rz = fx;
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => [round2(c[0] + rx * u * halfW + fx * v * halfL), round2(c[1] + rz * u * halfW + fz * v * halfL)]);
}

// Sutherland-Hodgman clip of a polygon to a rectangle.
export function clipToRect(poly, b) {
  const edges = [
    [(p) => p[0] >= b.minX, (p, q) => ix(p, q, b.minX)],
    [(p) => p[0] <= b.maxX, (p, q) => ix(p, q, b.maxX)],
    [(p) => p[1] >= b.minZ, (p, q) => iz(p, q, b.minZ)],
    [(p) => p[1] <= b.maxZ, (p, q) => iz(p, q, b.maxZ)],
  ];
  let out = poly;
  for (const [inside, cut] of edges) {
    const src = out; out = [];
    for (let i = 0; i < src.length; i++) {
      const p = src[i], q = src[(i + 1) % src.length];
      const pi = inside(p), qi = inside(q);
      if (pi) out.push(p);
      if (pi !== qi) out.push(cut(p, q));
    }
    if (out.length < 3) return [];
  }
  return out.map((p) => [round2(p[0]), round2(p[1])]);
  function ix(p, q, x) { const t = (x - p[0]) / (q[0] - p[0]); return [x, p[1] + (q[1] - p[1]) * t]; }
  function iz(p, q, z) { const t = (z - p[1]) / (q[1] - p[1]); return [p[0] + (q[0] - p[0]) * t, z]; }
}

const round2 = (v) => Math.round(v * 100) / 100;

export function polyCentroid(poly) {
  let x = 0, z = 0;
  for (const p of poly) { x += p[0]; z += p[1]; }
  return [x / poly.length, z / poly.length];
}

// Exact surface of a ground point from the hole polygons, same priority as terrain.surfaceAt.
export function surfaceExact(hole, x, z) {
  const b = hole.bounds;
  if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) return 'ob';
  for (const p of hole.ob) if (pointInPolygon(x, z, p)) return 'ob';
  for (const w of hole.water) if (pointInPolygon(x, z, w.polygon)) return 'water';
  if (pointInPolygon(x, z, hole.green.polygon)) return 'green';
  for (const t of hole.targets || []) if (Math.hypot(x - t.pos[0], z - t.pos[1]) <= t.radiusM) return 'green';
  for (const k of hole.bunkers) if (pointInPolygon(x, z, k.polygon)) return 'bunker';
  if (pointInPolygon(x, z, hole.teeBox)) return 'tee';
  if (distToPolygonEdge(x, z, hole.green.polygon) <= 1.5) return 'fringe';
  for (const t of hole.targets || []) if (Math.hypot(x - t.pos[0], z - t.pos[1]) <= t.radiusM + 1.5) return 'fringe';
  for (const f of hole.fairway) if (pointInPolygon(x, z, f)) return 'fairway';
  for (const w of hole.waste) if (pointInPolygon(x, z, w)) return 'waste';
  return 'rough';
}

// ---------- obstacle models ----------

const TREE_STYLES = {
  oak: (r) => { const cr = r.range(3.8, 5.4), th = r.range(3.4, 4.8); return { trunkRadius: 0.4, trunkHeight: th, canopyRadius: cr, canopyY: th + cr * 0.7 }; },
  beech: (r) => { const cr = r.range(4.6, 6.2), th = r.range(4.5, 6); return { trunkRadius: 0.5, trunkHeight: th, canopyRadius: cr, canopyY: th + cr * 0.75 }; },
  pine: (r) => { const cr = r.range(2.2, 3.0), th = r.range(3.5, 5.5); return { trunkRadius: 0.25, trunkHeight: th, canopyRadius: cr, canopyY: th + cr * 1.1 }; },
  birch: (r) => { const cr = r.range(2.3, 3.1), th = r.range(4, 5.2); return { trunkRadius: 0.18, trunkHeight: th, canopyRadius: cr, canopyY: th + cr * 0.8 }; },
  orchard: (r) => { const cr = r.range(1.9, 2.4), th = r.range(1.6, 2.1); return { trunkRadius: 0.16, trunkHeight: th, canopyRadius: cr, canopyY: th + cr * 0.7 }; },
  scrub: (r) => { const cr = r.range(1.5, 2.2); return { trunkRadius: 0.14, trunkHeight: 1.1, canopyRadius: cr, canopyY: 1.1 + cr * 0.6 }; },
  mesquite: (r) => { const cr = r.range(2.3, 3.2), th = r.range(1.6, 2.2); return { trunkRadius: 0.2, trunkHeight: th, canopyRadius: cr, canopyY: th + cr * 0.45 }; },
  cactus: (r) => { const th = r.range(3.5, 6); return { trunkRadius: 0.32, trunkHeight: th, canopyRadius: 0.6, canopyY: th - 0.4 }; },
};
const ROCK_STYLES = {
  boulder: (r) => { const rad = r.range(0.9, 2.4); return { radius: rad, height: rad * r.range(0.8, 1.3) }; },
  slab: (r) => { const rad = r.range(2.2, 3.8); return { radius: rad, height: rad * r.range(0.4, 0.7) }; },
  spire: (r) => { const rad = r.range(2.0, 3.0); return { radius: rad, height: r.range(7, 11) }; },
};
const BUSH_STYLES = {
  gorse: (r) => ({ radius: r.range(1.2, 2.1), height: r.range(1.0, 1.5) }),
  sage: (r) => ({ radius: r.range(0.7, 1.2), height: r.range(0.6, 0.9) }),
  shrub: (r) => ({ radius: r.range(1.0, 1.7), height: r.range(1.0, 1.6) }),
};

function makeObstacle(kind, style, pos, scale, rng) {
  const table = kind === 'tree' ? TREE_STYLES : kind === 'rock' ? ROCK_STYLES : BUSH_STYLES;
  const fn = table[style] || Object.values(table)[0];
  const dims = fn(rng);
  for (const k of Object.keys(dims)) dims[k] = round2(dims[k] * scale);
  return { kind, style, pos: [round2(pos[0]), round2(pos[1])], ...dims };
}

const reach = (o) => (o.kind === 'tree' ? o.canopyRadius : o.radius);

// ---------- hole ----------

export function buildHole(course, spec) {
  const rng = createRng(hashSeed(`${course.id}:${spec.n}:${spec.name}`));
  const line = spec.line.map((p) => [p[0], p[1]]);
  const lengthM = Math.round(pathLength(line));
  const path = roundCorners(line);
  const L = pathLength(path);
  const S = (s) => (s < 0 || Object.is(s, -0) ? L + s : s);
  const at = (s, off = 0) => pathAt(path, S(s), off);

  const n = line.length;
  const pin = line[n - 1];
  const aBear = dirToBearing(pin[0] - line[n - 2][0], pin[1] - line[n - 2][1]);
  const [afx, afz] = bearingToDir(aBear);
  const arx = -afz, arz = afx;
  const tBear = dirToBearing(line[1][0] - line[0][0], line[1][1] - line[0][1]);

  // green: centre = pin moved back by the pin offset (right, long)
  const g = spec.green;
  const pinOff = g.pin || [0, 0];
  const center = [round2(pin[0] - arx * pinOff[0] - afx * pinOff[1]), round2(pin[1] - arz * pinOff[0] - afz * pinOff[1])];
  const gAt = (back, right) => [center[0] - afx * back + arx * right, center[1] - afz * back + arz * right];
  const green = {
    polygon: blob(center, g.r[0], g.r[1], aBear + (g.rot || 0), rng, 24, 0.06),
    center,
    tilt: { dirDeg: mod360(aBear + g.tilt[0]), percent: g.tilt[1] },
    // an undulation is kept clear of the pin so the cup stays on a gentle, even slope
    undulations: (g.und || []).map(([right, long, radius, height]) => {
      const pos = gAt(-long, right).map(round2);
      const r = clamp((Math.hypot(pos[0] - pin[0], pos[1] - pin[1]) - 3) / 1.9, 2.5, radius);
      return { pos, radius: round2(r), height: round2((height * r) / radius) };
    }),
  };
  // greenside spot: gs = direction from the green centre relative to the approach
  // (0 = beyond the green, 90 = right, 180 = short, 270 = left), placed just clear of the green edge
  const greenside = (o) => {
    const r = Array.isArray(o.r) ? o.r : [o.r, o.r];
    const bear = aBear + o.gs;
    const [dx, dz] = bearingToDir(bear);
    let lo = 0, hi = 80;
    for (let k = 0; k < 24; k++) {
      const mid = (lo + hi) / 2;
      if (pointInPolygon(center[0] + dx * mid, center[1] + dz * mid, green.polygon)) lo = mid; else hi = mid;
    }
    const d = hi + r[1] * 1.14 + (o.gap ?? 2.8);
    return { pos: [center[0] + dx * d, center[1] + dz * d], bear };
  };

  const resolve = (o) => (o.g ? gAt(o.g[0], o.g[1]) : o.xy ? o.xy : at(o.s, o.off || 0));
  const bearAt = (o) => {
    if (o.g || o.xy) return aBear;
    const p = pathPoint(path, S(o.s));
    return dirToBearing(p.dx, p.dz);
  };
  const strips = [];   // edge strips wait for the bounds
  const shape = (o, defaults = {}) => {
    if (o.poly) return o.poly.map((p) => [p[0], p[1]]);
    if (o.path) {
      const pts = roundCorners(o.path.map(([s, off]) => at(s, off)), 14, 4);
      return ribbon(pts, o.w || defaults.w || 6);
    }
    const r = Array.isArray(o.r) ? o.r : [o.r, o.r];
    if (o.gs != null) {
      const gsp = greenside(o);
      return blob(gsp.pos, r[0], r[1], gsp.bear + (o.rot || 0), rng, o.n || defaults.n || 16, o.wob ?? defaults.wob ?? 0.1);
    }
    return blob(resolve(o), r[0], r[1], bearAt(o) + (o.rot || 0), rng, o.n || defaults.n || 16, o.wob ?? defaults.wob ?? 0.1);
  };

  const teeBox = rect([0, 0], 4, 5, tBear);

  // fairways
  const fairway = (spec.fw || []).map((f) => {
    const from = S(f.from), to = S(f.to);
    const pts = [], widths = [];
    const count = Math.max(4, Math.round((to - from) / 6));
    const ph = rng.range(0, 6.28);
    for (let i = 0; i <= count; i++) {
      const s = from + ((to - from) * i) / count;
      let w = f.w;
      if (f.wAt) w = piecewise(f.wAt.map(([a, b]) => [S(a), b]), s);
      w += 1.6 * Math.sin(s / 23 + ph);
      const taper = Math.sqrt(clamp(Math.min(s - from, to - s) / 9, 0.04, 1));
      pts.push(pathAt(path, s));
      widths.push(w * taper);
    }
    return ribbon(pts, widths);
  });

  const bunkers = (spec.bunkers || []).map((o) => ({ polygon: shape(o, { n: 12, wob: 0.12 }), depth: o.depth ?? course.bunkerDepth ?? 0.7 }));

  const collect = (list, kind) => {
    const out = [];
    for (const o of list || []) {
      if (o.strip) strips.push({ kind, o });
      else out.push({ o, polygon: shape(o, { n: 22, wob: 0.1 }), open: !!o.path });
    }
    return out;
  };
  const waterShapes = collect(spec.water, 'water');
  const wasteShapes = collect(spec.waste, 'waste');
  const obShapes = collect(spec.ob, 'ob');

  // strips: inner edge follows the hole at a fixed offset, outer edge is far away and clipped later
  const chordBear = dirToBearing(pin[0] - line[0][0], pin[1] - line[0][1]);
  const [cfx, cfz] = bearingToDir(chordBear);
  const crx = -cfz, crz = cfx;
  const stripEdge = (o, extra = 0) => {
    const sign = o.strip === 'L' ? -1 : 1;
    const from = o.from ?? -260, to = o.to != null ? S(o.to) : L + 260;
    const pts = [];
    const ph = hashSeed(`${spec.name}:${o.off}`) % 7;
    for (let s = from; s <= to + 0.01; s += 10) {
      const wob = (o.wob ?? 0) * (Math.sin(s / 37 + ph) * 0.6 + Math.sin(s / 17 + ph * 2) * 0.4);
      pts.push(pathAt(path, s, sign * (o.off + wob + extra)));
    }
    return { pts, sign };
  };

  // bounds
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const grow = (p) => { if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0]; if (p[1] < minZ) minZ = p[1]; if (p[1] > maxZ) maxZ = p[1]; };
  path.forEach(grow); teeBox.forEach(grow); green.polygon.forEach(grow);
  fairway.forEach((f) => f.forEach(grow)); bunkers.forEach((k) => k.polygon.forEach(grow));
  // streams and washes run to the edge of the hole and do not widen it
  [...waterShapes, ...wasteShapes, ...obShapes].forEach((w) => { if (!w.open) w.polygon.forEach(grow); });
  const coreBox = { minX, maxX, minZ, maxZ };
  for (const { kind, o } of strips) {
    const extra = kind === 'water' ? 6 : kind === 'ob' ? -34 : -36;
    const e = stripEdge({ ...o, from: Math.max(o.from ?? 0, 0), to: Math.min(o.to != null ? S(o.to) : L, L) }, extra);
    e.pts.forEach(grow);
  }
  const margin = spec.margin ?? course.margin ?? 46;
  const bounds = {
    minX: Math.floor((minX - margin) / 2) * 2, maxX: Math.ceil((maxX + margin) / 2) * 2,
    minZ: Math.floor((minZ - margin) / 2) * 2, maxZ: Math.ceil((maxZ + margin) / 2) * 2,
  };

  for (const w of [...waterShapes, ...wasteShapes, ...obShapes]) if (w.open) w.polygon = clipToRect(w.polygon, bounds);

  const stripPoly = (o) => {
    const e = stripEdge(o);
    const outer = e.pts.map((p) => [p[0] + crx * e.sign * 900, p[1] + crz * e.sign * 900]).reverse();
    return clipToRect(e.pts.concat(outer), bounds);
  };

  // elevation, resolved to absolute positions
  const ce = course.elev || {}, he = spec.elev || {};
  const elevation = {
    base: he.base ?? ce.base ?? 10,
    slope: he.slope ? { dirDeg: mod360(chordBear + he.slope[0]), percent: he.slope[1] } : null,
    hills: (he.hills || []).map((h) => ({ pos: resolve(h).map(round2), radius: h.radius, height: h.height })),
    steps: (he.steps || []).map((st) => ({ pos: resolve(st).map(round2), dirDeg: mod360(bearAt(st) + (st.dir || 0)), height: st.height, width: st.width })),
    noise: { ...(ce.noise || { amp: 0.2, ampFar: 0.8, scale: 40 }), ...(he.noise || {}), seed: hashSeed(`${course.id}:${spec.n}`) % 100000 },
    walls: he.walls === null ? null : { ...(ce.walls || {}), ...(he.walls || {}) },
    path,
    teeRaise: he.teeRaise || 0,
    greenRaise: g.raise || 0,
    coreBox,
  };
  if (elevation.walls && !elevation.walls.height) elevation.walls = null;
  const base = makeBase(elevation);

  const waterOf = (o, polygon) => {
    const follow = o.follow ?? !!o.path;
    let level = o.level;
    if (level == null) {
      const c = polyCentroid(polygon);
      let lo = base.smooth(c[0], c[1]);
      for (const p of polygon) lo = Math.min(lo, base.smooth(p[0], p[1]));
      level = round2(lo - (o.drop ?? 0.35));
    }
    return { polygon, level, follow, offset: -(o.drop ?? 0.4), bank: o.bank ?? (o.strip ? 22 : follow ? 5 : 8), depth: o.depth ?? (o.dry ? 0.5 : 0.9), dry: !!(o.dry ?? course.dryWater), sea: !!o.sea };
  };
  const water = waterShapes.map(({ o, polygon }) => waterOf(o, polygon));
  const waste = wasteShapes.map((w) => w.polygon);
  const ob = obShapes.map((w) => w.polygon);
  for (const { kind, o } of strips) {
    const polygon = stripPoly(o);
    if (polygon.length < 3) continue;
    if (kind === 'water') {
      water.push(waterOf({ level: 0, sea: true, ...o }, polygon));
      if (o.beach !== false) {
        const e = stripEdge(o, -(o.beach ?? 11));
        const e2 = stripEdge(o, 2);
        const strip = clipToRect(e.pts.concat(e2.pts.slice().reverse()), bounds);
        if (strip.length >= 3) waste.push(strip);
      }
    } else if (kind === 'ob') ob.push(polygon);
    else waste.push(polygon);
  }

  const hole = {
    number: spec.n, name: spec.name, par: spec.par, lengthM,
    bounds,
    tees: [{ id: 'main', pos: [line[0][0], line[0][1]] }],
    pin: [pin[0], pin[1]],
    centerline: line,
    wind: { speed: 0, dirDeg: 0 },
    teeBox, fairway, green, bunkers, water, waste, ob,
    obstacles: [],
    elevation,
    routing: spec.routing ? { origin: spec.routing[0], bearingDeg: spec.routing[1] } : { origin: [0, 0], bearingDeg: 0 },
    windDelta: spec.windDelta || 0,
  };

  // obstacles
  const obstacles = [];
  const okSpot = (o, strict) => {
    const [x, z] = o.pos;
    const r = reach(o);
    if (x < bounds.minX + 3 || x > bounds.maxX - 3 || z < bounds.minZ + 3 || z > bounds.maxZ - 3) return false;
    const surf = surfaceExact(hole, x, z);
    if (surf === 'green' || surf === 'fringe' || surf === 'tee' || surf === 'water' || surf === 'bunker') return false;
    if (distToPolygonEdge(x, z, green.polygon) < r + (strict ? 5 : 2.5)) return false;
    if (distToPolygonEdge(x, z, teeBox) < r + (strict ? 5 : 3)) return false;
    if (!strict) return true;
    if (surf !== 'rough' && surf !== 'waste') return false;
    for (const f of fairway) if (distToPolygonEdge(x, z, f) < r * 0.55 + 1) return false;
    for (const k of bunkers) if (distToPolygonEdge(x, z, k.polygon) < r * 0.4 + 2) return false;
    for (const w of water) if (distToPolygonEdge(x, z, w.polygon) < 2.5) return false;
    // keep the first 60 m in front of the tee open
    const [t0x, t0z] = bearingToDir(tBear);
    const along = x * t0x + z * t0z, lat = x * -t0z + z * t0x;
    if (along > -6 && along < 70 && Math.abs(lat) < 9) return false;
    return true;
  };
  for (const o of spec.place || []) {
    const ob1 = makeObstacle(o.kind || 'tree', o.style, resolve(o), o.scale || 1, rng);
    if (okSpot(ob1, false)) obstacles.push(ob1);
  }
  for (const sc of [...(course.scatter || []), ...(spec.scatter || [])]) {
    const from = sc.from != null ? S(sc.from) : -40, to = sc.to != null ? S(sc.to) : L + 45;
    const sides = sc.side === 'L' ? [-1] : sc.side === 'R' ? [1] : [-1, 1];
    let made = 0, tries = 0;
    const nWant = Math.round(sc.n * (sc.perM ? (to - from) / 100 : 1));
    while (made < nWant && tries < nWant * 12) {
      tries++;
      const s = rng.range(from, to);
      const off = sides[rng.int(0, sides.length - 1)] * rng.range(sc.inner, sc.outer);
      const sr = sc.scale || [0.85, 1.15];
      const cand = makeObstacle(sc.kind || 'tree', pick(sc.style, rng), pathAt(path, s, off), rng.range(sr[0], sr[1]), rng);
      if (!okSpot(cand, true)) continue;
      const gap = sc.gap ?? 0.8;
      let clash = false;
      for (const q of obstacles) {
        if (Math.hypot(q.pos[0] - cand.pos[0], q.pos[1] - cand.pos[1]) < (reach(q) + reach(cand)) * gap) { clash = true; break; }
      }
      if (clash) continue;
      obstacles.push(cand);
      made++;
    }
  }
  hole.obstacles = obstacles;
  return hole;
}

const pick = (style, rng) => (Array.isArray(style) ? style[rng.int(0, style.length - 1)] : style);
const mod360 = (d) => ((d % 360) + 360) % 360;

function piecewise(pts, s) {
  if (s <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (s <= pts[i][0]) {
      const t = (s - pts[i - 1][0]) / (pts[i][0] - pts[i - 1][0]);
      return pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t;
    }
  }
  return pts[pts.length - 1][1];
}

// ---------- course ----------

// cfg = { id, name, setting, description, stimp, firmness, theme, wind: { speed, dirDeg } in the course frame,
//         elev, scatter, margin, bunkerDepth, dryWater }
export function buildCourse(cfg, holeSpecs) {
  const holes = holeSpecs.map((spec) => {
    const hole = buildHole(cfg, spec);
    // the hole frame is the course frame turned by routing.bearingDeg, so a course bearing b is b - bearingDeg here
    const speed = round2(clamp(cfg.wind.speed + hole.windDelta, cfg.windRange[0], cfg.windRange[1]));
    hole.wind = { speed, dirDeg: Math.round(mod360(cfg.wind.dirDeg - hole.routing.bearingDeg + (spec.windTurn || 0))) };
    delete hole.windDelta;
    return hole;
  });
  return {
    id: cfg.id, name: cfg.name, setting: cfg.setting, description: cfg.description,
    par: holes.reduce((a, h) => a + h.par, 0),
    lengthM: holes.reduce((a, h) => a + h.lengthM, 0),
    stimp: cfg.stimp, firmness: cfg.firmness,
    theme: cfg.theme,
    holes,
  };
}

// Hole centerline in the course frame (for the routing map and the crossing check).
export function routedCenterline(hole) {
  const { origin, bearingDeg } = hole.routing;
  const a = (bearingDeg * Math.PI) / 180;
  const c = Math.cos(a), s = Math.sin(a);
  // rotate clockwise seen from above by bearingDeg: local north (0, -1) maps to bearing bearingDeg
  return hole.centerline.map(([x, z]) => [origin[0] + x * c - z * s, origin[1] + x * s + z * c]);
}

export { cumulative };
