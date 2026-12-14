// Owner: game-ui. Rules, formatting, and the whole game flow with no phones, no camera and no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createRound, startHole, nextToPlay, applyShot, holeFinished, scorecard, winner, scoreName } from '../public/js/game/rules.js';
import { side, windInfo, pickAim, buildShotNumbers, reasonText, flagText, toPar } from '../public/js/game/format.js';
import { createGame } from '../public/js/game/game.js';
import { createCameras } from '../public/js/game/cameras.js';
import { createAudio } from '../public/js/game/audio.js';
import { createLocalLink } from '../public/js/game/local-link.js';
import { createDebugInput } from '../public/js/game/debug-input.js';
import { makeSwingResult, invalidSwingResult, QUALITY_FLAGS } from '../public/js/shared/contracts.js';
import { bearingToDir, groundDist } from '../public/js/shared/geom.js';
import { MAX_STROKES_PER_HOLE } from '../public/js/shared/constants.js';
import { TIMING } from '../public/js/shared/protocol.js';

// ---------- fixtures ----------

function mkHole(number, par = 4, length = 300) {
  return { number, name: `Test ${number}`, par, lengthM: length, bounds: { minX: -60, maxX: 60, minZ: -length - 40, maxZ: 40 },
    tees: [{ id: 'main', pos: [0, 0] }], pin: [0, -length], centerline: [[0, 0], [0, -length]], wind: { speed: 3, dirDeg: 90 },
    teeBox: [], fairway: [], green: { polygon: [], center: [0, -length], tilt: { dirDeg: 0, percent: 1 }, undulations: [] },
    bunkers: [], water: [], waste: [], ob: [], obstacles: [], elevation: {} };
}
const mkCourse = (n = 2) => ({ id: 'testcourse', name: 'Test Course', setting: 'links', description: '', par: 4 * n, lengthM: 300 * n,
  stimp: 9, firmness: 0.5, theme: {}, holes: Array.from({ length: n }, (_, i) => mkHole(i + 1)) });

function mkTerrain(course, hole) {
  return { course, hole, bounds: hole.bounds, obstacles: [],
    heightAt: () => 0, normalAt: () => [0, 1, 0], waterLevelAt: () => null,
    surfaceAt: (x, z) => (groundDist([x, z], hole.pin) < 12 ? 'green' : groundDist([x, z], hole.tees[0].pos) < 3 ? 'tee' : 'fairway') };
}

// A shot that travels dist along the aim (or to an exact spot), with a chosen outcome.
function mkShot(start, { dist = 100, outcome = 'in_play', to = null, timeS = 0.5 } = {}) {
  const [dx, dz] = bearingToDir(start.aimDeg);
  const end = to || [start.pos[0] + dx * dist, 0, start.pos[2] + dz * dist];
  const n = Math.round(timeS * 60);
  const points = [];
  for (let i = 0; i <= n; i++) {
    const k = i / n;
    points.push([i / 60, start.pos[0] + (end[0] - start.pos[0]) * k, Math.sin(k * Math.PI) * 5, start.pos[2] + (end[2] - start.pos[2]) * k]);
  }
  const launch = { clubId: 'DR', isPutt: false, lie: 'fairway', ballSpeed: 58, smash: 1.45, launchDeg: 12, azimuthDeg: 0, spinRpm: 2600,
    spinAxisDeg: 0, backSpinRpm: 2600, sideSpinRpm: 0 };
  const holed = outcome === 'holed';
  const penal = outcome === 'water' || outcome === 'ob';
  const dropped = [end[0] - dx * 2, 0, end[2] - dz * 2];
  return { launch, start, points, events: [], carryM: dist * 0.9, totalM: groundDist(start.pos, end), apexM: 5, flightTimeS: timeS * 0.8,
    totalTimeS: timeS, carryOfflineM: 0, offlineM: 0, landingAngleDeg: 40, bounces: 1, outcome, holed,
    final: { pos: end, surface: outcome === 'water' ? 'water' : 'fairway' }, penaltyStrokes: penal ? 1 : 0,
    next: holed ? null : outcome === 'ob' ? { pos: start.pos.slice(), surface: 'fairway' } : outcome === 'water' ? { pos: dropped, surface: 'rough' } : { pos: end, surface: 'fairway' } };
}

function recorder(extra = {}) {
  const calls = [];
  const last = {};
  const obj = new Proxy(extra, { get: (t, k) => {
    if (k in t) return t[k];
    if (k === 'calls') return calls;
    if (k === 'last') return last;
    if (typeof k !== 'string') return undefined;
    return (...a) => { calls.push([k, a]); last[k] = a; };
  }, set: (t, k, v) => { t[k] = v; return true; } });
  return obj;
}

