// Owner: courses-render. Camera rigs for the views in SPEC 10.5. No three.js import:
// poses are plain arrays, applyPose works on any object with position.set and lookAt.
// game-ui owns the camera. These are helpers it can use: world.cameras.

import { bearingToDir, bearingBetween, groundDist, clamp } from '../shared/geom.js';

const zOf = (p) => (p.length === 3 ? p[2] : p[1]);
const xz = (p) => [p[0], zOf(p)];

// Keep a camera point above the ground.
function lift(terrain, x, y, z, min = 0.5) {
  if (!terrain) return y;
  return Math.max(y, terrain.heightAt(x, z) + min);
}
const ground = (terrain, x, z) => (terrain ? terrain.heightAt(x, z) : 0);

// Each pose is { position: [x, y, z], target: [x, y, z], fov?, up? }.
export const poses = {
  // Behind the ball: 4 m back, 2 m up, looking along the aim line.
  address(terrain, pos, aimDeg, { back = 4, up = 2, ahead = 40 } = {}) {
    const [x, z] = xz(pos);
    const [dx, dz] = bearingToDir(aimDeg);
    const gy = ground(terrain, x, z);
    const cx = x - dx * back, cz = z - dz * back;
    const tx = x + dx * ahead, tz = z + dz * ahead;
    return { position: [cx, lift(terrain, cx, gy + up, cz, 1.2), cz], target: [tx, Math.max(ground(terrain, tx, tz), gy - 4) + 1, tz], fov: 55 };
  },

  // Low behind the ball, looking at the pin.
  putt(terrain, pos, pin, { up = 1.1 } = {}) {
    const [x, z] = xz(pos);
    const d = groundDist([x, z], pin);
    const aim = d > 0.05 ? bearingBetween([x, z], pin) : 0;
    const [dx, dz] = bearingToDir(aim);
    const back = clamp(1.6 + d * 0.18, 2, 5.5);
    const cx = x - dx * back, cz = z - dz * back;
    return { position: [cx, lift(terrain, cx, ground(terrain, x, z) + up + d * 0.03, cz, 0.6), cz], target: [pin[0], ground(terrain, pin[0], pin[1]) + 0.15, pin[1]], fov: 42 };
  },

  // Raised view of the whole green from the side the ball is on.
  green(terrain, hole, from = null) {
    const c = hole.green.center;
    const f = from ? xz(from) : hole.centerline[hole.centerline.length - 2];
    const aim = groundDist(f, c) > 1 ? bearingBetween(f, c) : 0;
    const [dx, dz] = bearingToDir(aim);
    const cx = c[0] - dx * 26, cz = c[1] - dz * 26;
    const gy = ground(terrain, c[0], c[1]);
    return { position: [cx, lift(terrain, cx, gy + 11, cz, 2), cz], target: [c[0], gy, c[1]], fov: 45 };
  },

  // Near the landing spot (or the pin), looking back at where the shot comes from.
  landing(terrain, target, from, { side = 1 } = {}) {
    const [tx, tz] = xz(target), [fx, fz] = xz(from);
    const aim = bearingBetween([fx, fz], [tx, tz]);
    const [dx, dz] = bearingToDir(aim);
    // past the target and a little to one side, so the ball flies toward the camera
    const cx = tx + dx * 14 - dz * 7 * side, cz = tz + dz * 14 + dx * 7 * side;
    const gy = ground(terrain, tx, tz);
    return { position: [cx, lift(terrain, cx, gy + 4.5, cz, 1.5), cz], target: [tx - dx * 12, gy + 2.5, tz - dz * 12], fov: 50 };
  },

  // Straight down on the hole, tee at the bottom of the screen.
  overhead(terrain, hole, { aspect = 16 / 9, fov = 40 } = {}) {
    const b = hole.bounds;
    const core = (hole.elevation && hole.elevation.coreBox) || b;
    const cx = (core.minX + core.maxX) / 2, cz = (core.minZ + core.maxZ) / 2;
    const w = core.maxX - core.minX + 60, len = core.maxZ - core.minZ + 60;
    const t = Math.tan((fov * Math.PI) / 360);
    // screen up is -Z, so the hole length runs up the screen
    const h = Math.max(len / (2 * t), w / (2 * t * aspect));
    const gy = ground(terrain, cx, cz);
    return { position: [cx, gy + h, cz + 0.01], target: [cx, gy, cz], up: [0, 0, -1], fov };
  },

  // Flyover along the centerline. u runs from 0 (tee) to 1 (green).
  flyover(terrain, hole, u) {
    const line = hole.centerline;
    const seg = [];
    let total = 0;
    for (let i = 1; i < line.length; i++) { const l = groundDist(line[i - 1], line[i]); seg.push(l); total += l; }
    const at = (s) => {
      s = clamp(s, -60, total + 30);
      let acc = 0;
      for (let i = 0; i < seg.length; i++) {
        if (s <= acc + seg[i] || i === seg.length - 1) {
          const k = (s - acc) / seg[i];
          return [line[i][0] + (line[i + 1][0] - line[i][0]) * k, line[i][1] + (line[i + 1][1] - line[i][1]) * k];
        }
        acc += seg[i];
      }
      return line[0];
    };
    const e = u * u * (3 - 2 * u);
    const s = -40 + e * (total - 10);
    const p = at(s), look = at(Math.min(total, s + 90));
    const hgt = 16 + 22 * Math.sin(Math.PI * Math.min(1, u * 1.15));
    return { position: [p[0], lift(terrain, p[0], ground(terrain, p[0], p[1]) + hgt, p[1], 6), p[1]], target: [look[0], ground(terrain, look[0], look[1]) + 1, look[1]], fov: 55 };
  },

  // Replay camera for the swing figure. view: 'face' (in front of the player) or 'line' (down the target line).
  replay(terrain, ballPos, aimDeg, handed = 'R', view = 'face') {
    const [x, z] = xz(ballPos);
    const [dx, dz] = bearingToDir(aimDeg);
    const gy = ground(terrain, x, z);
    // right of the aim line is (-dz, dx). A right hander stands left of the ball and faces right of the line.
    const s = handed === 'L' ? -1 : 1;
    const px = x + dz * s * 0.9, pz = z - dx * s * 0.9;       // the player
    let cx, cz;
    if (view === 'line') { cx = px - dx * 5.2; cz = pz - dz * 5.2; } else { cx = px - dz * s * 5.2; cz = pz + dx * s * 5.2; }
    return { position: [cx, lift(terrain, cx, gy + 1.3, cz, 0.6), cz], target: [px, gy + 1.0, pz], fov: 40 };
  },
};

