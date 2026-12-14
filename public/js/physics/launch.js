// Owner: ball-physics. Pure. See SPEC.md section 6.
// computeLaunch: from the measured swing, the club and the lie to the ball's launch conditions.
//
// Geometry is the D-plane (Jorgensen, "The physics of golf"; TrackMan's "new ball flight laws"):
// the ball leaves in the plane that holds the face normal and the club path, much closer to
// the face normal, and spins about the axis perpendicular to that plane. So the start direction
// comes mostly from the face (about 85 percent with a driver, 70 to 75 percent with a wedge)
// and the tilt of the spin axis comes from the face-to-path angle against the spin loft.
// Speed and spin use per-club constants fitted to TrackMan's published PGA and LPGA Tour
// averages (club speed, attack angle, ball speed, launch angle, spin). See tools/physics-check.mjs.

import { SURFACE } from '../shared/constants.js';
import { DEG, bearingToDir, dirToBearing, angleDiff, clamp } from '../shared/geom.js';
import { createRng } from '../shared/rng.js';

// smash: ball speed / head speed for a square hit with zero spin loft (falls with spin loft).
// smashExp: how fast ball speed falls with spin loft: smash * cos(spinLoft)^smashExp.
// spinK: rpm per (m/s of head speed * sin(spinLoft)).
// loftBias: dynamic loft at impact minus static loft for a neutral delivery, degrees.
//           Positive for the driver (tee, shaft kick, high on the face), negative for irons
//           (hands ahead of the ball).
export const CLUB_MODEL = {
  DR:   { smash: 1.51,  smashExp: 0.25, spinK: 240, loftBias: 7.5 },
  '3W': { smash: 1.505, smashExp: 0.5,  spinK: 310, loftBias: 1.5 },
  '5W': { smash: 1.49,  smashExp: 0.5,  spinK: 350, loftBias: 0.5 },
  '4H': { smash: 1.48,  smashExp: 0.5,  spinK: 360, loftBias: -1.0 },
  '5I': { smash: 1.45,  smashExp: 0.65, spinK: 385, loftBias: -3.0 },
  '6I': { smash: 1.45,  smashExp: 0.65, spinK: 390, loftBias: -3.5 },
  '7I': { smash: 1.45,  smashExp: 0.65, spinK: 390, loftBias: -4.0 },
  '8I': { smash: 1.45,  smashExp: 0.65, spinK: 395, loftBias: -4.5 },
  '9I': { smash: 1.45,  smashExp: 0.65, spinK: 395, loftBias: -5.0 },
  PW:   { smash: 1.45,  smashExp: 0.65, spinK: 385, loftBias: -5.5 },
  GW:   { smash: 1.45,  smashExp: 0.65, spinK: 375, loftBias: -6.0 },
  SW:   { smash: 1.45,  smashExp: 0.65, spinK: 360, loftBias: -5.5 },
  LW:   { smash: 1.45,  smashExp: 0.65, spinK: 340, loftBias: -3.0 },
};

const DRIVER_OFF_DECK_LOFT = -3.0;   // driver without a tee launches lower
const PUTT_SMASH = 1.7;              // SPEC: ballSpeed = 1.7 x headSpeed
const PUTT_FACE_SHARE = 0.85;        // start line of a putt: 85 percent face, 15 percent path
const MAX_LIE_TILT_DEG = 12;

function modelFor(club) {
  const m = CLUB_MODEL[club.id];
  if (m) return m;
  // unknown club: pick by loft
  if (club.loftDeg < 14) return CLUB_MODEL.DR;
  if (club.loftDeg < 24) return CLUB_MODEL['4H'];
  if (club.loftDeg < 48) return CLUB_MODEL['7I'];
  return CLUB_MODEL.SW;
}

// Share of the spin loft by which the ball launches above the path. Falls with loft because
// the ball slides and rolls up a lofted face for longer. 0.85 at 14 degrees, 0.71 at 42.
export function launchShare(spinLoftDeg) {
  return 0.68 + 0.42 * Math.exp(-spinLoftDeg / 15.5);
}