function harness({ holes = 2, debug = true, capture = null, createFigure = null } = {}) {
  const clock = { t: 1000 };
  const course = mkCourse(holes);
  const link = createLocalLink();
  const camera = { position: { set(x, y, z) { this.x = x; this.y = y; this.z = z; } }, lookAt() {}, clone() { return { ...camera, aspect: 1, updateProjectionMatrix() {} }; } };
  const world = recorder({ camera, scene: { add() {} }, loadHole: async () => {} });
  const ui = recorder({ handlers: {}, insetRect: () => ({ x: 0, y: 0, w: 300, h: 300 }) });
  const script = [];   // queued shot options for simulateShot
  const api = {
    createSwingDetector: ({ clubId }) => ({ state: 'idle', reset() {}, setClub() {}, setCalibration() {},
      push(samples) {
        const out = [];
        for (const s of samples) {
          if (s && s.ev === 'swing') out.push({ type: 'swing', result: s.result || makeSwingResult({ clubId }), samples: [[0, 0, 0, 9.81, 0, 0, 0]] });
          else if (s && s.ev) out.push({ type: s.ev, t: 0 });
        }
        return out;
      } }),
    computeCalibration: (results) => ({ v: 1, speedScale: 40 / results[1].rawHeadSpeed, handed: 'R', swings: results.length, updatedAt: null }),
    computeLaunch: (swing, club) => ({ clubId: club.id, isPutt: club.id === 'PT' }),
    simulateShot: (launch, start) => mkShot(start, script.shift() || {}),
    listCourses: () => [{ id: 'testcourse', name: 'Test Course', setting: 'links', description: '', par: 8, lengthM: 600, holes: 9 }],
    getCourse: () => course,
    getRange: () => ({ course: { ...course, id: 'range', name: 'Range' }, hole: { ...mkHole(1, 0, 250), pin: [0, -50], targets: [] } }),
    createTerrain: mkTerrain,
    computeBodyMetrics: () => ({ valid: true, reason: null, hipTurnDeg: 40, shoulderTurnDeg: 85, xFactorDeg: 45, hipAtImpactDeg: -30,
      shoulderAtImpactDeg: -10, spineTiltDeg: 30, swayM: 0.04, headMoveM: 0.05, confidence: 0.4, frames: 40, series: { t: [], hipDeg: [], shoulderDeg: [] } }),
  };
  const game = createGame({ link, world, capture, ui, audio: createAudio(), cameras: createCameras(camera), api, debug, createFigure, now: () => clock.t });
  const input = createDebugInput({ link, game, capture, debug, now: () => clock.t });
  const advance = (seconds) => { for (let i = 0; i < Math.ceil(seconds * 60); i++) { clock.t += 1000 / 60; input.update(); game.frame(1 / 60); } };
  const phone = (seat) => { for (let i = link.sent.length - 1; i >= 0; i--) if (link.sent[i].seat === seat && link.sent[i].msg.type === 'state') return link.sent[i].msg; return null; };
  let n = 0;
  const press = (seat, id, value = null) => link.injectLocal({ type: 'button', seat, playerId: link.seats[seat - 1].playerId, id, value, n: ++n });
  const feed = (seat, ...evs) => link.injectLocal({ type: 'samples', seat, playerId: 'x', seq: 0, tSend: clock.t, rateHz: 60, s: evs, gap: false });
  // One full stroke for the seat whose turn it is.
  const play = (seat, shot, result) => { script.push(shot); press(seat, 'ready'); feed(seat, { ev: 'address' }, { ev: 'swing', result }); advance(shot.timeS ?? 0.5); advance(0.1); };
  const settle = () => new Promise((r) => setImmediate(r));
  return { clock, course, link, world, ui, api, game, input, advance, phone, press, feed, play, script, settle };
}

async function startedRound(opts) {
  const h = harness(opts);
  await h.link.connect();
  h.input.fillSeats();
  await h.game.start();
  await h.game.startRound('testcourse');
  h.advance(7);   // hole flyover
  return h;
}

// ---------- rules ----------

const P = [{ seat: 1, playerId: 'a', name: 'Ann' }, { seat: 2, playerId: 'b', name: 'Bo' }];
const at = (x, z) => ({ pos: [x, 0, z], aimDeg: 0 });

test('rules: seat 1 then seat 2 on the first tee, then the ball farther from the pin', () => {
  const st = createRound(mkCourse(2), P);
  startHole(st, 0);
  assert.equal(nextToPlay(st), 1);
  applyShot(st, 1, mkShot(at(0, 0), { dist: 220 }));
  assert.equal(nextToPlay(st), 2, 'seat 2 tees off before seat 1 plays again');
  applyShot(st, 2, mkShot(at(0, 0), { dist: 180 }));
  assert.equal(nextToPlay(st), 2, 'seat 2 is farther from the pin');
  applyShot(st, 2, mkShot(at(0, -180), { dist: 110 }));
  assert.equal(nextToPlay(st), 1);
});

test('rules: a holed player waits and the hole ends when both are done', () => {
  const st = createRound(mkCourse(2), P);
  startHole(st, 0);
  applyShot(st, 1, mkShot(at(0, 0), { outcome: 'holed', to: [0, 0, -300] }));
  assert.equal(nextToPlay(st), 2);
  applyShot(st, 2, mkShot(at(0, 0), { dist: 100 }));
  assert.equal(nextToPlay(st), 2);
  assert.equal(holeFinished(st), false);
  const out = applyShot(st, 2, mkShot(at(0, -100), { outcome: 'holed', to: [0, 0, -300] }));
  assert.deepEqual({ strokes: out.strokes, holed: out.holed, nextPos: out.nextPos }, { strokes: 2, holed: true, nextPos: null });
  assert.equal(holeFinished(st), true);
  assert.equal(nextToPlay(st), null);
  assert.deepEqual(st.scores, { 1: [1], 2: [2] });
});

test('rules: water adds one stroke and play goes on from the drop; out of bounds replays from the same place', () => {
  const st = createRound(mkCourse(1), P);
  startHole(st, 0);
  const wet = applyShot(st, 1, mkShot(at(0, 0), { dist: 150, outcome: 'water' }));
  assert.equal(wet.strokes, 2);
  assert.equal(wet.penalty, 1);
  assert.deepEqual(wet.nextPos, [0, 0, -148]);
  assert.deepEqual(st.balls[1].pos, [0, 0, -148]);
  const ob = applyShot(st, 2, mkShot(at(0, 0), { dist: 200, outcome: 'ob' }));
  assert.equal(ob.strokes, 2);
  assert.deepEqual(ob.nextPos, [0, 0, 0]);
  assert.equal(nextToPlay(st), 2, 'the out of bounds ball is farther and still on the tee');
});

