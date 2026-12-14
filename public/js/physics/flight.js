// Owner: ball-physics. Pure. See SPEC.md section 6.
// simulateShot: flight (gravity, drag, Magnus lift, wind profile, spin decay), obstacles,
// bounce and roll per surface, putting on sloped greens, hole capture.
// Models and sources are described in aero.js and ground.js.

import { G, BALL_MASS, BALL_RADIUS, HOLE_RADIUS, AIR_DENSITY, SURFACE } from '../shared/constants.js';
import { DEG, windVector, lateralOffset, clamp } from '../shared/geom.js';
import { createRng } from '../shared/rng.js';
import { AERO, aeroCoeffs, windFactor, rpmToRad } from './aero.js';
import { surfaceParams, rollDecel, bounce, captureSpeed, CAPTURE_SPEED_CENTRE } from './ground.js';

const DT = 0.002;            // integration step, s
const OUT_DT = 1 / 60;       // output step, s
const MAX_T = 60;            // hard cap on simulated time, s
const ROLL_VN = 0.8;         // a rebound slower than this (m/s along the normal) becomes a roll
const MAX_BOUNCES = 30;
const STOP_SPEED = 0.02;     // m/s
const SLIP_EPS = 0.02;       // m/s. Below this the ball is rolling, not skidding
const ROLL_QUERY_EVERY = 4;  // terrain queries every 4 steps (8 ms) while rolling
const PUTT_START_ROLL = 0.35; // share of rolling spin a putt starts with. The rest is skid
const MIN_FULL_LAUNCH_DEG = 1; // a full shot always leaves the ground by at least this much
const DUNK_SPEED = 4;        // m/s horizontal. Slower than this a ball landing in the hole stays in
const K_AERO = (AIR_DENSITY * Math.PI * BALL_RADIUS * BALL_RADIUS) / (2 * BALL_MASS);

// ---------------------------------------------------------------------------------------------
// Obstacle lookup grid, built once per terrain.
const CELL = 16;
const OBS_CACHE = new WeakMap();
const cellKey = (ix, iz) => (ix + 8192) * 16384 + (iz + 8192);

function obstacleIndex(terrain) {
  const list = terrain.obstacles;
  if (!list || list.length === 0) return null;
  let idx = OBS_CACHE.get(list);
  if (idx) return idx;
  const cells = new Map();
  let maxTop = 0;
  for (const o of list) {
    const isTree = o.kind === 'tree';
    const r = (isTree ? Math.max(o.trunkRadius || 0, o.canopyRadius || 0) : o.radius || 0) + 0.2;
    const top = isTree ? Math.max(o.trunkHeight || 0, (o.canopyY || 0) + (o.canopyRadius || 0)) : o.height || 0;
    if (top > maxTop) maxTop = top;
    const base = typeof o.base === 'number' ? o.base : terrain.heightAt(o.pos[0], o.pos[1]);
    const item = { o, base, id: cells.size };
    const x0 = Math.floor((o.pos[0] - r) / CELL), x1 = Math.floor((o.pos[0] + r) / CELL);
    const z0 = Math.floor((o.pos[1] - r) / CELL), z1 = Math.floor((o.pos[1] + r) / CELL);
    for (let ix = x0; ix <= x1; ix++) {
      for (let iz = z0; iz <= z1; iz++) {
        const k = cellKey(ix, iz);
        let arr = cells.get(k);
        if (!arr) cells.set(k, (arr = []));
        arr.push(item);
      }
    }
  }
  idx = { cells, maxTop };
  OBS_CACHE.set(list, idx);
  return idx;
}

const nearby = (idx, x, z) => idx.cells.get(cellKey(Math.floor(x / CELL), Math.floor(z / CELL)));

// ---------------------------------------------------------------------------------------------

