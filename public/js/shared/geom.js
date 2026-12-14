// Coordinate helpers. Owner: architect. Frozen. Pure.
// World: right handed, +Y up, north = -Z, east = +X. Metres.
// Bearing: degrees clockwise from north seen from above. 0 = -Z, 90 = +X, 180 = +Z, 270 = -X.
// 2D points are [x, z]. 3D points are [x, y, z].

export const DEG = Math.PI / 180;

// Unit ground direction [dx, dz] for a bearing.
export function bearingToDir(deg) {
  const r = deg * DEG;
  return [Math.sin(r), -Math.cos(r)];
}

// Bearing in [0, 360) of a ground direction.
export function dirToBearing(dx, dz) {
  const d = Math.atan2(dx, -dz) / DEG;
  return (d % 360 + 360) % 360;
}

// Bearing from point a to point b. Accepts [x, z] or [x, y, z].
export function bearingBetween(a, b) {
  const az = a.length === 3 ? a[2] : a[1];
  const bz = b.length === 3 ? b[2] : b[1];
  return dirToBearing(b[0] - a[0], bz - az);
}

// Ground distance between two points. Accepts [x, z] or [x, y, z].
export function groundDist(a, b) {
  const az = a.length === 3 ? a[2] : a[1];
  const bz = b.length === 3 ? b[2] : b[1];
  return Math.hypot(b[0] - a[0], bz - az);
}

// Smallest signed difference a - b in degrees, in (-180, 180].
export function angleDiff(a, b) {
  let d = (a - b) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

// Signed distance of point p from the line through origin o along bearing deg.
// Positive = right of the line when looking along the bearing.
export function lateralOffset(o, deg, p) {
  const [dx, dz] = bearingToDir(deg);
  const oz = o.length === 3 ? o[2] : o[1];
  const pz = p.length === 3 ? p[2] : p[1];
  const rx = p[0] - o[0];
  const rz = pz - oz;
  // right-hand vector of (dx, dz) seen from above is (-dz, dx)
  return rx * -dz + rz * dx;
}

// Wind velocity vector [vx, 0, vz]. wind.dirDeg is the bearing the air moves TOWARD.
export function windVector(wind) {
  const [dx, dz] = bearingToDir(wind.dirDeg);
  return [dx * wind.speed, 0, dz * wind.speed];
}

// Even-odd point in polygon. poly is [[x, z], ...], not closed.
export function pointInPolygon(x, z, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], zi = poly[i][1];
    const xj = poly[j][0], zj = poly[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

// Distance from point to the nearest edge of a polygon.
export function distToPolygonEdge(x, z, poly) {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const ax = poly[j][0], az = poly[j][1];
    const bx = poly[i][0], bz = poly[i][1];
    const ex = bx - ax, ez = bz - az;
    const len2 = ex * ex + ez * ez || 1e-12;
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / len2));
    best = Math.min(best, Math.hypot(x - (ax + t * ex), z - (az + t * ez)));
  }
  return best;
}

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const lerp = (a, b, t) => a + (b - a) * t;