test('rules: the ball is picked up at the stroke limit with a score of 10', () => {
  const st = createRound(mkCourse(1), P);
  startHole(st, 0);
  let out;
  for (let i = 0; i < 4; i++) out = applyShot(st, 1, mkShot(at(0, 0), { dist: 10, outcome: 'ob' }));
  assert.equal(out.strokes, 8);
  assert.equal(out.pickedUp, false);
  out = applyShot(st, 1, mkShot(at(0, 0), { dist: 10, outcome: 'ob' }));
  assert.equal(out.pickedUp, true);
  assert.equal(out.strokes, MAX_STROKES_PER_HOLE);
  assert.equal(st.scores[1][0], 10);
  assert.equal(nextToPlay(st), 2);
  const st2 = createRound(mkCourse(1), P);
  startHole(st2, 0);
  for (let i = 0; i < 9; i++) applyShot(st2, 1, mkShot(at(0, 0), { dist: 1 }));
  assert.equal(st2.balls[1].pickedUp, false);
  assert.equal(applyShot(st2, 1, mkShot(at(0, 0), { dist: 1 })).pickedUp, true);
});

test('rules: next tee order, scorecard, leader and winner', () => {
  const st = createRound(mkCourse(3), P);
  const finish = (seat, strokes) => { for (let i = 1; i < strokes; i++) applyShot(st, seat, mkShot(at(0, 0), { dist: 1 })); applyShot(st, seat, mkShot(at(0, 0), { outcome: 'holed' })); };
  startHole(st, 0);
  finish(1, 5); finish(2, 4);
  startHole(st, 1);
  assert.deepEqual(st.order, [2, 1], 'the lower score goes first');
  finish(1, 4); finish(2, 4);
  startHole(st, 2);
  assert.deepEqual(st.order, [2, 1], 'a tie keeps the previous order');
  let card = scorecard(st);
  assert.equal(card.leader, 2);
  assert.deepEqual(card.players.map((p) => [p.total, p.toPar, p.holes.length]), [[9, 1, 2], [8, 0, 2]]);
  assert.deepEqual(card.pars, [4, 4, 4]);
  assert.equal(winner(st), null, 'no winner before the round ends');
  finish(1, 3); finish(2, 4);
  assert.equal(st.finished, true);
  card = scorecard(st);
  assert.equal(card.leader, null);
  assert.equal(winner(st), null, 'equal totals is a tie');
  assert.equal(scoreName(3, 4), 'Birdie');
  assert.equal(scoreName(1, 3), 'Hole in one');
});

// ---------- formatting ----------

test('format: sides, wind words, aim choice and the full number panel', () => {
  assert.equal(side(2.14), '2.1° R');
  assert.equal(side(-3), '3.0° L');
  assert.equal(side(0.01), '0.0°');
  assert.equal(toPar(0), 'E');
  assert.equal(toPar(3), '+3');
  assert.equal(windInfo({ speed: 6, dirDeg: 0 }, 0).word, 'Helping');
  assert.equal(windInfo({ speed: 6, dirDeg: 180 }, 0).word, 'Against');
  assert.equal(windInfo({ speed: 6, dirDeg: 90 }, 0).word, 'Left to right');
  assert.equal(windInfo({ speed: 6, dirDeg: 270 }, 0).word, 'Right to left');
  assert.equal(windInfo({ speed: 0.2, dirDeg: 0 }, 0).word, 'Calm');
  const dogleg = { pin: [150, -330], centerline: [[0, 0], [0, -230], [150, -330]] };
  assert.equal(pickAim([0, 0, 0], dogleg, 225), 0, 'aims at the corner when the pin is out of reach');
  assert.ok(Math.abs(pickAim([0, 0, -230], dogleg, 205) - 56.3) < 0.1, 'aims at the pin when it is in reach');
  const n = buildShotNumbers({ result: makeSwingResult({ faceDeg: 3, pathDeg: -1, quality: { flags: ['gyro_saturated'] } }),
    shot: mkShot(at(0, 0), { dist: 200 }), metrics: { valid: true, hipTurnDeg: 40, shoulderTurnDeg: 85, xFactorDeg: 45, hipAtImpactDeg: -30, swayM: 0.04, headMoveM: 0.05, confidence: 0.3 } });
  assert.deepEqual(n.compact.map((r) => r.label), ['Carry', 'Total', 'Head speed', 'Face to path', 'Offline']);
  assert.deepEqual(n.swing.map((r) => r.label), ['Head speed', 'Face to path', 'Path', 'Face', 'Attack', 'Tempo']);
  assert.deepEqual(n.ball.map((r) => r.label), ['Ball speed', 'Smash', 'Launch', 'Spin', 'Spin axis', 'Carry', 'Total', 'Apex', 'Offline', 'Landing']);
  assert.deepEqual(n.body.map((r) => r.label), ['Hip turn', 'Shoulder turn', 'X-factor', 'Hips at impact', 'Sway', 'Head move']);
  assert.equal(n.compact[3].value, '4.0° R');
  assert.equal(n.bodyNote, 'Low confidence');
  assert.deepEqual(n.flags, ['Sensor hit its limit. Speed is an estimate.']);
  // sway and head move are left out when the picture could not give them
  const base = { valid: true, hipTurnDeg: 40, shoulderTurnDeg: 85, xFactorDeg: 45, hipAtImpactDeg: -30, swayM: 0, headMoveM: 0.05, confidence: 0.9 };
  const n2 = buildShotNumbers({ result: makeSwingResult(), shot: mkShot(at(0, 0), { dist: 200 }), metrics: { ...base, estimated: { spineTilt: true, sway: false, headMove: true } } });
  assert.deepEqual(n2.body.map((r) => r.label), ['Hip turn', 'Shoulder turn', 'X-factor', 'Hips at impact', 'Head move']);
  for (const f of QUALITY_FLAGS) assert.ok(flagText(f), `text for ${f}`);
  for (const r of ['too_slow', 'no_address', 'no_impact', 'gap', 'too_short', 'not_a_swing']) assert.ok(!/[—–]/.test(reasonText(r)));
});