// How the lie changes the strike. sev 0..1 is how badly the ball sits, from the seed.
function lieEffect(surface, club, rng) {
  const long = clamp((32 - club.loftDeg) / 22, 0, 1);    // 1 for a driver, 0 from a 7 iron down
  switch (surface) {
    case SURFACE.ROUGH:
    case SURFACE.WATER:
    case SURFACE.OB: {
      const sev = rng.next();
      return {
        speed: 1 - (0.04 + 0.10 * sev) * (1 + 0.8 * long),
        spin: 0.75 - 0.30 * sev,
        loft: rng.normal(0.5, 0.8),
        az: rng.normal(0, 1.2),
        axis: rng.normal(0, 2.0),
      };
    }
    case SURFACE.BUNKER: {
      const sev = rng.next();
      return {
        speed: 0.86 - 0.12 * sev - 0.15 * long,
        spin: 0.65 - 0.20 * sev,
        loft: rng.normal(1.5, 1.0),
        az: rng.normal(0, 1.6),
        axis: rng.normal(0, 2.5),
      };
    }
    case SURFACE.WASTE: {
      const sev = rng.next();
      return { speed: 0.97 - 0.03 * sev, spin: 0.9, loft: 0, az: rng.normal(0, 0.5), axis: rng.normal(0, 1.0) };
    }
    default:
      return { speed: 1, spin: 1, loft: 0, az: 0, axis: 0 };   // tee, fairway, fringe, green: clean
  }
}

// Unit vector with elevation el and azimuth az (radians) in a frame (forward, right, up).
function dirIn(el, az) {
  const c = Math.cos(el);
  return [c * Math.cos(az), c * Math.sin(az), Math.sin(el)];   // [forward, right, up]
}

function zeroLaunch(club, isPutt, surface) {
  return { clubId: club.id, isPutt, lie: surface, ballSpeed: 0, smash: 0, launchDeg: 0, azimuthDeg: 0,
    spinRpm: 0, spinAxisDeg: 0, backSpinRpm: 0, sideSpinRpm: 0 };
}

