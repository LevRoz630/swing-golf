// Owner: camera-phone. Pure helpers, the reference relay and the host adapter. No browser, no server/server.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClockSync } from '../public/js/camera/cam-link.js';
import { VIEW } from '../public/js/camera/cam-protocol.js';
import {
  LM, createPoseSmoother, createFacingLock, rotateForView, checkFraming, createRateMeter, roundFrame,
} from '../public/js/camera/pose-convert.js';
import { checkRelay, checkModules, startReferenceServer } from '../scripts/check-camera-relay.mjs';

const quiet = () => {};

test('camera-phone: clock sync picks the fastest round trip', () => {
  let t = 0;
  const clock = createClockSync({ now: () => t });
  const OFFSET = 1_765_000_000_000;
  // Slow, uneven pings first, then a fast one.
  clock.onPong(100, OFFSET + 100 + 30, 140);   // 30 ms out, 10 ms back
  clock.onPong(200, OFFSET + 200 + 5, 225);    // 5 out, 20 back
  assert.equal(clock.synced, false);
  clock.onPong(300, OFFSET + 300 + 1, 302);    // 1 out, 1 back
  assert.equal(clock.synced, true);
  assert.equal(clock.rttMs, 2);
  assert.equal(clock.offset, OFFSET);
  assert.equal(clock.toLocal(clock.toShared(1234.5)), 1234.5);
  t = 302;
  assert.equal(clock.onPong(400, OFFSET, 399), false, 'negative round trip is ignored');
});

test('camera-phone: smoother adds little lag at swing speed', () => {
  const s = createPoseSmoother();
  const mk = (x) => Array.from({ length: 33 }, () => [x, 1, 0, 1]);
  let out;
  const speed = 10;   // m/s, a hand in the downswing
  for (let i = 0; i <= 30; i++) out = s.apply(mk((speed * i) / 60), (i * 1000) / 60);
  const lagMs = ((speed * 30) / 60 - out[0][0]) / speed * 1000;
  assert.ok(lagMs >= 0 && lagMs < 50, `lag ${lagMs.toFixed(1)} ms`);
  assert.equal(out[0][3], 1);
});

test('camera-phone: down the line view turns into face on figure space', () => {
  const lm = Array.from({ length: 33 }, () => [0, 0, 0, 1]);
  // Right hander seen from behind: faces the camera's right, so the right hip is nearer the camera.
  lm[LM.L_HIP] = [0, 0, -0.15, 1];
  lm[LM.R_HIP] = [0, 0, 0.15, 1];
  const lock = createFacingLock();
  for (let i = 0; i < 60; i++) lock.update(lm, i * 16);
  assert.equal(lock.side, 1);
  const target = Array.from({ length: 33 }, () => [0, 0, -1, 1]);   // the target is away from the camera
  assert.deepEqual(rotateForView(target, VIEW.DOWN_THE_LINE, 1)[0].slice(0, 3).map((v) => v + 0), [1, 0, 0]);
  const r = rotateForView(lm, VIEW.DOWN_THE_LINE, 1);
  assert.ok(r[LM.L_HIP][0] > r[LM.R_HIP][0], 'facing +Z puts the left hip on the camera right');
  // Left hander: mirrored facing, target must come out at -X.
  lm[LM.L_HIP] = [0, 0, 0.15, 1];
  lm[LM.R_HIP] = [0, 0, -0.15, 1];
  for (let i = 60; i < 400; i++) lock.update(lm, i * 16);
  assert.equal(lock.side, -1);
  assert.deepEqual(rotateForView(target, VIEW.DOWN_THE_LINE, -1)[0].slice(0, 3).map((v) => v + 0), [-1, 0, 0]);
  assert.equal(rotateForView(lm, VIEW.FACE_ON, 1), lm);
});

test('camera-phone: framing check', () => {
  const lm = Array.from({ length: 33 }, () => [0, 0, 0, 0.9]);
  const img = Array.from({ length: 33 }, (_, i) => [0.5, 0.3 + i * 0.015]);
  img[LM.NOSE] = [0.5, 0.25];
  for (const i of [LM.L_ANKLE, LM.R_ANKLE, LM.L_FOOT, LM.R_FOOT]) img[i] = [0.5, 0.9];
  assert.equal(checkFraming(img, lm).state, 'ok');
  const cut = img.map((p) => [...p]);
  cut[LM.L_FOOT] = [0.5, 1.02];
  assert.match(checkFraming(cut, lm).message, /Feet/);
  assert.equal(checkFraming(null, null).state, 'none');
});

test('camera-phone: rate meter and rounding', () => {
  const m = createRateMeter(2000);
  for (let i = 0; i < 120; i++) m.tick((i * 1000) / 60);
  assert.ok(Math.abs(m.fps - 60) < 0.5);
  const f = roundFrame({ t: 5.123456, lm: [[0.123456, 1, 2, 0.987]], img: [[0.33333333, 0.5]] });
  assert.deepEqual(f, { t: 5.123456, lm: [[0.1235, 1, 2, 0.99]], img: [[0.3333, 0.5]] });
});

test('camera-phone: reference relay, camera link and host adapter end to end', async () => {
  const ref = await startReferenceServer();
  try {
    await checkRelay({ wsUrl: ref.wsUrl, code: null, log: quiet });
    await checkModules({ wsUrl: ref.wsUrl, code: ref.code, log: quiet });
  } finally {
    await ref.close();
  }
});