// ---------- game flow ----------

test('game: lobby shows both seats and sends the lobby screen to seated phones', async () => {
  const h = harness();
  await h.link.connect();
  await h.game.start();
  let lobby = h.ui.last.setLobby[0];
  assert.equal(lobby.canRange, false);
  assert.equal(lobby.seats.filter((s) => s.seated).length, 0);
  h.input.fillSeats();
  lobby = h.ui.last.setLobby[0];
  assert.deepEqual(lobby.seats.map((s) => [s.name, s.seated, s.connected]), [['Debug 1', true, true], ['Debug 2', true, true]]);
  assert.equal(lobby.canCourse, true);
  assert.equal(lobby.courses.length, 1);
  assert.equal(h.phone(1).screen, 'lobby');
  assert.equal(h.phone(2).accent !== h.phone(1).accent, true);
});

test('game: one stroke follows the armed flow and ends in the next turn', async () => {
  const h = await startedRound();
  assert.equal(h.game.round.phase, 'play');
  assert.equal(h.game.stroke.seat, 1);
  let p = h.phone(1);
  assert.equal(p.screen, 'turn');
  assert.deepEqual(p.buttons, ['aim', 'club', 'ready']);
  assert.equal(p.club.id, 'DR');
  assert.equal(h.phone(2).screen, 'waiting');
  assert.equal(h.ui.last.setTurn[0].distanceText, '300 m');
  assert.equal(h.ui.last.setTurn[0].aimText, 'Aim at the pin');
  assert.equal(h.ui.last.setPrompt[0], 'Debug 1. Press Enter for Ready.', 'a keyboard seat is not told to use a phone');
  assert.deepEqual(h.world.last.setAimLine.slice(1), [0, 187]);

  h.press(2, 'ready');
  assert.equal(h.game.stroke.phase, 'turn', 'the waiting seat cannot arm');
  h.press(1, 'aim', 1); h.press(1, 'aim', 1); h.press(1, 'club', 1);
  assert.equal(h.world.last.setAimLine[1], 2);
  assert.equal(h.phone(1).club.id, '3W');
  h.press(1, 'club', -1);

  h.press(1, 'ready');
  p = h.phone(1);
  assert.equal(p.screen, 'armed');
  assert.equal(p.armed, true);
  assert.deepEqual(p.buttons, []);
  h.press(1, 'aim', 1);
  assert.equal(h.world.last.setAimLine[1], 2, 'no aim change while armed');

  h.feed(1, { ev: 'address' });
  assert.equal(h.ui.last.setPrompt[0], 'Swing now. Back, then through.');
  assert.equal(h.link.sent.at(-1).msg.kind, 'address');
  h.feed(1, { ev: 'address_lost' });
  assert.equal(h.ui.last.setPrompt[0], 'Hold still to address.');
  h.feed(1, { ev: 'swing', result: invalidSwingResult('too_slow') });
  assert.equal(h.game.stroke.phase, 'armed', 'an invalid swing stays armed');
  assert.equal(h.ui.last.setPrompt[0], 'Too slow to count. Swing again.');

  h.script.push({ dist: 210, timeS: 1 });
  h.feed(2, { ev: 'swing' });
  assert.equal(h.game.stroke.phase, 'armed', 'samples from the other seat are ignored');
  h.feed(1, { ev: 'swing' });
  assert.equal(h.game.stroke.phase, 'flight');
  assert.equal(h.phone(1).armed, false);
  h.advance(0.5);
  const mid = h.world.last.setBall;
  assert.equal(mid[0], 1);
  assert.ok(mid[1][1] > 1, 'the ball is in the air mid flight');
  assert.ok(h.world.last.setTrail[1].length > 10);
  h.advance(0.6);
  assert.equal(h.game.stroke.phase, 'hold');
  assert.equal(h.ui.last.showShot[0].compact[0].label, 'Carry');
  assert.deepEqual(h.ui.last.showShot[1], { compact: true });
  assert.deepEqual(h.phone(1).buttons, ['ok']);
  assert.equal(h.game.round.state.balls[1].strokes, 1);
  h.press(2, 'ok');
  assert.equal(h.game.stroke.seat, 2, 'seat 2 tees off next');
  assert.equal(h.phone(2).screen, 'turn');
  assert.equal(h.phone(1).screen, 'waiting');
});

test('game: the armed state always ends, by timeout or Esc', async () => {
  const h = await startedRound();
  h.press(1, 'ready');
  h.clock.t += TIMING.ARM_TIMEOUT_MS - 2000;
  h.game.update(0.016);
  assert.equal(h.game.stroke.phase, 'armed');
  h.clock.t += 3000;
  h.game.update(0.016);
  assert.equal(h.game.stroke.phase, 'turn');
  assert.equal(h.phone(1).armed, false);
  assert.equal(h.phone(1).screen, 'turn');
  h.press(1, 'ready');
  h.input.keydown({ key: 'Escape' });
  assert.equal(h.game.stroke.phase, 'turn');
  assert.equal(h.phone(1).armed, false);
});