export function applyPose(camera, pose) {
  camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
  if (camera.up && camera.up.set) { const u = pose.up || [0, 1, 0]; camera.up.set(u[0], u[1], u[2]); }
  camera.lookAt(pose.target[0], pose.target[1], pose.target[2]);
  if (pose.fov && camera.isPerspectiveCamera && camera.fov !== pose.fov) { camera.fov = pose.fov; camera.updateProjectionMatrix(); }
  return pose;
}

// Rigs bound to one camera. getTerrain returns the terrain of the loaded hole.
export function createCameraRigs(camera, getTerrain) {
  const T = () => (getTerrain ? getTerrain() : null);
  const follow = { pos: null, look: null, dir: [0, -1] };
  const set = (pose) => { follow.pos = null; return applyPose(camera, pose); };
  return {
    poses,
    apply: (pose) => set(pose),
    address: (pos, aimDeg, o) => set(poses.address(T(), pos, aimDeg, o)),
    putt: (pos, pin, o) => set(poses.putt(T(), pos, pin, o)),
    green: (hole, from) => set(poses.green(T(), hole, from)),
    landing: (target, from, o) => set(poses.landing(T(), target, from, o)),
    overhead: (hole, o) => set(poses.overhead(T(), hole, { aspect: camera.aspect || 16 / 9, ...o })),
    flyover: (hole, u) => set(poses.flyover(T(), hole, u)),
    replay: (cam, ballPos, aimDeg, handed, view) => applyPose(cam || camera, poses.replay(T(), ballPos, aimDeg, handed, view)),

    // Chase camera for a ball in flight or rolling. Call every frame with the ball position.
    // Starts from wherever the camera is, so it blends out of the address view.
    follow(ballPos, dtSec, { aimDeg = null, back = 9, up = 3.2, stiffness = 2.2, reset = false } = {}) {
      const terrain = T();
      const b = [ballPos[0], ballPos[1], zOf(ballPos)];
      if (reset || !follow.pos) {
        follow.pos = [camera.position.x, camera.position.y, camera.position.z];
        follow.look = b.slice();
        if (aimDeg != null) follow.dir = bearingToDir(aimDeg);
        follow.last = b.slice();
      }
      // direction of travel, smoothed; falls back to the aim direction while the ball is slow
      const mx = b[0] - follow.last[0], mz = b[2] - follow.last[2];
      const m = Math.hypot(mx, mz);
      if (m > 0.02) {
        const k = Math.min(1, dtSec * 3);
        follow.dir = [follow.dir[0] + (mx / m - follow.dir[0]) * k, follow.dir[1] + (mz / m - follow.dir[1]) * k];
        const n = Math.hypot(follow.dir[0], follow.dir[1]) || 1;
        follow.dir = [follow.dir[0] / n, follow.dir[1] / n];
      }
      follow.last = b.slice();
      const gy = ground(terrain, b[0], b[2]);
      const air = Math.max(0, b[1] - gy);
      const want = [b[0] - follow.dir[0] * (back + air * 0.25), b[1] + up + air * 0.12, b[2] - follow.dir[1] * (back + air * 0.25)];
      const k = 1 - Math.exp(-stiffness * dtSec);
      for (let i = 0; i < 3; i++) follow.pos[i] += (want[i] - follow.pos[i]) * k;
      follow.pos[1] = lift(terrain, follow.pos[0], follow.pos[1], follow.pos[2], 0.5);
      // the view always points at the ball; only the camera position lags
      follow.look = b.slice();
      camera.position.set(follow.pos[0], follow.pos[1], follow.pos[2]);
      if (camera.up && camera.up.set) camera.up.set(0, 1, 0);
      camera.lookAt(follow.look[0], follow.look[1] + 0.3, follow.look[2]);
      return { position: follow.pos.slice(), target: follow.look.slice() };
    },
  };
}
