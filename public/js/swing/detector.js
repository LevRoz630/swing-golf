// Owner: swing-analysis. Pure.
// Streaming swing detector (SPEC 5.4). Feed it sample batches as they arrive.
//
// idle     -> address   after 500 ms still with the top edge pointing down
// address  -> swinging  when the phone starts to move
// swinging -> idle      with a 'swing' event once the rate has peaked and died away and
//                       analyzeSwing accepts it, or when the motion ends (invalid swing
//                       or 'address_lost' when it was only a small movement)
//
// The backswing has its own rate peak. The detector cannot tell it from the real one by
// size alone, so it asks analyzeSwing: a backswing alone has no top and is not valid, and
// the detector keeps listening. The follow-through does not have to finish before the
// swing is reported (about 120 to 300 ms after impact is enough).

import { G } from '../shared/constants.js';
import { DEFAULT_CALIBRATION, invalidSwingResult } from '../shared/contracts.js';
import { S } from '../shared/protocol.js';
import { analyzeSwing } from './analyze.js';
import { regimeFor } from './regime.js';

const ADDRESS_STILL_MS = 500;
const BUFFER_MS = 8000;
const PRE_ROLL_MS = 1500;        // address samples kept in front of the swing
const MOTION_END_MS = 400;       // still this long after moving = the motion is over
const MOTION_MAX_MS = 5000;
const STREAM_HOLE_MS = 120;      // time jump between samples treated as a gap
const CLOCK_RESTART_MS = 1000;   // time going back this far = the phone page reloaded, a new stream
const STILL_AVG_MS = 150;        // the still and move tests use the mean rate over this long