test('game: a phone that drops and comes back keeps its seat and its turn', async () => {
  const h = await startedRound();
  h.play(1, { dist: 200 });
  h.press(1, 'ok');
  assert.equal(h.game.stroke.seat, 2);
  const seat2 = h.link.seats[1];
  const before = h.phone(2);
  seat2.connected = false;
  h.link.injectLocal(Object.assign({ type: 'seat' }, seat2));
  assert.equal(h.game.stroke.seat, 2, 'a disconnect does not pass the turn');
  assert.equal(h.ui.last.setPlayers[0][1].connected, false);
  seat2.connected = true;
  const count = h.link.sent.length;
  h.link.injectLocal(Object.assign({ type: 'seat' }, seat2));
  const again = h.phone(2);
  assert.ok(h.link.sent.length > count, 'the current screen is sent again on return');
  assert.equal(again.screen, before.screen);
  assert.ok(again.rev > before.rev);
  assert.equal(h.game.round.state.players[1].playerId, 'debug-2');
  h.play(2, { dist: 150 });
  assert.equal(h.game.round.state.balls[2].strokes, 1);
});

test('game: water drops with a penalty, out of bounds replays, the limit picks the ball up', async () => {
  const h = await startedRound();
  h.play(1, { dist: 150, outcome: 'water' });
  assert.match(h.ui.last.setBanner[0], /One penalty stroke\. Drop/);
  assert.equal(h.game.round.state.balls[1].strokes, 2);
  h.press(1, 'ok');
  assert.deepEqual(h.game.round.state.balls[1].pos, [0, 0, -148]);
  h.play(2, { dist: 220, outcome: 'ob' });
  assert.match(h.ui.last.setBanner[0], /Out of bounds\. One penalty stroke\. Play again from the same spot\./);
  h.press(1, 'ok');
  assert.equal(h.game.stroke.seat, 2, 'the replay comes from the tee, which is farther');
  assert.deepEqual(h.world.calls.filter((c) => c[0] === 'setBall' && c[1][0] === 2).at(-1)[1][1], [0, 0, 0]);
  for (let i = 0; i < 4; i++) { h.play(2, { dist: 220, outcome: 'ob' }); h.press(2, 'ok'); }
  assert.equal(h.game.round.state.balls[2].pickedUp, true);
  assert.equal(h.game.round.state.scores[2][0], 10);
  assert.equal(h.game.stroke.seat, 1);
});

test('game: putting on the green, scorecard after each hole, final result, back to the lobby', async () => {
  const h = await startedRound();
  h.play(1, { to: [0, 0, -295] }); h.press(1, 'ok');
  h.play(2, { to: [3, 0, -296] }); h.press(1, 'ok');
  assert.equal(h.game.stroke.seat, 1, '5 m is farther than 4.5 m');
  assert.equal(h.phone(1).club.id, 'PT');
  assert.equal(h.world.last.setGreenGrid[0], true);
  assert.equal(h.ui.last.setTurn[0].distanceText, '5.0 m');
  h.press(1, 'aim', 1);
  assert.equal(h.world.last.setAimLine[1], 0.25, 'putts aim in quarter degree steps');
  h.play(1, { outcome: 'holed', to: [0, 0, -300] });
  assert.match(h.ui.last.setBanner[0], /In the hole\. Eagle for Debug 1\./);
  h.press(2, 'ok');
  assert.equal(h.game.stroke.seat, 2);
  h.play(2, { outcome: 'holed', to: [0, 0, -300] });
  h.advance(6);
  assert.equal(h.game.round.phase, 'card');
  let card = h.ui.last.showScorecard[0];
  assert.equal(card.title, 'Hole 1 done');
  assert.deepEqual(card.players.map((p) => p.holes), [[2], [2]]);
  assert.deepEqual(h.phone(1).buttons, ['ok']);

  h.input.keydown({ key: 'Enter' });
  await h.settle();
  assert.equal(h.game.round.state.holeIndex, 1);
  h.press(2, 'ok');   // the second player's OK on the scorecard arrives late
  assert.equal(h.game.round.state.holeIndex, 1, 'the second OK does not skip a hole');
  assert.equal(h.game.round.phase, 'flyover', 'and it does not skip the flyover');
  h.advance(1.1);
  h.press(2, 'ok');   // skip the flyover
  assert.equal(h.game.round.phase, 'play');
  assert.equal(h.game.stroke.seat, 1, 'a tie keeps the tee order');
  h.play(1, { outcome: 'holed', to: [0, 0, -300] }); h.press(1, 'ok');
  h.play(2, { dist: 100 }); h.press(1, 'ok');
  h.play(2, { outcome: 'holed', to: [0, 0, -300] }); h.press(1, 'ok');
  card = h.ui.last.showScorecard[0];
  assert.equal(card.final, true);
  assert.equal(card.result, 'Debug 1 wins.');
  assert.deepEqual(card.players.map((p) => [p.total, p.toParText]), [[3, '-5'], [4, '-4']]);
  h.press(2, 'ok');
  assert.equal(h.game.view, 'lobby');
  assert.equal(h.phone(1).screen, 'lobby');
  assert.equal(h.link.seats[0].playerId, 'debug-1', 'seats are kept after the round');
});

