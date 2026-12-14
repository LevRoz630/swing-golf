// Owner: game-ui. One stroke from turn start to the ball at rest. Follows SPEC.md section 10.2 call for call.
// Also runs the armed flow for calibration swings. No DOM and no three: every dependency is passed in.

import { getClub, stepClub, suggestClub } from '../shared/clubs.js';
import { AIM_STEP_DEG, SURFACE } from '../shared/constants.js';
import { DEFAULT_CALIBRATION } from '../shared/contracts.js';
import { angleDiff, bearingBetween, groundDist } from '../shared/geom.js';
import { hashSeed } from '../shared/rng.js';
import { BUTTON, HAPTIC, SCREEN, TIMING } from '../shared/protocol.js';
import { buildShotNumbers, fix, lieName, metres, pickAim, reasonText, side, speed, windInfo } from './format.js';

const BODY_CLIP_DELAY_S = 0.2;
const PUTT_AIM_STEP_DEG = AIM_STEP_DEG / 4;   // see SPEC-NOTES: 1 degree is too coarse on the green

export function createStroke(d) {
  const { link, world, capture, ui, audio, cameras, api, send, calibrationFor, colorFor, nameFor, figureFor,
    onSwingSamples = () => {}, now, clubTrack = null } = d;

  let cur = null;
  let replay = null;   // { seat, pos, aimDeg, handed, figure }

  const safe = (fn, fallback = undefined) => { try { return fn(); } catch (e) { return fallback; } };
  const captureRunning = () => !!capture && capture.status === 'running';
  const clubRef = (id) => { const c = getClub(id); return { id: c.id, name: c.name }; };
  const emitPhase = () => { if (cur && cur.onPhase) cur.onPhase(cur.phase, cur); };

  function stopReplay() {
    if (replay) {
      safe(() => replay.figure.stop());
      safe(() => replay.figure.setVisible(false));
      replay = null;
    }
    ui.setInset(false);
  }

  function hideFigure(seat) {
    const fig = figureFor(seat);
    if (fig && !(replay && replay.figure === fig)) safe(() => fig.setVisible(false));
  }

  // o: { kind: 'play' | 'calibrate', mode, seat, pos, course, hole, terrain, strokeNumber, clubId, aimDeg,
  //      swingNo, holdS, onPhase, onChange, onStop, onDone, onSwing }
  function begin(o) {
    if (cur && (cur.phase === 'armed' || cur.bodyDue != null)) { safe(() => capture.setActive(false)); hideFigure(cur.seat); }
    cur = { holdS: 4, kind: 'play', mode: 'course', ...o, phase: 'turn', deadline: 0, detector: null };
    const c = cur;
    ui.setFlight(null);
    if (c.kind === 'calibrate') {
      c.clubId = 'DR';
      refreshTurn();
      emitPhase();
      return;
    }
    cameras.setTerrain(c.terrain);
    c.surface = c.terrain.surfaceAt(c.pos[0], c.pos[2]);
    const distPin = groundDist(c.pos, c.hole.pin);
    if (!c.clubId) c.clubId = suggestClub(distPin, c.surface);
    if (c.aimDeg == null) c.aimDeg = pickAim(c.pos, c.hole, c.surface === SURFACE.TEE ? 225 : 205);
    world.setBall(c.seat, c.pos, { color: colorFor(c.seat) });
    world.setTrail(c.seat, null);
    link.haptic(c.seat, HAPTIC.TURN);
    refreshTurn();
    emitPhase();
  }

  // "Aim at the pin" whenever the offset would print as zero, so the line never reads "Aim 0° of the pin".
  function aimText(offDeg, isPutt, range) {
    const text = side(offDeg, isPutt && !range ? 2 : 0);
    const off = /[LR]$/.test(text);
    if (range) return off ? `Aim ${text}` : 'Aim straight';
    return off ? `Aim ${text} of the pin` : 'Aim at the pin';
  }

  function turnFacts(c) {
    const club = getClub(c.clubId);
    const isPutt = c.clubId === 'PT';
    const distPin = groundDist(c.pos, c.hole.pin);
    const pinY = c.terrain.heightAt(c.hole.pin[0], c.hole.pin[1]);
    const wind = windInfo(c.hole.wind, c.aimDeg);
    const off = angleDiff(c.aimDeg, bearingBetween(c.pos, c.hole.pin));
    return { club, isPutt, distPin, elevationM: pinY - c.pos[1], wind, aimOff: off };
  }

  // Sends the turn screen to the phone and redraws aim, camera and HUD. Called on every aim or club change.
  function refreshTurn() {
    const c = cur;
    if (!c) return;
    if (c.kind === 'calibrate') {
      send(c.seat, { screen: SCREEN.CALIBRATE, armed: false, title: 'Calibration',
        lines: [`Swing ${c.swingNo} of 3.`, 'Make your normal full swing.', 'Press Ready, then take your grip.'],
        club: clubRef('DR'), buttons: [BUTTON.READY] });
      return;
    }
    const f = turnFacts(c);
    const range = c.mode === 'range';
    const onGreen = c.surface === SURFACE.GREEN;
    world.setAimLine(c.pos, c.aimDeg, f.isPutt ? f.distPin + 1 : f.club.typicalCarryM);
    world.setGreenGrid(onGreen);
    if (f.isPutt && onGreen) cameras.putt(c.pos, c.aimDeg, f.distPin);
    else cameras.address(c.pos, c.aimDeg);
    const distText = metres(f.distPin, f.distPin < 30 ? 1 : 0);
    ui.setTurn({
      name: nameFor(c.seat), color: colorFor(c.seat), clubName: f.club.name,
      clubCarryM: f.isPutt ? null : f.club.typicalCarryM,
      distanceText: range ? null : distText, lie: lieName(c.surface),
      elevationM: range ? null : f.elevationM, isPutt: f.isPutt,
      strokeText: range ? null : `Stroke ${c.strokeNumber}`,
      aimText: aimText(range ? angleDiff(c.aimDeg, c.baseAimDeg ?? c.aimDeg) : f.aimOff, f.isPutt, range),
    });
    ui.setWind(f.wind);
    // a keyboard player (test mode) has no phone to press Ready on
    const local = !!(link.seats && link.seats[c.seat - 1] && link.seats[c.seat - 1].local);
    ui.setPrompt(`${nameFor(c.seat)}. ${local ? 'Press Enter for Ready.' : 'Press Ready on your phone.'}`, 'soft');
    const lines = range
      ? [`${f.club.name}. About ${f.club.typicalCarryM} m.`, `Wind ${fix(f.wind.speed, 1)} m/s. ${f.wind.word}.`, 'Press Ready, then take your grip.']
      : [`${distText} to the pin.`, `Lie: ${lieName(c.surface)}.`, `Wind ${fix(f.wind.speed, 1)} m/s. ${f.wind.word}.`, 'Press Ready, then take your grip.'];
    send(c.seat, { screen: SCREEN.TURN, armed: false, title: range ? 'Driving range' : 'Your turn', lines,
      club: clubRef(c.clubId), buttons: [BUTTON.AIM, BUTTON.CLUB, BUTTON.READY] });
  }

  function arm() {
    const c = cur;
    const calibration = c.kind === 'calibrate' ? DEFAULT_CALIBRATION : (calibrationFor(c.seat) || DEFAULT_CALIBRATION);
    try {
      c.detector = api.createSwingDetector({ clubId: c.clubId, calibration });
      c.detector.reset();
    } catch (e) {
      ui.toast('The swing module is not ready.');
      return;
    }
    stopReplay();
    ui.showShot(null);
    ui.setBanner(null);
    safe(() => capture.setActive(true));
    c.phase = 'armed';
    c.deadline = now() + TIMING.ARM_TIMEOUT_MS;
    send(c.seat, { screen: SCREEN.ARMED, armed: true, title: 'Take your grip', lines: ['Top of the phone points at the ground.', 'Hold still, then swing.'],
      club: clubRef(c.clubId), buttons: [] });
    ui.setPrompt('Take your grip. Hold still to address.', 'armed');
    if (c.pos && captureRunning()) {
      const fig = figureFor(c.seat);
      const handed = (calibrationFor(c.seat) || {}).handed || 'R';
      if (fig) safe(() => fig.placeAtBall(c.pos, c.aimDeg, handed, c.terrain));
    }
    emitPhase();
  }

  // Ends the armed state without a swing. The phone ignores touches while armed, so this must always run.
  function disarm(message = null) {
    const c = cur;
    if (!c || c.phase !== 'armed') return false;
    c.phase = 'turn';
    c.detector = null;
    safe(() => capture.setActive(false));
    hideFigure(c.seat);
    refreshTurn();
    if (message) ui.setPrompt(message, 'soft');
    emitPhase();
    return true;
  }

  function button(msg) {
    const c = cur;
    if (!c) return false;
    if (c.phase === 'hold' && (msg.id === BUTTON.OK || (msg.id === BUTTON.READY && msg.seat === c.seat))) {
      finishHold();
      return true;
    }
    if (msg.seat !== c.seat || c.phase !== 'turn') return false;
    const v = Math.sign(Number(msg.value) || 0);
    if (msg.id === BUTTON.READY) { arm(); return true; }
    if (c.kind === 'calibrate') return false;
    if (msg.id === BUTTON.AIM && v !== 0) {
      const step = c.clubId === 'PT' ? PUTT_AIM_STEP_DEG : AIM_STEP_DEG;
      c.aimDeg = ((c.aimDeg + v * step) % 360 + 360) % 360;
    } else if (msg.id === BUTTON.CLUB && v !== 0) {
      c.clubId = stepClub(c.clubId, v);
    } else {
      return false;
    }
    if (c.onChange) c.onChange({ clubId: c.clubId, aimDeg: c.aimDeg });
    refreshTurn();
    return true;
  }

  function samples(msg) {
    const c = cur;
    if (!c || c.phase !== 'armed' || msg.seat !== c.seat || !c.detector) return;
    let events;
    try {
      events = c.detector.push(msg.s, { gap: !!msg.gap }) || [];
    } catch (e) {
      disarm('The swing module is not ready.');
      return;
    }
    c.lastSampleAt = now();
    hint(c);
    for (const ev of events) {
      if (cur !== c || c.phase !== 'armed') break;
      if (ev.type === 'address') {
        send(c.seat, { screen: SCREEN.ARMED, armed: true, title: 'Swing now', lines: ['Swing back, then through the ball.'],
          club: clubRef(c.clubId), buttons: [] });
        link.haptic(c.seat, HAPTIC.ADDRESS);
        audio.address();
        ui.setPrompt('Swing now. Back, then through.', 'go');
      } else if (ev.type === 'address_lost') {
        ui.setPrompt('Hold still to address.', 'armed');
        send(c.seat, { screen: SCREEN.ARMED, armed: true, title: 'Take your grip', lines: ['Top of the phone points at the ground.', 'Hold still, then swing.'],
          club: clubRef(c.clubId), buttons: [] });
      } else if (ev.type === 'swing') {
        onSwingSamples({ samples: ev.samples, result: ev.result, clubId: c.clubId, seat: c.seat });
        diagLog({ k: 'swing', seat: c.seat, club: c.clubId, kind: c.kind, result: ev.result, samples: ev.samples });
        if (!ev.result || !ev.result.valid) {
          ui.setPrompt(reasonText(ev.result && ev.result.reason), 'warn');
          send(c.seat, { screen: SCREEN.ARMED, armed: true, title: 'Not read. Try again',
            lines: ['Point the top of the phone at the ground.', 'Hold still until it says Swing now.', 'Then swing back and through in one motion.'],
            club: clubRef(c.clubId), buttons: [] });
          link.haptic(c.seat, HAPTIC.ERROR);
          audio.error();
          c.deadline = now() + TIMING.ARM_TIMEOUT_MS;
        } else {
          c.swingSamples = ev.samples;
          validSwing(c, ev.result);
        }
      }
    }
  }

  // While the phone is armed but not yet at address, say on the laptop what is missing.
  // The phone screen is under the player's palms, so the hint has to be here.
  function hint(c) {
    const d = c.detector && c.detector.diag;
    if (!d) return;
    const t = now();
    if (t - (c.diagAt || 0) > 1000) {
      c.diagAt = t;
      const r = (v) => Math.round(v * 100) / 100;
      diagLog({ k: 'state', seat: c.seat, club: c.clubId, kind: c.kind, state: d.state, n: d.n, down: d.down, still: d.still,
        avg: r(d.avg), a: d.a.map(r), w: d.w.map(r), gyro: d.gyro });
    }
    if (d.state !== 'idle' || t - (c.hintAt || 0) < 400) return;
    c.hintAt = t;
    let text = 'Take your grip. Hold still to address.';
    if (d.n > 30 && !d.gyro) text = 'This phone sends no rotation data.';
    else if (!d.down) text = d.aMag > 3 && d.ay / d.aMag > 0.5 ? 'Turn the phone over. Its top edge must point at the ground.' : 'Point the top edge of the phone at the ground.';
    else if (!d.still) text = 'Hold the phone still.';
    ui.setPrompt(text, 'armed');
  }

  function diagLog(o) {
    try {
      fetch('/api/diag', { method: 'POST', body: JSON.stringify({ at: new Date().toISOString(), ...o }), keepalive: true }).catch(() => {});
    } catch { /* diagnostics only */ }
  }

  function validSwing(c, result) {
    if (c.kind === 'calibrate') {
      safe(() => capture.setActive(false));
      c.phase = 'done';
      c.detector = null;
      link.haptic(c.seat, HAPTIC.IMPACT);
      audio.impact(result.rawHeadSpeed * 1.4);
      ui.setPrompt(null);
      c.onSwing(result);
      return;
    }
    const club = getClub(c.clubId);
    let launch, shot;
    try {
      const seed = hashSeed(`${c.course.id}:${c.hole.number}:${c.seat}:${c.strokeNumber}:${Math.round(result.impactT)}`);
      const lie = { surface: c.surface, normal: c.terrain.normalAt(c.pos[0], c.pos[2]), aimDeg: c.aimDeg };
      launch = api.computeLaunch(result, club, lie, { seed });
      shot = api.simulateShot(launch, { pos: c.pos, aimDeg: c.aimDeg },
        { terrain: c.terrain, wind: c.hole.wind, pin: c.hole.pin, stimp: c.course.stimp, firmness: c.course.firmness, seed });
    } catch (e) {
      disarm('The ball flight module is not ready.');
      return;
    }
    c.detector = null;
    c.result = result;
    c.shot = shot;
    c.metrics = null;
    send(c.seat, { screen: SCREEN.RESULT, armed: false, title: 'Ball away',
      lines: [`Head speed ${result.isPutt ? fix(result.headSpeed, 2) + ' m/s' : speed(result.headSpeed)}.`],
      club: clubRef(c.clubId), buttons: [] });
    link.haptic(c.seat, HAPTIC.IMPACT);
    audio.impact(launch.ballSpeed * (result.isPutt ? 6 : 1));

    c.bodyDue = BODY_CLIP_DELAY_S;

    world.setAimLine(null, 0, 0);
    ui.setPrompt(null);
    ui.setTurn(null);
    c.phase = 'flight';
    c.t = 0;
    cameras.startFlight({ start: c.pos, aimDeg: c.aimDeg, isPutt: !!result.isPutt, shot, pin: c.hole.pin });
    emitPhase();
  }

  // Body: clip the pose buffer around the swing and start the replay. Runs a moment after the swing event,
  // so the last frames of the follow-through have arrived.
  function body(c) {
    c.bodyDue = null;
    const result = c.result;
    const fig = figureFor(c.seat);
    if (captureRunning()) {
      try {
        const toHost = (t) => link.toHostTime(c.seat, t);
        const rec = capture.clip(toHost(result.addressT) - 300, toHost(result.endT) + 300);
        capture.setActive(false);
        if (!result.isPutt) {
          c.metrics = api.computeBodyMetrics(rec, { addressT: toHost(result.addressT), topT: toHost(result.topT),
            impactT: toHost(result.impactT), handed: result.handed });
        }
        if (fig && rec && rec.frames && rec.frames.length >= 2) {
          fig.placeAtBall(c.pos, c.aimDeg, result.handed, c.terrain);
          fig.setVisible(true);
          // The club in the replay follows the phone's own rotation when the samples give a track.
          const club = clubTrack ? safe(() => clubTrack(c.swingSamples, result, toHost), null) : null;
          fig.play(rec, { speed: 0.5, loop: true, club });
          replay = { seat: c.seat, pos: c.pos.slice(), aimDeg: c.aimDeg, handed: result.handed, figure: fig };
          ui.setInset(true, { name: nameFor(c.seat), color: colorFor(c.seat), large: c.mode === 'range' });
        } else {
          hideFigure(c.seat);
        }
      } catch (e) {
        c.metrics = null;
        hideFigure(c.seat);
      }
    } else {
      safe(() => capture.setActive(false));
    }
  }

  function pointAt(pts, t) {
    const n = pts.length;
    const f = t * 60;
    const i = Math.min(n - 1, Math.max(0, Math.floor(f)));
    const a = pts[i];
    if (i >= n - 1) return { i, p: [a[1], a[2], a[3]] };
    const b = pts[i + 1];
    const k = Math.min(1, Math.max(0, f - i));
    return { i, p: [a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k, a[3] + (b[3] - a[3]) * k] };
  }

  function stepFlight(c, dt) {
    const pts = c.shot.points || [];
    c.t += dt;
    const endT = pts.length ? pts[pts.length - 1][0] : 0;
    if (pts.length === 0 || c.t >= endT) { land(c); return; }
    const { i, p } = pointAt(pts, c.t);
    world.setBall(c.seat, p, { color: colorFor(c.seat) });
    world.setTrail(c.seat, pts.slice(0, i + 1), { color: colorFor(c.seat) });
    cameras.track(p, c.t);
    ui.setFlight({ distM: groundDist(c.pos, p), heightM: p[1] - c.pos[1], isPutt: !!c.result.isPutt });
  }

  function land(c) {
    if (c.bodyDue != null) body(c);
    const shot = c.shot;
    const col = colorFor(c.seat);
    if (shot.points && shot.points.length) world.setTrail(c.seat, shot.points, { color: col });
    world.setBall(c.seat, shot.final.pos, { color: col });
    cameras.track(shot.final.pos, Infinity);
    cameras.endFlight();
    ui.setFlight(null);
    const numbers = buildShotNumbers({ result: c.result, shot, metrics: c.metrics, clubName: getClub(c.clubId).name });
    ui.showShot(numbers, { compact: c.mode !== 'range' });
    if (shot.outcome === 'holed') audio.holed();
    else if (shot.outcome === 'water' || shot.outcome === 'ob') audio.penalty();
    c.phase = 'hold';
    c.holdLeft = c.holdS;
    const bundle = { seat: c.seat, clubId: c.clubId, result: c.result, launch: shot.launch, shot, metrics: c.metrics, numbers };
    c.bundle = bundle;
    const info = (c.onStop && c.onStop(bundle)) || {};
    ui.setBanner(info.banner || null, info.kind || null);
    send(c.seat, { screen: SCREEN.RESULT, armed: false, title: info.phoneTitle || metres(shot.totalM, c.result.isPutt ? 1 : 0),
      lines: numbers.compact.slice(0, 4).map((r) => `${r.label} ${r.value}`), club: clubRef(c.clubId), buttons: [BUTTON.OK] });
    emitPhase();
  }

  function finishHold() {
    const c = cur;
    if (!c || c.phase !== 'hold') return;
    c.phase = 'done';
    if (c.onDone) c.onDone(c.bundle);
  }

  function update(dt) {
    const c = cur;
    if (!c) return;
    if (c.phase === 'armed') {
      if (now() >= c.deadline) { disarm('No swing seen. Press Ready again.'); return; }
      if (c.lastSampleAt == null) c.lastSampleAt = now();
      if (now() - c.lastSampleAt > 2500 && now() - (c.hintAt || 0) > 400) {
        c.hintAt = now();
        ui.setPrompt('No motion data from the phone. Check that motion is enabled on it.', 'warn');
      }
      if (c.pos && captureRunning()) {
        const fig = figureFor(c.seat);
        const frame = safe(() => capture.latest(), null);
        if (fig && frame) safe(() => { fig.setVisible(true); fig.setPose(frame); });
      }
    } else if (c.phase === 'flight') {
      if (c.bodyDue != null && (c.bodyDue -= dt) <= 0) body(c);
      stepFlight(c, dt);
    } else if (c.phase === 'hold') {
      c.holdLeft -= dt;
      if (c.holdLeft <= 0) finishHold();
    }
  }

  function end() {
    if (cur && (cur.phase === 'armed' || cur.bodyDue != null)) safe(() => capture.setActive(false));
    if (cur) hideFigure(cur.seat);
    stopReplay();
    cur = null;
    safe(() => world.setAimLine(null, 0, 0));
    ui.setTurn(null);
    ui.setPrompt(null);
    ui.setFlight(null);
    ui.showShot(null);
    ui.setBanner(null);
  }

  return {
    begin, button, samples, disarm, update, end, stopReplay, refreshTurn,
    get phase() { return cur ? cur.phase : 'idle'; },
    get seat() { return cur ? cur.seat : null; },
    get clubId() { return cur ? cur.clubId : null; },
    get kind() { return cur ? cur.kind : null; },
    get replay() { return replay; },
  };
}