export function simulateShot(launch, start, env) {
  const terrain = env.terrain;
  const firmness = clamp(typeof env.firmness === 'number' ? env.firmness : 0.5, 0, 1);
  const stimp = clamp(typeof env.stimp === 'number' ? env.stimp : 10, 4, 15);
  const pin = env.pin || null;
  const rng = createRng(env.seed === undefined ? 1 : env.seed);
  const wv = windVector(env.wind || { speed: 0, dirDeg: 0 });
  const obs = obstacleIndex(terrain);
  const aimDeg = start.aimDeg;

  const startY = Math.max(start.pos[1], terrain.heightAt(start.pos[0], start.pos[2]));
  const startPos = [start.pos[0], startY, start.pos[2]];

  // Ball state. Position is the bottom of the ball. s = spin vector, rad/s.
  const b = { x: startPos[0], y: startY, z: startPos[2], vx: 0, vy: 0, vz: 0, sx: 0, sy: 0, sz: 0 };
  let t = 0;

  const points = [[0, b.x, b.y, b.z]];
  const events = [];
  let outIdx = 1;
  let apexY = startY;
  let landed = false;
  let carryPos = null;
  let flightTimeS = 0;
  let landingAngleDeg = 0;
  let bounces = 0;
  const seenObstacles = new Set();

  const speedOf = () => Math.hypot(b.vx, b.vy, b.vz);
  const round = (v) => Math.round(v * 1000) / 1000;
  const addEvent = (type, time, x, y, z, surface) => {
    events.push({ type, t: round(time), pos: [x, y, z], surface });
  };

  // Writes output points for every 1/60 s tick in (t0, t1].
  function emit(t0, x0, y0, z0, t1, x1, y1, z1, onGround) {
    let tick = outIdx * OUT_DT;
    while (tick <= t1 + 1e-9) {
      const f = t1 > t0 ? (tick - t0) / (t1 - t0) : 1;
      const x = x0 + (x1 - x0) * f;
      const z = z0 + (z1 - z0) * f;
      const y = onGround ? terrain.heightAt(x, z) : y0 + (y1 - y0) * f;
      points.push([outIdx / 60, x, y, z]);
      outIdx++;
      tick = outIdx * OUT_DT;
    }
  }

  // ---- launch -------------------------------------------------------------------------------
  const heading = (aimDeg + (launch.azimuthDeg || 0)) * DEG;
  const hx = Math.sin(heading), hz = -Math.cos(heading);
  const speed0 = Math.max(0, launch.ballSpeed || 0);
  let mode;
  // u = r (w x n): the velocity the ball would have if it rolled with its spin. Roll state only.
  let ux = 0, uz = 0;

  if (launch.isPutt || speed0 < 0.05) {
    mode = 'roll';
    b.vx = speed0 * hx; b.vz = speed0 * hz;
    ux = b.vx * PUTT_START_ROLL; uz = b.vz * PUTT_START_ROLL;
  } else {
    mode = 'air';
    // A topped full shot leaves the ground a little, then skips and loses speed in the bounce code.
    // It must not start in roll mode: that is the putt model, and at full ball speed it rolled over a kilometre.
    const n0 = terrain.normalAt(start.pos[0], start.pos[2]);
    const groundPitch = Math.atan2(-(n0[0] * hx + n0[2] * hz), n0[1]) / DEG;
    const el = Math.max(launch.launchDeg || 0, groundPitch + MIN_FULL_LAUNCH_DEG) * DEG;
    const ce = Math.cos(el), se = Math.sin(el);
    const dx = ce * hx, dy = se, dz = ce * hz;
    b.vx = speed0 * dx; b.vy = speed0 * dy; b.vz = speed0 * dz;
    // right = heading x up, upD = right x d. Spin axis = cos(a) right - sin(a) upD.
    const rx = -hz, rz = hx;
    const upx = -rz * dy, upy = rz * dx - rx * dz, upz = rx * dy;
    const a = (launch.spinAxisDeg || 0) * DEG;
    const w0 = rpmToRad(Math.max(0, launch.spinRpm || 0));
    b.sx = w0 * (Math.cos(a) * rx - Math.sin(a) * upx);
    b.sy = w0 * (-Math.sin(a) * upy);
    b.sz = w0 * (Math.cos(a) * rz - Math.sin(a) * upz);
  }

  // ---- end states ---------------------------------------------------------------------------
  let outcome = 'in_play';
  let finalSurface = null;

  function finish(type, x, y, z, surface) {
    b.x = x; b.y = y; b.z = z;
    finalSurface = surface;
    if (type === 'water') outcome = 'water';
    else if (type === 'ob') outcome = 'ob';
    else if (type === 'holed') outcome = 'holed';
    addEvent(type, t, x, y, z, surface);
    mode = 'done';
  }

  function noteLanding(x, y, z, surface) {
    if (landed) return false;
    landed = true;
    carryPos = [x, y, z];
    flightTimeS = t;
    landingAngleDeg = Math.atan2(-b.vy, Math.hypot(b.vx, b.vz)) / DEG;
    if (landingAngleDeg < 0) landingAngleDeg = 0;
    return true;
  }

  // ---- flight -------------------------------------------------------------------------------
  // Derivative of (v, w) with the spin axis and wind fixed for the step.
  let axx = 0, axy = 0, axz = 0, wxh = 0, wzh = 0;
  const D = [0, 0, 0, 0];
  function deriv(vx, vy, vz, w) {
    const rx = vx - wxh, ry = vy, rz = vz - wzh;
    const V = Math.hypot(rx, ry, rz);
    if (V < 1e-6) { D[0] = 0; D[1] = -G; D[2] = 0; D[3] = 0; return; }
    const lx = axy * rz - axz * ry, ly = axz * rx - axx * rz, lz = axx * ry - axy * rx;
    const lm = Math.hypot(lx, ly, lz);          // V * sin(angle between axis and air velocity)
    const c = aeroCoeffs(V, (w * BALL_RADIUS * lm) / (V * V));
    const kd = K_AERO * c.cd * V;
    const kl = lm > 1e-9 ? (K_AERO * c.cl * V * V) / lm : 0;
    D[0] = -kd * rx + kl * lx;
    D[1] = -G - kd * ry + kl * ly;
    D[2] = -kd * rz + kl * lz;
    D[3] = (-AERO.spinDecay * w * V) / BALL_RADIUS;
  }

  function foliage(leafLen, branchLen) {
    const sp = speedOf();
    const ds = sp * DT;
    let k = Math.exp(-ds / leafLen);
    if (rng.next() < ds / branchLen && sp > 0.5) {
      // Hit a branch: lose most of the speed and leave in a new direction, biased downward.
      const keep = rng.range(0.2, 0.55);
      const th = rng.range(0, 2 * Math.PI);
      const cz = rng.range(-1, 1);
      const sr = Math.sqrt(1 - cz * cz);
      let nx = (b.vx / sp) * 0.6 + sr * Math.cos(th) * 0.8;
      let ny = (b.vy / sp) * 0.6 + cz * 0.8 - 0.35;
      let nz = (b.vz / sp) * 0.6 + sr * Math.sin(th) * 0.8;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      b.vx = nx * sp * keep; b.vy = ny * sp * keep; b.vz = nz * sp * keep;
      b.sx *= 0.3; b.sy *= 0.3; b.sz *= 0.3;
      k = 1;
    }
    b.vx *= k; b.vy *= k; b.vz *= k;
  }

  function obstaclesInAir() {
    const arr = nearby(obs, b.x, b.z);
    if (!arr) return;
    for (let i = 0; i < arr.length; i++) {
      const it = arr[i];
      const o = it.o;
      const dx = b.x - o.pos[0], dz = b.z - o.pos[1];
      const d2 = dx * dx + dz * dz;
      const rel = b.y + BALL_RADIUS - it.base;      // ball centre above the obstacle base
      let hit = null;
      if (o.kind === 'tree') {
        const tr = (o.trunkRadius || 0) + BALL_RADIUS;
        if (rel < (o.trunkHeight || 0) && d2 < tr * tr) {
          const d = Math.sqrt(d2) || 1e-6;
          const nx = dx / d, nz = dz / d;
          const vn = b.vx * nx + b.vz * nz;
          if (vn < 0) {
            b.vx -= 1.35 * vn * nx; b.vz -= 1.35 * vn * nz;
            b.vx *= 0.6; b.vy *= 0.6; b.vz *= 0.6;
            b.sx *= 0.3; b.sy *= 0.3; b.sz *= 0.3;
            hit = 'tree';
          }
          b.x = o.pos[0] + nx * tr * 1.01; b.z = o.pos[1] + nz * tr * 1.01;
        } else {
          const R = o.canopyRadius || 0;
          const dyc = rel - (o.canopyY || 0);
          if (d2 + dyc * dyc < R * R) { foliage(10, 5); hit = 'tree'; }
        }
      } else if (o.kind === 'rock') {
        const R = (o.radius || 0.5) + BALL_RADIUS, H = (o.height || 0.5) + BALL_RADIUS;
        const q = d2 / (R * R) + (rel * rel) / (H * H);
        if (q < 1 && rel > -0.5) {
          let nx = dx / (R * R), ny = Math.max(rel, 0) / (H * H), nz = dz / (R * R);
          const nl = Math.hypot(nx, ny, nz) || 1;
          nx /= nl; ny /= nl; nz /= nl;
          const vn = b.vx * nx + b.vy * ny + b.vz * nz;
          if (vn < 0) {
            b.vx -= 1.4 * vn * nx; b.vy -= 1.4 * vn * ny; b.vz -= 1.4 * vn * nz;
            b.vx *= 0.6; b.vy *= 0.6; b.vz *= 0.6;
            b.sx *= 0.3; b.sy *= 0.3; b.sz *= 0.3;
            hit = 'rock';
          }
          const sc = 1.02 / Math.sqrt(Math.max(q, 1e-6));
          b.x = o.pos[0] + dx * sc; b.z = o.pos[1] + dz * sc;
          b.y = it.base + Math.max(rel, 0) * sc - BALL_RADIUS;
        }
      } else {
        // bush: a low, dense canopy
        const R = o.radius || 0.5, hh = (o.height || 1) / 2;
        const dyc = rel - hh;
        if (d2 / (R * R) + (dyc * dyc) / (hh * hh) < 1) { foliage(1.2, 0.8); hit = 'tree'; }
      }
      if (hit && !seenObstacles.has(it)) {
        seenObstacles.add(it);
        addEvent(hit, t, b.x, b.y, b.z, null);
      }
    }
  }

  function flightPhase() {
    let h = terrain.heightAt(b.x, b.z);
    const n3 = [0, 1, 0];
    const v3 = [0, 0, 0], s3 = [0, 0, 0];
    while (mode === 'air') {
      if (t >= MAX_T) { mode = 'timeout'; return; }
      // wind at this height, spin axis for this step
      const wf = windFactor(b.y - h + BALL_RADIUS);
      wxh = wv[0] * wf; wzh = wv[2] * wf;
      let w = Math.hypot(b.sx, b.sy, b.sz);
      if (w > 1e-9) { axx = b.sx / w; axy = b.sy / w; axz = b.sz / w; } else { axx = axy = axz = 0; }

      // RK4
      const x0 = b.x, y0 = b.y, z0 = b.z, vx0 = b.vx, vy0 = b.vy, vz0 = b.vz;
      deriv(vx0, vy0, vz0, w);
      const a1x = D[0], a1y = D[1], a1z = D[2], a1w = D[3];
      const v2x = vx0 + 0.5 * DT * a1x, v2y = vy0 + 0.5 * DT * a1y, v2z = vz0 + 0.5 * DT * a1z;
      deriv(v2x, v2y, v2z, w + 0.5 * DT * a1w);
      const a2x = D[0], a2y = D[1], a2z = D[2], a2w = D[3];
      const v3x = vx0 + 0.5 * DT * a2x, v3y = vy0 + 0.5 * DT * a2y, v3z = vz0 + 0.5 * DT * a2z;
      deriv(v3x, v3y, v3z, w + 0.5 * DT * a2w);
      const a3x = D[0], a3y = D[1], a3z = D[2], a3w = D[3];
      const v4x = vx0 + DT * a3x, v4y = vy0 + DT * a3y, v4z = vz0 + DT * a3z;
      deriv(v4x, v4y, v4z, w + DT * a3w);
      b.x = x0 + (DT / 6) * (vx0 + 2 * v2x + 2 * v3x + v4x);
      b.y = y0 + (DT / 6) * (vy0 + 2 * v2y + 2 * v3y + v4y);
      b.z = z0 + (DT / 6) * (vz0 + 2 * v2z + 2 * v3z + v4z);
      b.vx = vx0 + (DT / 6) * (a1x + 2 * a2x + 2 * a3x + D[0]);
      b.vy = vy0 + (DT / 6) * (a1y + 2 * a2y + 2 * a3y + D[1]);
      b.vz = vz0 + (DT / 6) * (a1z + 2 * a2z + 2 * a3z + D[2]);
      const wNew = Math.max(0, w + (DT / 6) * (a1w + 2 * a2w + 2 * a3w + D[3]));
      b.sx = axx * wNew; b.sy = axy * wNew; b.sz = axz * wNew;

      let hN = terrain.heightAt(b.x, b.z);
      if (obs && b.y - hN < obs.maxTop + 1) {
        obstaclesInAir();
        hN = terrain.heightAt(b.x, b.z);
      }
      if (b.y > apexY) apexY = b.y;

      // water surface above the bed
      if (b.y - hN < 4) {
        const wl = terrain.waterLevelAt ? terrain.waterLevelAt(b.x, b.z) : null;
        if (wl !== null && wl !== undefined && b.y <= wl) {
          t += DT;
          emit(t - DT, x0, y0, z0, t, b.x, wl, b.z, false);
          noteLanding(b.x, wl, b.z, SURFACE.WATER);
          finish('water', b.x, wl, b.z, SURFACE.WATER);
          return;
        }
      }

      if (b.y > hN) {
        emit(t, x0, y0, z0, t + DT, b.x, b.y, b.z, false);
        t += DT;
        h = hN;
        continue;
      }

      // ---- ground contact ----
      const gap0 = y0 - h, gap1 = b.y - hN;
      const f = gap0 > 0 ? clamp(gap0 / (gap0 - gap1), 0, 1) : 0;
      const cx = x0 + (b.x - x0) * f, cz = z0 + (b.z - z0) * f;
      const cy = terrain.heightAt(cx, cz);
      const tc = t + f * DT;
      emit(t, x0, y0, z0, tc, cx, cy, cz, false);
      t = tc;
      b.x = cx; b.y = cy; b.z = cz;
      h = cy;
      const surface = terrain.surfaceAt(cx, cz);
      const first = noteLanding(cx, cy, cz, surface);
      if (surface === SURFACE.WATER) { finish('water', cx, cy, cz, surface); return; }
      if (surface === SURFACE.OB) { finish('ob', cx, cy, cz, surface); return; }
      addEvent(first ? 'land' : 'bounce', t, cx, cy, cz, surface);
      if (pin && Math.hypot(cx - pin[0], cz - pin[1]) < HOLE_RADIUS && Math.hypot(b.vx, b.vz) < DUNK_SPEED) {
        finish('holed', pin[0], terrain.heightAt(pin[0], pin[1]), pin[1], surface);
        return;
      }
      const n = terrain.normalAt(cx, cz);
      n3[0] = n[0]; n3[1] = n[1]; n3[2] = n[2];
      v3[0] = b.vx; v3[1] = b.vy; v3[2] = b.vz;
      s3[0] = b.sx; s3[1] = b.sy; s3[2] = b.sz;
      const sp = surfaceParams(surface);
      const vnOut = bounce(v3, s3, n3, sp, firmness, !first);
      b.vx = v3[0]; b.vy = v3[1]; b.vz = v3[2];
      b.sx = s3[0]; b.sy = s3[1]; b.sz = s3[2];
      if (vnOut < ROLL_VN || bounces >= MAX_BOUNCES) {
        // settle onto the surface
        b.vx -= vnOut * n3[0]; b.vy -= vnOut * n3[1]; b.vz -= vnOut * n3[2];
        ux = BALL_RADIUS * (b.sy * n3[2] - b.sz * n3[1]);
        uz = BALL_RADIUS * (b.sx * n3[1] - b.sy * n3[0]);
        addEvent('roll', t, cx, cy, cz, surface);
        mode = 'roll';
        return;
      }
      bounces++;
    }
  }

  // ---- roll ---------------------------------------------------------------------------------
  function rollPhase() {
    let n = terrain.normalAt(b.x, b.z);
    let surface = terrain.surfaceAt(b.x, b.z);
    let sp = surfaceParams(surface);
    let k = 0;
    let bushDrag = 0;
    let holeArmed = true;     // one rim contact per pass over the hole
    while (mode === 'roll') {
      if (t >= MAX_T) { mode = 'timeout'; return; }
      if (k % ROLL_QUERY_EVERY === 0 && k > 0) {
        n = terrain.normalAt(b.x, b.z);
        surface = terrain.surfaceAt(b.x, b.z);
        sp = surfaceParams(surface);
        bushDrag = 0;
        if (obs) bushDrag = obstaclesOnGround();
      }
      if (k % ROLL_QUERY_EVERY === 0) {
        if (surface === SURFACE.WATER) {
          const wl = terrain.waterLevelAt ? terrain.waterLevelAt(b.x, b.z) : null;
          finish('water', b.x, wl === null || wl === undefined ? terrain.heightAt(b.x, b.z) : wl, b.z, surface);
          return;
        }
        if (surface === SURFACE.OB) { finish('ob', b.x, terrain.heightAt(b.x, b.z), b.z, surface); return; }
      }
      k++;

      const x0 = b.x, z0 = b.z;
      const gx = G * n[0] * n[1], gz = G * n[2] * n[1];   // horizontal part of gravity along the slope
      const speed = Math.hypot(b.vx, b.vz);
      const slx = b.vx - ux, slz = b.vz - uz;
      const slip = Math.hypot(slx, slz);
      if (slip > SLIP_EPS) {
        // skidding: sliding friction slows the contact point until the ball rolls
        const dvs = sp.slide * G * n[1] * DT;
        if (3.5 * dvs >= slip) {
          b.vx -= (2 / 7) * slx; b.vz -= (2 / 7) * slz;
          ux = b.vx; uz = b.vz;
        } else {
          const kx = slx / slip, kz = slz / slip;
          b.vx -= dvs * kx; b.vz -= dvs * kz;
          ux += 2.5 * dvs * kx; uz += 2.5 * dvs * kz;
        }
        b.vx += gx * DT; b.vz += gz * DT;
      } else {
        const ax = (5 / 7) * gx, az = (5 / 7) * gz;
        const slopeAcc = Math.hypot(ax, az);
        const dec = rollDecel(sp, speed, stimp, firmness) + bushDrag;
        if (speed <= STOP_SPEED || dec * DT >= speed) {
          const hold = rollDecel(sp, 0, stimp, firmness) + bushDrag;
          if (slopeAcc <= hold) {
            b.vx = 0; b.vz = 0;
            if (pin && Math.hypot(b.x - pin[0], b.z - pin[1]) < HOLE_RADIUS) {
              finish('holed', pin[0], terrain.heightAt(pin[0], pin[1]), pin[1], surface);
            } else {
              mode = 'rest';
            }
            return;
          }
          // too steep to hold the ball: it starts down the slope
          const net = (slopeAcc - hold) * DT;
          b.vx = (ax / slopeAcc) * Math.max(net, STOP_SPEED * 1.5);
          b.vz = (az / slopeAcc) * Math.max(net, STOP_SPEED * 1.5);
        } else {
          b.vx += (ax - (dec * b.vx) / speed) * DT;
          b.vz += (az - (dec * b.vz) / speed) * DT;
        }
        ux = b.vx; uz = b.vz;
      }

      b.x += b.vx * DT; b.z += b.vz * DT;

      // hole: closest approach to the pin inside this step
      if (pin && !holeArmed && Math.hypot(b.x - pin[0], b.z - pin[1]) > 3 * HOLE_RADIUS) holeArmed = true;
      if (pin && holeArmed) {
        const dx = b.x - x0, dz = b.z - z0;
        const len2 = dx * dx + dz * dz;
        if (len2 > 1e-14) {
          const px = pin[0] - x0, pz = pin[1] - z0;
          const tau = (px * dx + pz * dz) / len2;
          if (tau >= 0 && tau < 1) {
            const side = px * -dz + pz * dx;               // > 0: hole is right of the path
            const off = Math.abs(side) / Math.sqrt(len2);
            if (off < HOLE_RADIUS) {
              const v = Math.hypot(b.vx, b.vz);
              if (v <= captureSpeed(off)) {
                emit(t, x0, 0, z0, t + DT, pin[0], 0, pin[1], true);
                t += DT;
                finish('holed', pin[0], terrain.heightAt(pin[0], pin[1]), pin[1], surface);
                return;
              }
              holeArmed = false;
              // lip out: the rim turns the ball toward the hole side and takes some speed
              const edge = off / HOLE_RADIUS;
              const ang = 40 * DEG * edge * Math.min(1, (1.5 * CAPTURE_SPEED_CENTRE) / v) * (side > 0 ? 1 : -1);
              const keep = 1 - 0.3 * Math.min(1, (1.5 * CAPTURE_SPEED_CENTRE) / v);
              const c = Math.cos(ang), s = Math.sin(ang);
              const nvx = (b.vx * c - b.vz * s) * keep, nvz = (b.vz * c + b.vx * s) * keep;
              b.vx = nvx; b.vz = nvz; ux = nvx; uz = nvz;
            }
          }
        }
      }

      emit(t, x0, 0, z0, t + DT, b.x, 0, b.z, true);
      t += DT;
    }
  }

  // Trunks and rocks stop a rolling ball. Returns extra deceleration inside a bush.
  function obstaclesOnGround() {
    const arr = nearby(obs, b.x, b.z);
    if (!arr) return 0;
    let drag = 0;
    for (let i = 0; i < arr.length; i++) {
      const it = arr[i];
      const o = it.o;
      const dx = b.x - o.pos[0], dz = b.z - o.pos[1];
      const d = Math.hypot(dx, dz) || 1e-6;
      if (o.kind === 'bush') {
        if (d < (o.radius || 0.5)) drag = 10;
        continue;
      }
      const R = (o.kind === 'tree' ? o.trunkRadius || 0 : (o.radius || 0.5) * 0.9) + BALL_RADIUS;
      if (d < R) {
        const nx = dx / d, nz = dz / d;
        const vn = b.vx * nx + b.vz * nz;
        if (vn < 0) {
          b.vx = (b.vx - 1.3 * vn * nx) * 0.6; b.vz = (b.vz - 1.3 * vn * nz) * 0.6;
          ux = b.vx; uz = b.vz;
          if (!seenObstacles.has(it)) {
            seenObstacles.add(it);
            addEvent(o.kind === 'tree' ? 'tree' : 'rock', t, b.x, terrain.heightAt(b.x, b.z), b.z, null);
          }
        }
        b.x = o.pos[0] + nx * R * 1.01; b.z = o.pos[1] + nz * R * 1.01;
      }
    }
    return drag;
  }

  // ---- run ----------------------------------------------------------------------------------
  if (mode === 'air') flightPhase();
  if (mode === 'roll') rollPhase();
  if (mode === 'rest' || mode === 'timeout' || mode === 'air' || mode === 'roll') {
    const y = terrain.heightAt(b.x, b.z);
    const surface = terrain.surfaceAt(b.x, b.z);
    if (surface === SURFACE.WATER) finish('water', b.x, y, b.z, surface);
    else if (surface === SURFACE.OB) finish('ob', b.x, y, b.z, surface);
    else {
      b.y = y;
      finalSurface = surface;
      addEvent('stop', t, b.x, y, b.z, surface);
    }
  }

  // last point: at rest, on the next 1/60 s tick
  const finalPos = [b.x, b.y, b.z];
  const last = points[points.length - 1];
  if (points.length === 1 || last[1] !== b.x || last[2] !== b.y || last[3] !== b.z) {
    points.push([outIdx / 60, b.x, b.y, b.z]);
  }
  const totalTimeS = points[points.length - 1][0];

  const ground = (p) => Math.hypot(p[0] - startPos[0], p[2] - startPos[2]);
  const holed = outcome === 'holed';

  // where the next stroke is played from
  let next = null;
  let penaltyStrokes = 0;
  if (outcome === 'in_play') {
    next = { pos: finalPos.slice(), surface: finalSurface };
  } else if (outcome === 'ob') {
    penaltyStrokes = 1;
    next = { pos: startPos.slice(), surface: terrain.surfaceAt(startPos[0], startPos[2]) };
  } else if (outcome === 'water') {
    penaltyStrokes = 1;
    next = dropPoint(points, terrain, startPos);
  }

  return {
    launch,
    start: { pos: startPos, aimDeg },
    points,
    events,
    carryM: landed ? ground(carryPos) : 0,
    totalM: ground(finalPos),
    apexM: apexY - startY,
    flightTimeS: landed ? flightTimeS : 0,
    totalTimeS,
    carryOfflineM: landed ? lateralOffset(startPos, aimDeg, carryPos) : 0,
    offlineM: lateralOffset(startPos, aimDeg, finalPos),
    landingAngleDeg,
    bounces,
    outcome,
    holed,
    final: { pos: finalPos, surface: finalSurface },
    penaltyStrokes,
    next,
  };
}

// Water: the last dry point of the path, moved 2 m back along the path.
function dropPoint(points, terrain, startPos) {
  const dry = (x, z) => {
    const s = terrain.surfaceAt(x, z);
    return s !== SURFACE.WATER && s !== SURFACE.OB;
  };
  let i = points.length - 1;
  while (i > 0 && !dry(points[i][1], points[i][3])) i--;
  // walk back along the path
  let need = 2;
  let x = points[i][1], z = points[i][3];
  while (i > 0) {
    const px = points[i - 1][1], pz = points[i - 1][3];
    const seg = Math.hypot(x - px, z - pz);
    if (seg >= need && seg > 0) {
      const f = need / seg;
      const nx = x + (px - x) * f, nz = z + (pz - z) * f;
      if (dry(nx, nz)) { x = nx; z = nz; need = 0; break; }
      // still wet here: keep walking, ask for dry ground again
      x = px; z = pz; need = 0.5; i--;
      continue;
    }
    need -= seg;
    x = px; z = pz; i--;
    if (need <= 0 && dry(x, z)) break;
  }
  if (!dry(x, z)) { x = startPos[0]; z = startPos[2]; }
  return { pos: [x, terrain.heightAt(x, z), z], surface: terrain.surfaceAt(x, z) };
}
