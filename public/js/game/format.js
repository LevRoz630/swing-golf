// Owner: game-ui. Text and number formatting for the HUD. Pure.

import { angleDiff, bearingBetween, groundDist } from '../shared/geom.js';

const num = (v) => (Number.isFinite(v) ? v : 0);

export const fix = (v, d = 0) => num(v).toFixed(d);
export const metres = (v, d = 0) => `${fix(v, d)} m`;
export const speed = (v) => `${fix(v, 1)} m/s`;
export const deg = (v, d = 1) => `${fix(v, d)}°`;

// Signed left/right value. + = right.
export function side(v, d = 1, unit = '°') {
  const a = Math.abs(num(v));
  if (a < 0.5 * 10 ** -d) return `${fix(0, d)}${unit}`;
  return `${a.toFixed(d)}${unit} ${v > 0 ? 'R' : 'L'}`;
}

export function toPar(n) {
  if (!Number.isFinite(n) || n === 0) return 'E';
  return n > 0 ? `+${n}` : `${n}`;
}

const LIE_NAMES = {
  tee: 'Tee', fairway: 'Fairway', fringe: 'Fringe', green: 'Green', rough: 'Rough',
  bunker: 'Bunker', waste: 'Waste area', water: 'Water', ob: 'Out of bounds',
};
export const lieName = (surface) => LIE_NAMES[surface] || 'Rough';

const FLAG_TEXT = {
  gyro_saturated: 'Sensor hit its limit. Speed is an estimate.',
  accel_saturated: 'Acceleration sensor hit its limit.',
  low_rate: 'Low sample rate. Numbers are less exact.',
  gap: 'Some sensor data was lost.',
  no_still_address: 'Address was not still. Aim is less certain.',
  short_backswing: 'Short backswing.',
  off_plane: 'Impact was found by peak speed.',
  face_unknown: 'Swing too fast for the sensor. Face and path were not read. Played straight.',
};
export const flagText = (flag) => FLAG_TEXT[flag] || null;

const REASON_TEXT = {
  too_slow: 'Too slow to count. Swing again.',
  no_address: 'Hold still at address first.',
  no_impact: 'No impact found. Swing again.',
  gap: 'The connection dropped during the swing. Swing again.',
  too_short: 'The swing was too short. Swing again.',
  not_a_swing: 'That was not a swing. Hold still, then swing back and through in one motion.',
};
export const reasonText = (reason) => REASON_TEXT[reason] || 'Swing not read. Swing again.';

// Wind relative to the aim line. relDeg 0 = tailwind, 90 = blowing toward the right.
export function windInfo(wind, aimDeg) {
  const sp = wind ? num(wind.speed) : 0;
  if (sp < 0.5) return { speed: sp, relDeg: 0, word: 'Calm' };
  const rel = angleDiff(wind.dirDeg, aimDeg);
  const a = Math.abs(rel);
  let word;
  if (a <= 30) word = 'Helping';
  else if (a >= 150) word = 'Against';
  else if (rel > 0) word = a < 60 ? 'Helping, left to right' : a > 120 ? 'Against, left to right' : 'Left to right';
  else word = a < 60 ? 'Helping, right to left' : a > 120 ? 'Against, right to left' : 'Right to left';
  return { speed: sp, relDeg: rel, word };
}

// Bearing for a new turn: at the pin when it is in reach, else at the next centerline point.
export function pickAim(pos, hole, reachM) {
  const pin = hole.pin;
  const toPin = bearingBetween(pos, pin);
  const line = hole.centerline;
  if (groundDist(pos, pin) <= reachM || !Array.isArray(line) || line.length < 3) return toPin;
  const px = pos[0];
  const pz = pos.length === 3 ? pos[2] : pos[1];
  let bestI = 0;
  let bestD = Infinity;
  for (let i = 0; i < line.length - 1; i++) {
    const [ax, az] = line[i];
    const [bx, bz] = line[i + 1];
    const ex = bx - ax, ez = bz - az;
    const t = Math.max(0, Math.min(1, ((px - ax) * ex + (pz - az) * ez) / (ex * ex + ez * ez || 1e-9)));
    const d = Math.hypot(px - (ax + t * ex), pz - (az + t * ez));
    if (d < bestD - 1e-9) { bestD = d; bestI = i; }
  }
  let j = bestI + 1;
  while (j < line.length - 1 && groundDist(pos, line[j]) < 60) j++;
  if (j >= line.length - 1) return toPin;
  return bearingBetween(pos, line[j]);
}

