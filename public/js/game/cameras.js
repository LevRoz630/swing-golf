// Owner: game-ui. Moves world.camera. Uses only camera.position.set and camera.lookAt, so it needs no three import.
// See SPEC.md section 10.5.

import { bearingToDir, groundDist } from '../shared/geom.js';

export function createCameras(camera) {
  let terrain = null;
  let mode = 'idle';
  const pos = [0, 12, 20];
  const look = [0, 0, 0];
  const goalPos = pos.slice();
  const goalLook = look.slice();
  let rate = 4;
  let flight = null;
  let fly = null;

  const h = (x, z) => (terrain ? terrain.heightAt(x, z) : 0);

  function floor(p) {
    const min = h(p[0], p[2]) + 0.5;
    if (p[1] < min) p[1] = min;
  }

  function apply() {
    if (!camera) return;
    floor(pos);
    camera.position.set(pos[0], pos[1], pos[2]);
    camera.lookAt(look[0], look[1], look[2]);
  }

  function setGoal(p, l, { cut = false } = {}) {
    floor(p);
    for (let i = 0; i < 3; i++) { goalPos[i] = p[i]; goalLook[i] = l[i]; }
    const far = Math.hypot(p[0] - pos[0], p[1] - pos[1], p[2] - pos[2]) > 25;
    if (cut || far) {
      for (let i = 0; i < 3; i++) { pos[i] = p[i]; look[i] = l[i]; }
      apply();
    }
  }

  // Behind the ball, 4 m back and 2 m up, looking along the aim.
  function address(ball, aimDeg, opts) {
    const [dx, dz] = bearingToDir(aimDeg);
    mode = 'address';
    fly = null;            // a skipped flyover must not keep moving the camera
    rate = 5;
    setGoal([ball[0] - dx * 4, ball[1] + 2, ball[2] - dz * 4],
      [ball[0] + dx * 8, ball[1], ball[2] + dz * 8], opts);
  }

  // Low behind the ball, toward the aim line of the putt.
  function putt(ball, aimDeg, distM, opts) {
    const [dx, dz] = bearingToDir(aimDeg);
    const ahead = Math.max(2, Math.min(distM, 8) * 0.6);
    mode = 'putt';
    fly = null;
    rate = 5;
    setGoal([ball[0] - dx * 2.6, ball[1] + 1.1, ball[2] - dz * 2.6],
      [ball[0] + dx * ahead, h(ball[0] + dx * ahead, ball[2] + dz * ahead), ball[2] + dz * ahead], opts);
  }

  function startFlight({ start, aimDeg, isPutt, shot, pin }) {
    const [dx, dz] = bearingToDir(aimDeg);
    flight = { start: start.slice(), dx, dz, isPutt, landingAt: Infinity, pin, landed: false };
    if (!isPutt && shot && pin && shot.carryM > 60 && shot.final && groundDist(shot.final.pos, pin) < 35) {
      flight.landingAt = Math.max(0.8, (shot.flightTimeS || 0) * 0.5);
    }
    mode = isPutt ? 'puttroll' : 'follow';
    fly = null;
    rate = isPutt ? 3 : 6;
  }

  // Called every frame of the ball animation.
  function track(ball, tS) {
    if (!flight) return;
    const f = flight;
    if (mode === 'follow' && tS >= f.landingAt) {
      // Landing view: beyond the pin, looking back at the incoming ball.
      mode = 'landing';
      const p = [f.pin[0] + f.dx * 14 - f.dz * 6, 0, f.pin[1] + f.dz * 14 + f.dx * 6];
      p[1] = h(p[0], p[2]) + 4;
      setGoal(p, ball.slice(), { cut: true });
      rate = 8;
      return;
    }
    if (mode === 'landing') {
      for (let i = 0; i < 3; i++) goalLook[i] = ball[i];
      return;
    }
    if (mode === 'puttroll') {
      const d = Math.hypot(ball[0] - f.start[0], ball[2] - f.start[2]);
      const back = 2.6 - Math.min(d * 0.5, 1.6);
      goalPos[0] = f.start[0] - f.dx * back + f.dx * d * 0.35;
      goalPos[2] = f.start[2] - f.dz * back + f.dz * d * 0.35;
      goalPos[1] = f.start[1] + 1.1 + Math.min(d * 0.08, 1.2);
      for (let i = 0; i < 3; i++) goalLook[i] = ball[i];
      return;
    }
    const up = Math.max(0, ball[1] - f.start[1]);
    goalPos[0] = ball[0] - f.dx * (7 + up * 0.5);
    goalPos[2] = ball[2] - f.dz * (7 + up * 0.5);
    goalPos[1] = ball[1] + 2.5 + up * 0.3;
    floor(goalPos);
    for (let i = 0; i < 3; i++) goalLook[i] = ball[i];
  }

  function endFlight() { flight = null; if (mode !== 'idle') rate = 2; }

  // Flyover along the centerline. Sets cameras.flying false when done.
  function flyover(centerline, durationS = 6) {
    const pts = centerline && centerline.length >= 2 ? centerline : [[0, 0], [0, -100]];
    const seg = [];
    let total = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const d = groundDist(pts[i], pts[i + 1]);
      seg.push(d);
      total += d;
    }
    fly = { pts, seg, total: total || 1, t: 0, dur: durationS };
    mode = 'flyover';
    rate = 4;
    flyStep(0, true);
  }

  function along(distM) {
    const f = fly;
    let d = Math.max(-40, Math.min(f.total, distM));
    if (d < 0) {
      const a = f.pts[0], b = f.pts[1];
      const k = d / (f.seg[0] || 1);
      return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
    }
    for (let i = 0; i < f.seg.length; i++) {
      if (d <= f.seg[i] || i === f.seg.length - 1) {
        const k = f.seg[i] ? Math.min(1, d / f.seg[i]) : 0;
        return [f.pts[i][0] + (f.pts[i + 1][0] - f.pts[i][0]) * k, f.pts[i][1] + (f.pts[i + 1][1] - f.pts[i][1]) * k];
      }
      d -= f.seg[i];
    }
    return f.pts[f.pts.length - 1].slice();
  }

  function flyStep(dt, cut) {
    const f = fly;
    f.t += dt;
    const u = Math.min(1, f.t / f.dur);
    const e = u * u * (3 - 2 * u);
    const d = e * f.total;
    const p = along(d - 35);
    const l = along(d + 30);
    setGoal([p[0], h(p[0], p[1]) + 20 - 8 * e, p[1]], [l[0], h(l[0], l[1]) + 1, l[1]], { cut });
    if (u >= 1) { fly = null; mode = 'idle'; }
  }

  function update(dt) {
    if (fly) flyStep(dt, false);
    const k = 1 - Math.exp(-rate * dt);
    for (let i = 0; i < 3; i++) {
      pos[i] += (goalPos[i] - pos[i]) * k;
      look[i] += (goalLook[i] - look[i]) * k;
    }
    apply();
  }

  // Replay inset camera. view: 'face' (face-on) or 'line' (down the line).
  function inset(cam, { pos: ball, aimDeg, handed, center = null }, view) {
    if (!cam) return;
    const [dx, dz] = bearingToDir(aimDeg);
    const rx = -dz, rz = dx;                      // right of the target line
    const sgn = handed === 'L' ? -1 : 1;          // a right hander stands left of the ball
    const c = center || [ball[0] - rx * sgn * 0.8, ball[1], ball[2] - rz * sgn * 0.8];
    let p;
    if (view === 'line') p = [c[0] - dx * 4.6, c[1] + 1.3, c[2] - dz * 4.6];
    else p = [c[0] + rx * sgn * 4.4, c[1] + 1.2, c[2] + rz * sgn * 4.4];
    const min = h(p[0], p[2]) + 0.4;
    if (p[1] < min) p[1] = min;
    cam.position.set(p[0], p[1], p[2]);
    cam.lookAt(c[0], c[1] + 0.95, c[2]);
  }

  return {
    setTerrain(t) { terrain = t; },
    address, putt, startFlight, track, endFlight, flyover, update, inset,
    get mode() { return mode; },
    get flying() { return fly !== null; },
    get position() { return pos.slice(); },
    get lookTarget() { return look.slice(); },
  };
}