test('game: a player who joins while the range is open gets a Ready button', async () => {
  const h = harness();
  await h.link.connect();
  h.link.addLocalSeat(1, 'Ann');
  await h.game.start();
  await h.game.startRange();
  assert.equal(h.phone(1).screen, 'turn');
  assert.equal(h.phone(2), null);
  h.link.addLocalSeat(2, 'Ben');
  assert.equal(h.phone(2).screen, 'turn');
  assert.deepEqual(h.phone(2).buttons, ['aim', 'club', 'ready']);
  assert.deepEqual(h.phone(2).lines, ['Press Ready to take the tee.']);
  h.press(2, 'ready');
  assert.equal(h.game.stroke.seat, 2);
  assert.equal(h.phone(2).armed, true);
});

test('game: the driving range lets either player take the tee and keeps a shot history', async () => {
  const h = harness();
  await h.link.connect();
  h.input.fillSeats();
  await h.game.start();
  // like the real range: the pin is the 50 m target, left of the middle
  h.api.getRange = () => ({ course: { ...h.course, id: 'range', name: 'Range' }, hole: { ...h.course.holes[0], pin: [-10, -49], centerline: [[0, 0], [-10, -49]], targets: [] } });
  await h.game.startRange();
  assert.equal(h.game.view, 'range');
  assert.equal(h.phone(1).screen, 'turn');
  assert.equal(h.phone(2).screen, 'turn');
  // the default aim is straight down the range, not at the nearest target
  assert.equal(h.game.range.baseAim, 0);
  assert.equal(h.ui.last.setTurn[0].aimText, 'Aim straight');
  h.press(1, 'aim', -1);
  assert.equal(h.ui.last.setTurn[0].aimText, 'Aim 1° L');
  h.press(1, 'aim', 1);
  h.press(2, 'club', 1);
  h.press(2, 'ready');
  assert.equal(h.game.stroke.seat, 2);
  assert.equal(h.phone(2).armed, true);
  assert.equal(h.phone(2).club.id, '3W');
  assert.equal(h.phone(1).screen, 'waiting');
  h.press(1, 'ready');
  assert.equal(h.game.stroke.seat, 2, 'the tee is taken until the shot ends');
  h.script.push({ dist: 190 });
  h.feed(2, { ev: 'address' }, { ev: 'swing' });
  h.advance(0.7);
  assert.deepEqual(h.ui.last.showShot[1], { compact: false }, 'the range shows the full panel');
  let hist = h.ui.last.setRangeHistory[0];
  assert.equal(hist.length, 1);
  assert.deepEqual([hist[0].n, hist[0].name, hist[0].club, hist[0].carry], [1, 'Debug 2', '3 wood', '171']);
  assert.ok(h.world.calls.some((c) => c[0] === 'setTrail' && c[1][0] === 'range-1'));
  h.advance(4);
  assert.equal(h.phone(1).screen, 'turn');
  h.press(1, 'ready');
  assert.equal(h.game.stroke.seat, 1);
  assert.equal(h.phone(1).club.id, 'DR', 'each player keeps an own club');
  h.script.push({ dist: 220 });
  h.feed(1, { ev: 'swing' });
  h.advance(0.7);
  hist = h.ui.last.setRangeHistory[0];
  assert.deepEqual(hist.map((r) => r.n), [2, 1]);
  h.ui.handlers.quit();
  assert.equal(h.game.view, 'lobby');
});

test('game: calibration takes three swings and stores the result for the seat', async () => {
  const h = harness();
  await h.link.connect();
  h.input.fillSeats();
  await h.game.start();
  h.ui.handlers.calibrate(2);
  assert.equal(h.game.view, 'calibrate');
  assert.equal(h.phone(2).screen, 'calibrate');
  assert.equal(h.phone(2).club.id, 'DR');
  for (const raw of [30, 32, 34]) {
    h.press(2, 'ready');
    assert.equal(h.phone(2).armed, true);
    h.feed(2, { ev: 'address' }, { ev: 'swing', result: makeSwingResult({ rawHeadSpeed: raw }) });
  }
  assert.deepEqual(h.ui.last.setCalibrate[0].swings, ['30.0 m/s', '32.0 m/s', '34.0 m/s']);
  assert.equal(h.link.seats[1].calibration.speedScale, 1.25);
  assert.equal(h.phone(2).armed, false);
  h.advance(3.2);
  assert.equal(h.game.view, 'lobby');
  assert.equal(h.ui.last.setLobby[0].seats[1].calibrated, true);
  assert.equal(h.ui.last.setLobby[0].seats[0].calibrated, false);
});

