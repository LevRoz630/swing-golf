// Reference objects for the data contracts in SPEC.md. Owner: architect. Frozen. Pure.
// Use these in tests and as defaults so every module agrees on field names.

import { REF_DRIVER_SPEED } from './constants.js';
import { getClub } from './clubs.js';

export const DEFAULT_CALIBRATION = Object.freeze({
  v: 1,
  speedScale: 1,     // multiplies raw head speed for full swings
  handed: null,      // 'R' | 'L' | null (not yet known)
  swings: 0,         // number of practice swings used
  updatedAt: null,   // ISO string
});

export const QUALITY_FLAGS = Object.freeze([
  'gyro_saturated',   // rotation rate hit the sensor limit near impact, speed was extrapolated
  'accel_saturated',
  'low_rate',         // sample rate under 50 Hz
  'gap',              // missing batch or a hole over 60 ms in the samples
  'no_still_address', // address was not clearly still, target line is less certain
  'short_backswing',
  'off_plane',        // impact found by peak speed, not by return to the address position
  'face_unknown',     // the sensor limit hid too much of the downswing. Face and path are set to 0
]);

// A complete valid SwingResult for a square reference swing with the given club.
// Pass overrides to change fields. faceToPathDeg is recomputed unless you override it.
export function makeSwingResult(overrides = {}) {
  const clubId = overrides.clubId || 'DR';
  const club = getClub(clubId);
  const isPutt = clubId === 'PT';
  const raw = isPutt ? 1.5 : REF_DRIVER_SPEED;
  const base = {
    valid: true,
    reason: null,
    clubId,
    isPutt,
    handed: 'R',
    headSpeed: isPutt ? 1.5 : club.refHeadSpeed,
    rawHeadSpeed: raw,
    omegaImpact: isPutt ? 1.5 : REF_DRIVER_SPEED / 1.35,
    faceDeg: 0,
    pathDeg: 0,
    faceToPathDeg: 0,
    attackDeg: 0,
    dynamicLoftDeltaDeg: 0,
    tempoRatio: isPutt ? 2 : 3,
    backswingMs: isPutt ? 600 : 750,
    downswingMs: isPutt ? 300 : 250,
    addressT: 0,
    startT: 1000,
    topT: isPutt ? 1600 : 1750,
    impactT: isPutt ? 1900 : 2000,
    endT: isPutt ? 2400 : 2500,
    quality: { score: 1, flags: [], sampleRateHz: 60, saturatedMs: 0 },
    trace: null,
  };
  const out = { ...base, ...overrides };
  if (overrides.quality) out.quality = { ...base.quality, ...overrides.quality };
  if (!('faceToPathDeg' in overrides)) out.faceToPathDeg = out.faceDeg - out.pathDeg;
  return out;
}

// An invalid SwingResult with a reason. reason is one of:
// 'too_slow' | 'no_address' | 'no_impact' | 'gap' | 'too_short' | 'not_a_swing'
export function invalidSwingResult(reason, clubId = 'DR') {
  return makeSwingResult({ clubId, valid: false, reason, headSpeed: 0, rawHeadSpeed: 0, omegaImpact: 0,
    quality: { score: 0, flags: [], sampleRateHz: 0, saturatedMs: 0 } });
}
