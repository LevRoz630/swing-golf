// Owner: courses-render. Private helper of render/. Pure: no three, no DOM, so it runs in Node tests.
// Turns the polygons of a hole into two small distance maps. The ground shader reads them to draw
// crisp surface edges (fairway, first cut, green, fringe, tee, bunker, waste, water, out of bounds)
// at any zoom, where a painted colour texture of the same size was a blur.
//
// Every channel holds a signed distance in metres to the edge of one kind of surface,
// negative inside, clamped to +-SDF_RANGE_M and stored as a byte: value = 0.5 + d / (2 * SDF_RANGE_M).
//   map A: r fairway, g green (and range targets), b bunker, a tee
//   map B: r water (wet or dry), g waste, b shade of trees, rocks and bushes (0 none .. 255 full), a out of bounds polygons

export const SDF_RANGE_M = 8;
export const MAX_MAP_PX = 1024;      // SPEC section 0: procedural textures of at most 1024 px

const circle = (c, r, n = 28) => Array.from({ length: n }, (_, i) => [c[0] + r * Math.cos((i / n) * 6.283185307), c[1] + r * Math.sin((i / n) * 6.283185307)]);

// Signed distance of every pixel centre near one polygon, min-combined into dist (Float32Array, metres).
function stampPolygon(dist, W, H, ppm, minX, minZ, poly) {
  const n = poly.length;
  if (n < 3) return;
  const R = SDF_RANGE_M;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of poly) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < z0) z0 = p[1]; if (p[1] > z1) z1 = p[1]; }
  const i0 = Math.max(0, Math.floor((x0 - R - minX) * ppm)), i1 = Math.min(W - 1, Math.ceil((x1 + R - minX) * ppm));
  const j0 = Math.max(0, Math.floor((z0 - R - minZ) * ppm)), j1 = Math.min(H - 1, Math.ceil((z1 + R - minZ) * ppm));
  if (i1 < i0 || j1 < j0) return;
  const bw = i1 - i0 + 1, bh = j1 - j0 + 1;
  const d2 = new Float32Array(bw * bh).fill(R * R);          // squared distance to the nearest edge
  const inside = new Uint8Array(bw * bh);
  const inv = 1 / ppm;
  // edges: only the pixels within R of each edge are touched
  for (let a = 0, c = n - 1; a < n; c = a++) {
    const ax = poly[c][0], az = poly[c][1], bx = poly[a][0], bz = poly[a][1];
    const ex = bx - ax, ez = bz - az, len2 = ex * ex + ez * ez || 1e-12;
    const u0 = Math.max(i0, Math.floor((Math.min(ax, bx) - R - minX) * ppm)), u1 = Math.min(i1, Math.ceil((Math.max(ax, bx) + R - minX) * ppm));
    const v0 = Math.max(j0, Math.floor((Math.min(az, bz) - R - minZ) * ppm)), v1 = Math.min(j1, Math.ceil((Math.max(az, bz) + R - minZ) * ppm));
    for (let j = v0; j <= v1; j++) {
      const z = minZ + (j + 0.5) * inv, row = (j - j0) * bw - i0;
      for (let i = u0; i <= u1; i++) {
        const x = minX + (i + 0.5) * inv;
        let t = ((x - ax) * ex + (z - az) * ez) / len2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = x - (ax + t * ex), pz = z - (az + t * ez), q = px * px + pz * pz;
        if (q < d2[row + i]) d2[row + i] = q;
      }
    }
  }
  // inside test: even-odd scanline at pixel centres
  const xs = [];
  for (let j = j0; j <= j1; j++) {
    const z = minZ + (j + 0.5) * inv;
    xs.length = 0;
    for (let a = 0, c = n - 1; a < n; c = a++) {
      const za = poly[a][1], zc = poly[c][1];
      if ((za > z) !== (zc > z)) xs.push(poly[a][0] + ((z - za) * (poly[c][0] - poly[a][0])) / (zc - za));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const a = Math.max(i0, Math.ceil((xs[k] - minX) * ppm - 0.5)), b = Math.min(i1, Math.ceil((xs[k + 1] - minX) * ppm - 0.5) - 1);
      for (let i = a; i <= b; i++) inside[(j - j0) * bw + (i - i0)] = 1;
    }
  }
  for (let j = 0; j < bh; j++) for (let i = 0; i < bw; i++) {
    const k = j * bw + i;
    const d = Math.sqrt(d2[k]);
    const sd = inside[k] ? -d : d;
    const o = (j + j0) * W + (i + i0);
    if (sd < dist[o]) dist[o] = sd;
  }
}

function channel(out, offset, W, H, ppm, minX, minZ, polys) {
  const N = W * H;
  const dist = new Float32Array(N).fill(SDF_RANGE_M);
  for (const p of polys) stampPolygon(dist, W, H, ppm, minX, minZ, p);
  const k = 255 / (2 * SDF_RANGE_M);
  for (let i = 0; i < N; i++) out[i * 4 + offset] = Math.round((dist[i] + SDF_RANGE_M) * k);
  return dist;
}

