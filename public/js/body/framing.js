// Owner: body-capture. Private helper (re-exported by capture.js). Pure.
// Setup text for the camera and a live check that the whole body is in the picture.

import { LM } from './landmarks.js';

// The line the host page shows next to the camera preview (SPEC section 9).
export const SETUP_TEXT = 'Stand 2.5 to 3 m from the laptop. Face the screen. Your whole body must be in view.';

// Extra short tips for the lobby.
export const SETUP_TIPS = Object.freeze([
  'Put the laptop on a table so the camera sees your feet.',
  'Leave room above your head for your hands at the top of the swing.',
  'Light the room from in front of you, not from behind.',
  'Only the player who swings should be in the picture.',
]);

const SEEN = 0.5;
const MSG = Object.freeze({
  no_frame: 'Camera is starting.',
  no_person: 'No one in view. Stand in front of the camera.',
  feet_cut: 'Step back. Your feet are out of view.',
  head_cut: 'Step back. Your head is out of view.',
  too_close: 'Step back a little. Leave room above your head.',
  too_far: 'Step closer.',
  off_centre: 'Move to the middle of the picture.',
  side_on: 'Face the screen.',
  ok: 'Good. Stay there.',
});

const result = (code, extra = {}) => ({ ok: code === 'ok', code, message: MSG[code], ...extra });

// frame: PoseFrame | null. nowMs and frame.t in host ms: a frame older than staleMs counts as nobody in view.
// → { ok, code, message, heightFraction?, centreX? }
export function checkFraming(frame, { nowMs = null, staleMs = 700 } = {}) {
  if (!frame) return result('no_frame');
  if (nowMs !== null && nowMs - frame.t > staleMs) return result('no_person');
  const { lm, img } = frame;
  if (!img) return result('ok');           // no picture coordinates (synthetic source): nothing to check
  const seen = (i) => lm[i][3] >= SEEN;
  const inside = (i) => img[i][0] > 0.02 && img[i][0] < 0.98 && img[i][1] > 0.02 && img[i][1] < 0.98;
  const torso = [LM.L_SHOULDER, LM.R_SHOULDER, LM.L_HIP, LM.R_HIP];
  if (!torso.every(seen)) return result('no_person');

  const feet = [LM.L_ANKLE, LM.R_ANKLE];
  if (!feet.every((i) => seen(i) && inside(i)) || ![LM.L_KNEE, LM.R_KNEE].every(seen)) return result('feet_cut');
  if (!seen(LM.NOSE) || !inside(LM.NOSE)) return result('head_cut');

  const headY = img[LM.NOSE][1];
  const feetY = Math.max(img[LM.L_ANKLE][1], img[LM.R_ANKLE][1]);
  const heightFraction = feetY - headY;                 // nose to ankles, as a share of the picture height
  const centreX = (img[LM.L_HIP][0] + img[LM.R_HIP][0]) / 2;
  const extra = { heightFraction, centreX };
  if (heightFraction > 0.74 || headY < 0.14) return result('too_close', extra);   // hands go above the head in the swing
  if (heightFraction < 0.38) return result('too_far', extra);
  if (centreX < 0.3 || centreX > 0.7) return result('off_centre', extra);

  // Facing the camera: the shoulders look wide next to the torso height. Side on they look narrow.
  const shoulderW = Math.hypot(lm[LM.L_SHOULDER][0] - lm[LM.R_SHOULDER][0], lm[LM.L_SHOULDER][1] - lm[LM.R_SHOULDER][1]);
  const shoulderFull = Math.hypot(shoulderW, lm[LM.L_SHOULDER][2] - lm[LM.R_SHOULDER][2]);
  if (shoulderFull > 0.05 && shoulderW / shoulderFull < 0.7) return result('side_on', extra);
  return result('ok', extra);
}
