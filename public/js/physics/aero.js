// Owner: ball-physics. Private helper. Pure.
// Golf ball aerodynamics: drag and lift coefficients, spin decay, wind profile.
//
// Form of the model: Smits and Smith, "A new aerodynamic model of a golf ball in flight",
// Science and Golf II (1994):
//   Cd = CD1 + CD2 * S^n + CD3 * sin(pi * (Re - A1) / A2)
//   Cl = CL1 * S^m      (n = 1, m = 0.4 in the paper)
//   d(omega)/dt = -R1 * omega * V / r
// with S = omega * r / V (spin ratio) and Re the Reynolds number.
// Their constants (0.24, 0.18, 0.06, 0.54, 2e-5, 90000, 200000) are stated for driver
// conditions only (70000 < Re < 210000, 0.08 < S < 0.2) and a 1990s ball. The constants below
// keep the same form and were refitted by search so that TrackMan's published PGA and LPGA Tour
// launch conditions (ball speed, launch angle, spin) reproduce the published carry, peak height
// and landing angle from driver to pitching wedge. tools/physics-check.mjs prints that table.
// The fit makes drag fall with Reynolds number (cd3 < 0), unlike the original, and takes a
// little lift away at the highest Reynolds numbers (clRe).
// Outside the fitted range the lift coefficient is capped (Bearman and Harvey 1976 show lift
// flattening at high spin ratio) and drag rises at low Reynolds number, where the dimples stop
// tripping the boundary layer. Both of those are assumptions, not fitted.

import { BALL_RADIUS } from '../shared/constants.js';

export const AERO = {
  cd1: 0.255,
  cd2: 0.216,
  cdExp: 0.73,
  cd3: -0.083,
  a1: 90000,
  a2: 200000,
  cl1: 0.483,
  clExp: 0.428,
  clMax: 0.40,
  clRe: 0.16,             // share of lift lost between Re 150000 and 220000
  spinDecay: 2e-5,       // R1
  lowReStart: 55000,     // drag rises below this Reynolds number
  lowReSpan: 30000,
  lowReCd: 0.22,         // extra drag when fully sub-critical
  nu: 1.46e-5,           // kinematic viscosity of air, m^2/s, 15 C
};

const out = { cd: 0, cl: 0 };

// speed: air speed of the ball in m/s. spinRatio: omega * r / V using the spin component
// perpendicular to the air velocity. Returns a shared object, read it at once.
export function aeroCoeffs(speed, spinRatio) {
  const re = (speed * 2 * BALL_RADIUS) / AERO.nu;
  const s = spinRatio < 0 ? 0 : spinRatio;
  let arg = (re - AERO.a1) / AERO.a2;
  if (arg > 0.5) arg = 0.5; else if (arg < -0.25) arg = -0.25;
  let cd = AERO.cd1 + AERO.cd2 * Math.pow(s, AERO.cdExp) + AERO.cd3 * Math.sin(Math.PI * arg);
  if (re < AERO.lowReStart) {
    let k = (AERO.lowReStart - re) / AERO.lowReSpan;
    if (k > 1) k = 1;
    cd += AERO.lowReCd * k * k * (3 - 2 * k);
  }
  if (cd > 0.6) cd = 0.6;
  let cl = s > 0 ? AERO.cl1 * Math.pow(s, AERO.clExp) : 0;
  if (cl > AERO.clMax) cl = AERO.clMax;
  if (re > 150000) cl *= 1 - AERO.clRe * Math.min(1, (re - 150000) / 70000);
  out.cd = cd;
  out.cl = cl;
  return out;
}

// Wind speed multiplier at a height above the ground. The hole's wind speed is taken as the
// speed at 10 m. Logarithmic profile over short grass (roughness length 0.03 m).
const Z0 = 0.03;
const LOG_REF = Math.log((10 + Z0) / Z0);
export function windFactor(heightM) {
  if (heightM <= 0) return 0;
  const f = Math.log((heightM + Z0) / Z0) / LOG_REF;
  return f > 1.35 ? 1.35 : f;
}

export const rpmToRad = (rpm) => (rpm * 2 * Math.PI) / 60;
export const radToRpm = (rad) => (rad * 60) / (2 * Math.PI);
