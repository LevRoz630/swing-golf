// Owner: swing-analysis. Private helper. Pure.
// Thresholds for the two regimes. A putt is slow and small, so it gets its own
// finer thresholds. Shared by analyze.js and detector.js so they agree.

import { REF_RADIUS_M, PUTT_RADIUS_M } from '../shared/constants.js';

export function regimeFor(clubId) {
  const isPutt = clubId === 'PT';
  return isPutt
    ? {
        isPutt: true,
        radius: PUTT_RADIUS_M,
        minOmega: 0.25,        // rad/s at impact for a valid putt (SPEC 5.3)
        stillThr: 0.10,        // rad/s. Under this the phone counts as still
        moveThr: 0.14,         // rad/s. Over this the phone counts as moving
        startThr: 0.06,        // rad/s. Start of the stroke is searched at this level
        smooth: 2,             // half width of the moving average, in samples
        stillHalf: 4,          // half width of the vector average used by the still tests
        minBackArc: 0.005,     // rad. Less backswing than this is not a stroke
        shortBackArc: 0.02,    // rad. Less than this sets short_backswing
        fitHalfMs: 100,         // half window of the least squares fit of the rate at impact
      }
    : {
        isPutt: false,
        radius: REF_RADIUS_M,
        minOmega: 3,           // rad/s at impact for a valid full swing (SPEC 5.3)
        stillThr: 0.30,
        moveThr: 0.50,
        startThr: 0.25,
        smooth: 1,
        stillHalf: 1,
        minBackArc: 0.05,
        shortBackArc: 0.35,
        fitHalfMs: 0,          // 0 = use the interpolated rate
      };
}

// Closest pass of the shaft to its address direction must be inside this angle
// to count as the impact. Outside it the peak rate is used and off_plane is set.
export const PASS_MAX_RAD = 35 * Math.PI / 180;
// With the peak rate fallback the shaft must still be within this of address.
export const OFF_PLANE_MAX_RAD = 90 * Math.PI / 180;
