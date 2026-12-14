// Owner: swing-analysis. Pure.
// Calibration from practice swings (SPEC 5.5). Three valid full swings with the driver
// set the scale so that the fastest of them gives a 40 m/s driver.

import { REF_DRIVER_SPEED } from '../shared/constants.js';
import { DEFAULT_CALIBRATION } from '../shared/contracts.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function computeCalibration(results) {
  const good = (Array.isArray(results) ? results : []).filter((r) =>
    r && r.valid && !r.isPutt && Number.isFinite(r.rawHeadSpeed) && r.rawHeadSpeed > 0);
  if (good.length === 0) return { ...DEFAULT_CALIBRATION };
  // The fastest swing sets the scale, not the median, so easing off in two of the three
  // practice swings does not buy extra distance later.
  const best = Math.max(...good.map((r) => r.rawHeadSpeed));
  const right = good.filter((r) => r.handed === 'R').length;
  const left = good.length - right;
  return {
    v: 1,
    speedScale: Math.round(clamp(REF_DRIVER_SPEED / best, 0.5, 5.0) * 1000) / 1000,
    handed: right === left ? good[good.length - 1].handed : (right > left ? 'R' : 'L'),
    swings: good.length,
    updatedAt: new Date().toISOString(),
  };
}