export function createSwingDetector({ clubId = 'DR', calibration = DEFAULT_CALIBRATION } = {}) {
  let club = clubId;
  let cal = calibration || DEFAULT_CALIBRATION;
  let reg = regimeFor(club);
  let buf = [];
  let state = 'idle';
  let stillStartT = null;      // start of the current still stretch (idle and address)
  let moveCount = 0;
  let notDownCount = 0;
  let moveStartT = 0;
  let peak = 0, peakT = 0, overallPeak = 0;
  let quietStartT = null;
  // Last STILL_AVG_MS of rate vectors. The mean vector is what the still and move tests look
  // at: sensor noise and hand tremor average out, a real movement does not.
  let win = [];
  let sum = [0, 0, 0];
  // What the last sample looked like to the still and grip tests. For on-screen hints.
  let diag = { n: 0, state: 'idle', down: false, still: false, avg: 0, ay: 0, aMag: 0, gyro: false, a: [0, 0, 0], w: [0, 0, 0] };

  function meanRate(s) {
    const t = s[S.T];
    win.push(s);
    sum[0] += s[S.WX]; sum[1] += s[S.WY]; sum[2] += s[S.WZ];
    while (win.length > 1 && t - win[0][S.T] > STILL_AVG_MS) {
      const o = win.shift();
      sum[0] -= o[S.WX]; sum[1] -= o[S.WY]; sum[2] -= o[S.WZ];
    }
    return Math.hypot(sum[0], sum[1], sum[2]) / win.length;
  }

  function clearStream() { buf = []; win = []; sum = [0, 0, 0]; }

  function toIdle() {
    state = 'idle';
    stillStartT = null;
    moveCount = 0;
    notDownCount = 0;
    quietStartT = null;
    peak = 0; overallPeak = 0;
  }

  function swingSamples() {
    const from = Math.max(stillStartT ?? -Infinity, moveStartT - PRE_ROLL_MS);
    let i = 0;
    while (i < buf.length && buf[i][S.T] < from) i++;
    return buf.slice(i);
  }

  function onGap(events) {
    if (state === 'swinging') {
      const r = invalidSwingResult('gap', club);
      r.quality.flags = ['gap'];
      events.push({ type: 'swing', result: r, samples: swingSamples() });
      toIdle();
    } else if (state === 'idle') {
      stillStartT = null;
    }
    // In 'address' a gap is harmless when the phone is still on both sides of it. If the
    // swing began inside the gap, analyzeSwing sees the hole and answers 'gap'.
  }

  function step(s, events) {
    if (!s || s.length < 7) return;
    for (let k = 0; k < 7; k++) if (!Number.isFinite(s[k])) return;
    const t = s[S.T];
    if (buf.length) {
      const last = buf[buf.length - 1][S.T];
      if (last - t > CLOCK_RESTART_MS) {
        // The phone page reloaded and its clock began again near zero. Without this every
        // sample would be dropped until the new clock passed the old one.
        onGap(events);
        clearStream();
        toIdle();
      } else if (t <= last) return;
      else if (t - last > STREAM_HOLE_MS) { onGap(events); win = []; sum = [0, 0, 0]; }
    }
    buf.push(s);
    if (buf.length > 64 && t - buf[0][S.T] > BUFFER_MS + 500) {
      let i = 0;
      while (t - buf[i][S.T] > BUFFER_MS) i++;
      buf = buf.slice(i);
    }

    const wp = Math.hypot(s[S.WX], s[S.WZ]);
    const aMag = Math.hypot(s[S.AX], s[S.AY], s[S.AZ]);
    const down = aMag > 3 && s[S.AY] / aMag < -0.5;
    const avg = meanRate(s);
    const still = avg < reg.stillThr && Math.abs(aMag - G) < 2;
    diag = { n: diag.n + 1, state, down, still, avg, ay: s[S.AY], aMag, gyro: diag.gyro || s[S.WX] !== 0 || s[S.WY] !== 0 || s[S.WZ] !== 0, a: [s[S.AX], s[S.AY], s[S.AZ]], w: [s[S.WX], s[S.WY], s[S.WZ]] };

    if (state === 'idle') {
      if (still && down) {
        if (stillStartT == null) stillStartT = t;
        else if (t - stillStartT >= ADDRESS_STILL_MS) {
          state = 'address';
          moveCount = 0; notDownCount = 0;
          events.push({ type: 'address', t });
        }
      } else {
        stillStartT = null;
      }
      return;
    }

    if (state === 'address') {
      moveCount = avg > reg.moveThr ? moveCount + 1 : 0;
      notDownCount = down ? 0 : notDownCount + 1;
      if (moveCount >= 2) {
        state = 'swinging';
        moveStartT = t;
        peak = wp; peakT = t; overallPeak = wp;
        quietStartT = null;
      } else if (notDownCount >= 6) {
        events.push({ type: 'address_lost', t });
        toIdle();
      }
      return;
    }

    // swinging
    if (wp > peak) { peak = wp; peakT = t; }
    if (wp > overallPeak) overallPeak = wp;
    if (avg < reg.stillThr) { if (quietStartT == null) quietStartT = t; } else quietStartT = null;

    const attempt = 0.5 * reg.minOmega;
    const sincePeak = t - peakT;
    if (peak >= attempt && ((sincePeak >= 120 && wp < 0.25 * peak) || sincePeak >= 300)) {
      const samples = swingSamples();
      const result = analyzeSwing(samples, { clubId: club, calibration: cal });
      // An impact well under the fastest rate seen so far is not the impact: it is a wobble
      // in the backswing that the analysis took for a small stroke. Keep listening.
      // A swing that reads too slow is reported when the motion has ended, not here.
      if (result.valid && result.omegaImpact >= 0.7 * overallPeak && !result.quality.flags.includes('off_plane')) {
        events.push({ type: 'swing', result, samples });
        toIdle();
        return;
      }
      peak = 0; peakT = t;       // probably the backswing. Wait for the next peak
    }
    const ended = quietStartT != null && t - quietStartT >= MOTION_END_MS;
    if (ended || t - moveStartT > MOTION_MAX_MS) {
      const samples = swingSamples();
      const result = analyzeSwing(samples, { clubId: club, calibration: cal });
      if (result.valid || overallPeak >= attempt) events.push({ type: 'swing', result, samples });
      else events.push({ type: 'address_lost', t });
      toIdle();
    }
  }

  return {
    push(samples, { gap = false } = {}) {
      const events = [];
      if (gap) onGap(events);
      if (Array.isArray(samples)) for (const s of samples) step(s, events);
      return events;
    },
    setClub(id) { club = id; reg = regimeFor(club); },
    setCalibration(c) { cal = c || DEFAULT_CALIBRATION; },
    reset() { clearStream(); toIdle(); },
    get state() { return state; },
    get diag() { return { ...diag, state }; },
  };
}