test('game: body replay and body numbers come from the capture clip in host time', async () => {
  const log = [];
  const capture = { status: 'running', source: 'synthetic', videoEl: null, start: async () => ({ ok: true, reason: null }), stop() {},
    setActive: (on) => log.push(['active', on]), onFrame: () => () => {}, latest: () => ({ t: 0, lm: [], img: null }),
    clip: (t0, t1) => { log.push(['clip', t0, t1]); return { frames: [{ t: t0 }, { t: t1 }], t0, t1, fps: 30, source: 'synthetic' }; },
    playSynthetic: (o) => log.push(['synthetic', o]) };
  const figs = [];
  const createFigure = ({ color }) => { const f = { color, group: { position: { x: 1, y: 0, z: 2 } }, playing: false, calls: [],
    setPose() { f.calls.push('pose'); }, play(rec, o) { f.playing = true; f.calls.push(['play', rec.frames.length, o.loop]); }, stop() { f.playing = false; },
    update() {}, placeAtBall(pos, aim, handed) { f.calls.push(['place', handed]); }, setVisible(on) { f.visible = on; }, dispose() {} }; figs.push(f); return f; };
  const h = await startedRound({ capture, createFigure });
  h.press(1, 'ready');
  assert.deepEqual(log.at(-1), ['active', true]);
  h.advance(0.1);
  assert.ok(figs[0].calls.includes('pose'), 'live pose while armed');
  h.script.push({ dist: 200, timeS: 1 });
  h.feed(1, { ev: 'swing', result: makeSwingResult({ addressT: 5000, endT: 7500 }) });
  h.advance(0.5);
  assert.deepEqual(log.find((l) => l[0] === 'clip'), ['clip', 4700, 7800]);
  assert.deepEqual(log.at(-1), ['active', false]);
  assert.deepEqual(figs[0].calls.at(-1), ['play', 2, true]);
  assert.equal(h.game.stroke.replay.seat, 1);
  assert.ok(h.world.calls.some((c) => c[0] === 'renderInset'), 'the replay inset is drawn');
  h.advance(0.6);
  const shown = h.ui.last.showShot[0];
  assert.equal(shown.body[0].value, '40°');
  assert.equal(shown.bodyNote, 'Low confidence');
  h.press(1, 'ok');
  h.press(2, 'ready');
  assert.equal(h.game.stroke.replay, null, 'the replay ends when the next player arms');
});

// ---------- keyboard ----------

test('keyboard: keys go through the link as buttons, and a held Space sends a swing in batches of 3', async () => {
  const h = harness();
  const buttons = [];
  const batches = [];
  h.link.on('button', (m) => buttons.push(m));
  h.link.on('samples', (m) => batches.push(m));
  const synth = [];
  const input = createDebugInput({ link: h.link, game: h.game, debug: true, now: () => h.clock.t,
    generateSwing: (p) => { synth.push(p); return Array.from({ length: 150 }, (_, i) => [p.t0 + i * (1000 / 60), 0, -9.81, 0, 0, 0, 0]); } });
  await h.link.connect();
  input.fillSeats();
  await h.game.start();
  await h.game.startRound('testcourse');
  h.advance(7);
  input.keydown({ key: 'ArrowRight' });
  input.keydown({ key: 'ArrowUp' });
  input.keydown({ key: ']' }); input.keydown({ key: ']' }); input.keydown({ key: ';' });
  input.keydown({ key: ' ' });
  h.clock.t += 750;
  input.keyup({ key: ' ' });
  assert.equal(synth.length, 0, 'no swing before Ready');
  input.keydown({ key: 'Enter' });
  assert.deepEqual(buttons.map((b) => [b.seat, b.id, b.value]), [[1, 'aim', 1], [1, 'club', -1], [1, 'ready', null]]);
  assert.deepEqual(buttons.map((b) => b.n), [1, 2, 3]);
  assert.equal(h.game.stroke.phase, 'armed');
  input.keydown({ key: ' ' });
  h.clock.t += 750;
  const t0 = h.clock.t;
  input.keyup({ key: ' ' });
  assert.equal(synth.length, 1);
  assert.ok(Math.abs(synth[0].rawHeadSpeed - 22) < 0.01, 'half of the 1.5 s rise is 55 percent of 40 m/s');
  assert.deepEqual([synth[0].clubId, synth[0].faceDeg, synth[0].pathDeg, synth[0].t0], ['DR', 2, -1, t0]);
  input.update();
  assert.equal(batches.length, 0, 'the first batch waits for three samples');
  h.clock.t += 500;
  input.update();
  assert.equal(batches.length, 10, 'real time delivery');
  h.clock.t += 5000;
  input.update();
  assert.equal(batches.length, 50);
  assert.deepEqual(batches.map((b) => b.seq), Array.from({ length: 50 }, (_, i) => i));
  assert.ok(batches.every((b) => b.s.length === 3 && b.seat === 1 && b.playerId === 'debug-1'));
  assert.equal(input.pending, 0);
});

// ---------- the real modules, when they are in place ----------

test('integration: a keyboard swing on a real course hole with the real swing, physics and course modules', async (t) => {
  let mods;
  try {
    mods = await Promise.all(['swing/detector.js', 'swing/calibration.js', 'swing/synth.js', 'physics/launch.js', 'physics/flight.js',
      'course/index.js', 'course/terrain.js', 'body/metrics.js'].map((m) => import(`../public/js/${m}`)));
  } catch (e) { t.skip(`modules do not load yet: ${e.message}`); return; }
  const [det, cal, synth, launch, flight, course, terrain, metrics] = mods;
  try {
    course.getCourse('links');
    det.createSwingDetector({ clubId: 'DR' });
    synth.generateSwing({});
  } catch (e) { t.skip(`modules are still stubs: ${e.message}`); return; }

  const h = harness();
  const api = { ...det, ...cal, ...launch, ...flight, ...course, ...terrain, ...metrics };
  const game = createGame({ link: h.link, world: h.world, capture: null, ui: h.ui, audio: createAudio(), cameras: createCameras(h.world.camera), api, debug: true, now: () => h.clock.t });
  const input = createDebugInput({ link: h.link, game, debug: true, now: () => h.clock.t, generateSwing: synth.generateSwing });
  h.game.dispose();
  const step = (seconds) => { for (let i = 0; i < Math.ceil(seconds * 60); i++) { h.clock.t += 1000 / 60; input.update(); game.frame(1 / 60); } };
  await h.link.connect();
  input.fillSeats();
  await game.start();
  assert.equal(h.ui.last.setLobby[0].courses.length, 3);

  for (const id of ['links', 'parkland', 'canyon']) {
    await game.startRound(id);
    assert.equal(game.view, 'round', `${id} starts`);
    step(7);
    assert.equal(game.stroke.seat, 1);
    input.keydown({ key: 'Enter' });
    assert.equal(game.stroke.phase, 'armed');
    input.keydown({ key: ' ' });
    step(1.4);
    input.keyup({ key: ' ' });
    step(4);
    assert.ok(['flight', 'hold', 'turn'].includes(game.stroke.phase), `${id}: the swing was read, phase ${game.stroke.phase}, prompt ${h.ui.last.setPrompt?.[0]}`);
    step(25);
    const ball = game.round.state.balls[1];
    assert.ok(ball.strokes >= 1, `${id}: the stroke counted`);
    const shown = h.ui.last.showShot[0];
    assert.ok(shown, `${id}: numbers shown`);
    const carry = Number(shown.ball.find((r) => r.label === 'Carry').value.replace(' m', ''));
    assert.ok(carry > 120 && carry < 260, `${id}: a 37 m/s driver carries a sensible distance, got ${carry}`);
    assert.equal(game.stroke.seat, 2, `${id}: seat 2 tees off next`);
    game.toLobby();
  }

  await game.startRange();
  assert.equal(game.view, 'range');
  input.keydown({ key: '2' });
  input.keydown({ key: 'Enter' });
  assert.equal(game.stroke.seat, 2);
  input.keydown({ key: ' ' });
  step(1.5);
  input.keyup({ key: ' ' });
  step(20);
  assert.equal(h.ui.last.setRangeHistory[0].length, 1);
  game.toLobby();
});