export function computeLaunch(swing, club, lie, { seed = 1 } = {}) {
  const surface = (lie && lie.surface) || SURFACE.FAIRWAY;
  const isPutt = club.id === 'PT' || swing.isPutt === true;
  const headSpeed = swing.headSpeed;
  if (!swing.valid || !(headSpeed > 0)) return zeroLaunch(club, isPutt, surface);

  if (isPutt) {
    const azimuthDeg = PUTT_FACE_SHARE * swing.faceDeg + (1 - PUTT_FACE_SHARE) * swing.pathDeg;
    return { clubId: club.id, isPutt: true, lie: surface, ballSpeed: PUTT_SMASH * headSpeed, smash: PUTT_SMASH,
      launchDeg: 0, azimuthDeg, spinRpm: 0, spinAxisDeg: 0, backSpinRpm: 0, sideSpinRpm: 0 };
  }

  const m = modelFor(club);
  const rng = createRng(seed);
  const fx = lieEffect(surface, club, rng);

  // ---- delivery in the swing frame (forward along the target line, right, up) ----
  let dynLoft = club.loftDeg + m.loftBias + (swing.dynamicLoftDeltaDeg || 0) + fx.loft;
  if (club.id === 'DR' && surface !== SURFACE.TEE) dynLoft += DRIVER_OFF_DECK_LOFT;
  dynLoft = clamp(dynLoft, 2, 75);
  const attack = swing.attackDeg || 0;
  const p = dirIn(attack * DEG, (swing.pathDeg || 0) * DEG);          // club path
  const n = dirIn(dynLoft * DEG, (swing.faceDeg || 0) * DEG);         // face normal
  const dot = clamp(p[0] * n[0] + p[1] * n[1] + p[2] * n[2], -1, 1);
  const sl = Math.acos(dot);                                           // spin loft, 3D
  const slDeg = sl / DEG;

  // launch direction: from the path toward the face normal by launchShare of the spin loft
  let d, axis;
  if (sl < 1e-4) {
    d = n.slice();
    axis = [0, 1, 0];
  } else {
    const share = launchShare(slDeg);
    const sA = Math.sin((1 - share) * sl) / Math.sin(sl);
    const sB = Math.sin(share * sl) / Math.sin(sl);
    d = [sA * p[0] + sB * n[0], sA * p[1] + sB * n[1], sA * p[2] + sB * n[2]];
    // spin axis = p x n, in (forward, right, up) components. This frame is left handed
    // (forward x up = right), so the world cross product has the opposite sign.
    axis = [-(p[1] * n[2] - p[2] * n[1]), -(p[2] * n[0] - p[0] * n[2]), -(p[0] * n[1] - p[1] * n[0])];
    const al = Math.hypot(axis[0], axis[1], axis[2]);
    axis[0] /= al; axis[1] /= al; axis[2] /= al;
  }

  const smash = m.smash * Math.pow(Math.max(Math.cos(sl), 0.05), m.smashExp) * fx.speed;
  const ballSpeed = headSpeed * smash;
  const spinRpm = m.spinK * headSpeed * Math.sin(sl) * fx.spin;

  // ---- to the world: the swing frame sits on the ground under the ball ----
  const aimDeg = (lie && typeof lie.aimDeg === 'number') ? lie.aimDeg : 0;
  const [ax, az] = bearingToDir(aimDeg);
  let N = (lie && lie.normal) || [0, 1, 0];
  const tilt = Math.acos(clamp(N[1], -1, 1)) / DEG;
  if (tilt > MAX_LIE_TILT_DEG) {
    // keep the direction of the slope, limit how steep it is
    const hl = Math.hypot(N[0], N[2]) || 1;
    const s = Math.sin(MAX_LIE_TILT_DEG * DEG), c = Math.cos(MAX_LIE_TILT_DEG * DEG);
    N = [(N[0] / hl) * s, c, (N[2] / hl) * s];
  }
  if (surface === SURFACE.TEE) N = [0, 1, 0];
  const fd = ax * N[0] + az * N[2];
  let F = [ax - fd * N[0], -fd * N[1], az - fd * N[2]];
  const fl = Math.hypot(F[0], F[1], F[2]);
  F = [F[0] / fl, F[1] / fl, F[2] / fl];
  const R = [F[1] * N[2] - F[2] * N[1], F[2] * N[0] - F[0] * N[2], F[0] * N[1] - F[1] * N[0]];   // F x N
  const toWorld = (v) => [
    v[0] * F[0] + v[1] * R[0] + v[2] * N[0],
    v[0] * F[1] + v[1] * R[1] + v[2] * N[1],
    v[0] * F[2] + v[1] * R[2] + v[2] * N[2],
  ];
  const dW = toWorld(d);
  const wW = toWorld(axis);

  const launchDeg = Math.asin(clamp(dW[1], -1, 1)) / DEG;
  let azimuthDeg = angleDiff(dirToBearing(dW[0], dW[2]), aimDeg) + fx.az;
  // spin axis tilt in the ball's own frame: right = heading x up, upD = right x d
  const hl = Math.hypot(dW[0], dW[2]) || 1;
  const hx = dW[0] / hl, hz = dW[2] / hl;
  const rx = -hz, rz = hx;
  const upx = -rz * dW[1], upy = rz * dW[0] - rx * dW[2], upz = rx * dW[1];
  const along = wW[0] * rx + wW[2] * rz;
  const up = wW[0] * upx + wW[1] * upy + wW[2] * upz;
  const spinAxisDeg = clamp(Math.atan2(-up, along) / DEG + fx.axis, -60, 60);
  azimuthDeg = clamp(azimuthDeg, -45, 45);

  return {
    clubId: club.id,
    isPutt: false,
    lie: surface,
    ballSpeed,
    smash: ballSpeed / headSpeed,
    launchDeg: Math.max(launchDeg, 0),
    azimuthDeg,
    spinRpm,
    spinAxisDeg,
    backSpinRpm: spinRpm * Math.cos(spinAxisDeg * DEG),
    sideSpinRpm: spinRpm * Math.sin(spinAxisDeg * DEG),
  };
}