// All the numbers of SPEC 10.3 as label and value rows.
export function buildShotNumbers({ result, shot, metrics = null, clubName = '' }) {
  const L = shot.launch;
  const compact = [
    { label: 'Carry', value: metres(shot.carryM) },
    { label: 'Total', value: metres(shot.totalM) },
    { label: 'Head speed', value: speed(result.headSpeed) },
    { label: 'Face to path', value: side(result.faceToPathDeg) },
    { label: 'Offline', value: side(shot.offlineM, 1, ' m') },
  ];
  const putt = !!result.isPutt;
  if (putt) {
    compact[0] = { label: 'Rolled', value: metres(shot.totalM, 1) };
    compact[1] = { label: 'Ball speed', value: speed(L.ballSpeed) };
    compact[2] = { label: 'Head speed', value: `${fix(result.headSpeed, 2)} m/s` };
    compact[4] = { label: 'Offline', value: side(shot.offlineM, 2, ' m') };
  }
  const swing = [
    { label: 'Head speed', value: putt ? `${fix(result.headSpeed, 2)} m/s` : speed(result.headSpeed) },
    { label: 'Face to path', value: side(result.faceToPathDeg) },
    { label: 'Path', value: side(result.pathDeg) },
    { label: 'Face', value: side(result.faceDeg) },
    { label: 'Attack', value: `${result.attackDeg > 0.05 ? '+' : ''}${deg(result.attackDeg)}` },
    { label: 'Tempo', value: `${fix(result.tempoRatio, 1)} : 1` },
  ];
  const ball = [
    { label: 'Ball speed', value: speed(L.ballSpeed) },
    { label: 'Smash', value: fix(L.smash, 2) },
    { label: 'Launch', value: deg(L.launchDeg) },
    { label: 'Spin', value: `${fix(L.spinRpm)} rpm` },
    { label: 'Spin axis', value: side(L.spinAxisDeg) },
    { label: 'Carry', value: metres(shot.carryM, putt ? 1 : 0) },
    { label: 'Total', value: metres(shot.totalM, putt ? 1 : 0) },
    { label: 'Apex', value: metres(shot.apexM, 1) },
    { label: 'Offline', value: side(shot.offlineM, putt ? 2 : 1, ' m') },
    { label: 'Landing', value: deg(shot.landingAngleDeg) },
  ];
  let body = null;
  let bodyNote = null;
  if (metrics && metrics.valid) {
    body = [
      { label: 'Hip turn', value: deg(metrics.hipTurnDeg, 0) },
      { label: 'Shoulder turn', value: deg(metrics.shoulderTurnDeg, 0) },
      { label: 'X-factor', value: deg(metrics.xFactorDeg, 0) },
      { label: 'Hips at impact', value: deg(metrics.hipAtImpactDeg, 0) },
    ];
    // Sway and head move come from the picture. When they could not be measured the rows are left out (not shown as 0 cm).
    const est = metrics.estimated || { sway: true, headMove: true };
    if (est.sway) body.push({ label: 'Sway', value: `${fix(metrics.swayM * 100)} cm` });
    if (est.headMove) body.push({ label: 'Head move', value: `${fix(metrics.headMoveM * 100)} cm` });
    if (metrics.confidence < 0.5) bodyNote = 'Low confidence';
  }
  const flags = ((result.quality && result.quality.flags) || []).map(flagText).filter(Boolean);
  return { clubName, isPutt: putt, compact, swing, ball, body, bodyNote, flags };
}