// ---------- camera phone ----------

test('game: the lobby follows the camera phone as it joins and drops', async () => {
  const h0 = harness();
  const cbs = [];
  const preview = { tag: 'canvas' }, video = { tag: 'video' };
  const cam = { origin: null, status: 'error', source: null, live: false, connected: false, st: null, active: [] };
  const capture = {
    get status() { return cam.status; }, get source() { return cam.source; }, get origin() { return cam.origin; },
    get videoEl() { return cam.origin === 'webcam' ? video : null; }, get previewEl() { return preview; },
    get phone() { return { live: cam.live, connected: cam.connected, status: cam.st, stats: {}, rttMs: 3 }; },
    setupLine: 'Put the camera phone on a stand 3 to 4 m from the player at hip height. The whole body must be in view.',
    start: async ({ source }) => (source === 'camera' ? { ok: false, reason: 'no_camera' } : { ok: false }),
    setActive(on) { cam.active.push(on); }, onFrame: () => () => {}, latest: () => null, clip: () => ({ frames: [] }), playSynthetic() {},
    framing: () => ({ ok: true, code: 'ok', message: 'Good. Stay there.' }),
    onSourceChange(cb) { cbs.push(cb); return () => {}; },
  };
  const ui = h0.ui, link = h0.link;
  const game = createGame({ link, world: h0.world, capture, ui, audio: createAudio(), cameras: createCameras(h0.world.camera), api: h0.api, debug: false,
    cameraJoinUrl: (s) => (s && s.code ? `https://192.168.1.20:8443/camera.html?c=${s.code}` : null), now: () => h0.clock.t });
  await link.connect();
  await game.start();
  // no webcam and no phone yet
  let lobby = ui.last.setLobby[0];
  assert.match(lobby.camUrl, /^https:\/\/192\.168\.1\.20:8443\/camera\.html\?c=/);
  assert.ok(!lobby.camUrl.includes('phone.html'), 'the camera link is not a seat link');
  assert.equal(lobby.camLine, 'No camera phone.');
  assert.equal(lobby.camera.ok, false);
  assert.equal(ui.last.setCamera[0].videoEl, null);
  assert.equal(ui.last.setCamera[0].text, 'No camera found. The game works without the body replay.');

  // the phone joins later: nothing from boot is kept
  Object.assign(cam, { origin: 'phone', status: 'running', source: 'camera', live: true, connected: true, st: { camFps: 59.6, trackFps: 44.8, framing: 'ok' } });
  for (const cb of cbs) cb({ origin: 'phone', status: 'running' });
  lobby = ui.last.setLobby[0];
  assert.equal(lobby.camLine, 'Camera phone connected. 60 frames a second, tracking 45.');
  assert.equal(lobby.camera.ok, true);
  assert.equal(ui.last.setCamera[0].videoEl, preview, 'the phone preview canvas is shown, not a video element');
  assert.equal(ui.last.setCamera[0].text, capture.setupLine);
  // the phone's own framing result follows on the next check, and a new frame rate updates the line
  cam.st = { camFps: 30, trackFps: 28, framing: 'partial' };
  for (let i = 0; i < 40; i++) game.update(1 / 60);
  assert.equal(ui.last.setLobby[0].camLine, 'Camera phone connected. 30 frames a second, tracking 28.');
  assert.equal(ui.last.setCamera[0].text, `${capture.setupLine} Part of the body is out of view.`);

  // the phone drops and the laptop camera has started by now
  Object.assign(cam, { origin: 'webcam', status: 'running', source: 'camera', live: false, connected: false });
  for (const cb of cbs) cb({ origin: 'webcam', status: 'running' });
  lobby = ui.last.setLobby[0];
  assert.equal(lobby.camLine, 'No camera phone. The laptop camera is used.');
  assert.equal(ui.last.setCamera[0].videoEl, video);
  assert.match(ui.last.setCamera[0].text, /^Stand 2\.5 to 3 m from the laptop\./);
  for (let i = 0; i < 40; i++) game.update(1 / 60);
  assert.match(ui.last.setCamera[0].text, /Good\. Stay there\.$/);
  game.dispose();
});