// sun = { dx, dz, tan } : ground direction the light travels along and the tangent of its elevation.
// → { width, height, ppm, minX, minZ, sizeX, sizeZ, a: Uint8Array RGBA, b: Uint8Array RGBA, sample(map, ch, x, z) }
export function buildSurfaceMaps(hole, terrain, { sun = null, maxPx = MAX_MAP_PX } = {}) {
  const b = hole.bounds;
  const sizeX = b.maxX - b.minX, sizeZ = b.maxZ - b.minZ;
  const ppm = Math.min(2, maxPx / Math.max(sizeX, sizeZ));
  const W = Math.max(2, Math.min(maxPx, Math.round(sizeX * ppm))), H = Math.max(2, Math.min(maxPx, Math.round(sizeZ * ppm)));
  const A = new Uint8Array(W * H * 4), B = new Uint8Array(W * H * 4);
  const targets = (hole.targets || []).map((t) => circle(t.pos, t.radiusM));
  channel(A, 0, W, H, ppm, b.minX, b.minZ, hole.fairway);
  channel(A, 1, W, H, ppm, b.minX, b.minZ, [hole.green.polygon, ...targets]);
  channel(A, 2, W, H, ppm, b.minX, b.minZ, hole.bunkers.map((k) => k.polygon));
  channel(A, 3, W, H, ppm, b.minX, b.minZ, [hole.teeBox]);
  channel(B, 0, W, H, ppm, b.minX, b.minZ, hole.water.map((w) => w.polygon));
  channel(B, 1, W, H, ppm, b.minX, b.minZ, hole.waste);
  channel(B, 3, W, H, ppm, b.minX, b.minZ, hole.ob);

  // shade: a soft dark patch where each tree, rock and bush keeps the sun off the ground.
  // The real shadow map only covers the ground near the camera; this is what far trees stand on.
  const shade = new Float32Array(W * H);
  const sdx = sun ? sun.dx : 0, sdz = sun ? sun.dz : 0, st = sun ? Math.max(0.25, sun.tan) : 1;
  const blot = (cx, cz, rx, k) => {
    const r = Math.max(rx, 1.2 / ppm);
    const i0 = Math.max(0, Math.floor((cx - r - b.minX) * ppm)), i1 = Math.min(W - 1, Math.ceil((cx + r - b.minX) * ppm));
    const j0 = Math.max(0, Math.floor((cz - r - b.minZ) * ppm)), j1 = Math.min(H - 1, Math.ceil((cz + r - b.minZ) * ppm));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = b.minX + (i + 0.5) / ppm - cx, z = b.minZ + (j + 0.5) / ppm - cz;
      const q = 1 - (x * x + z * z) / (r * r);
      if (q <= 0) continue;
      const v = k * q * (2 - q);                      // soft edge, flat middle
      const o = j * W + i;
      if (v > shade[o]) shade[o] = v;
    }
  };
  for (const o of (terrain && terrain.obstacles) || hole.obstacles || []) {
    const [x, z] = o.pos;
    if (o.kind === 'tree') {
      const r = o.canopyRadius, hgt = o.canopyY;
      if (o.style === 'cactus') { blot(x + sdx * hgt * 0.4 / st, z + sdz * hgt * 0.4 / st, 1.1, 0.5); continue; }
      // the crown's shadow falls away from the sun, a little under the tree it is darkest
      const reach = Math.min(hgt / st, r * 1.7);
      blot(x + sdx * reach, z + sdz * reach, r * 1.05, 0.78);
      blot(x + sdx * reach * 0.5, z + sdz * reach * 0.5, r * 0.8, 0.6);
      blot(x, z, Math.max(1, o.trunkRadius * 3), 0.7);
    } else {
      const r = o.radius, reach = Math.min((o.height * 0.6) / st, r * 1.5);
      blot(x + sdx * reach, z + sdz * reach, r * 1.15, o.kind === 'rock' ? 0.7 : 0.55);
      blot(x, z, r * 1.1, 0.5);
    }
  }
  for (let i = 0; i < W * H; i++) B[i * 4 + 2] = Math.round(Math.min(1, shade[i]) * 255);

  // Signed distance in metres from a map, bilinear, for per-vertex data.
  function sample(map, ch, x, z) {
    let fx = (x - b.minX) * ppm - 0.5, fz = (z - b.minZ) * ppm - 0.5;
    fx = fx < 0 ? 0 : fx > W - 1 ? W - 1 : fx; fz = fz < 0 ? 0 : fz > H - 1 ? H - 1 : fz;
    const i = Math.min(W - 2, fx | 0), j = Math.min(H - 2, fz | 0), u = fx - i, v = fz - j;
    const at = (ii, jj) => map[(jj * W + ii) * 4 + ch];
    const val = at(i, j) * (1 - u) * (1 - v) + at(i + 1, j) * u * (1 - v) + at(i, j + 1) * (1 - u) * v + at(i + 1, j + 1) * u * v;
    return (val / 255 - 0.5) * 2 * SDF_RANGE_M;
  }

  return { width: W, height: H, ppm, minX: b.minX, minZ: b.minZ, sizeX, sizeZ, a: A, b: B, sample };
}
