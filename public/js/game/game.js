// Owner: game-ui. The game state machine: lobby, calibration, driving range, course round.
// No DOM and no three. Every dependency is passed in, so the same code runs in Node tests with fakes.

import { getClub } from '../shared/clubs.js';
import { DEFAULT_CALIBRATION } from '../shared/contracts.js';
import { bearingBetween } from '../shared/geom.js';
import { BUTTON, SCREEN } from '../shared/protocol.js';
import { applyShot, createRound, holeFinished, nextToPlay, scoreName, scorecard, startHole, winner } from './rules.js';
import { createStroke } from './stroke.js';
import { fix, metres, side, speed, toPar } from './format.js';

const FLYOVER_GUARD_MS = 1000;   // OK and Ready are ignored this long after a flyover starts

export const SEAT_COLORS = { 1: '#ff9a3c', 2: '#5cc8ff' };
const WEBCAM_LINE = 'Stand 2.5 to 3 m from the laptop. Face the screen. Your whole body must be in view.';
const PHONE_LINE = 'Put the camera phone on a stand 3 to 4 m from the player at hip height. The whole body must be in view.';
const FALLBACK_COURSES = [
  { id: 'links', name: 'Seaside links', setting: 'links', description: '', par: 0, lengthM: 0, holes: 9 },
  { id: 'parkland', name: 'Wooded parkland', setting: 'parkland', description: '', par: 0, lengthM: 0, holes: 9 },
  { id: 'canyon', name: 'Desert canyon', setting: 'canyon', description: '', par: 0, lengthM: 0, holes: 9 },
];

export function createGame(deps) {
  const { link, world, capture, ui, audio, cameras, api, debug = false, createFigure = null, clubTrack = null,
    cameraJoinUrl = null, now = () => performance.now() } = deps;

  let view = 'lobby';          // 'lobby' | 'calibrate' | 'range' | 'round'
  let busy = false;            // a hole is loading
  let holeLoaded = false;
  let selectedSeat = 1;        // debug keys act for this seat in the lobby and on the range
  let lastSwing = null;
  let cal = null;              // { seat, results, doneIn }
  let range = null;
  let round = null;
  let insetCam = null;
  let insetClock = 0;
  // Why the laptop camera is not giving frames. Shown until a camera (laptop or phone) runs.
  let cameraWhy = 'Camera is starting.';
  let camera = { ok: false, text: cameraWhy };
  let framingClock = 0;
  let framingText = '';
  let camLineShown = '';
  const figures = {};
  const localCal = {};         // seat -> { playerId, calibration }, covers local debug seats
  const lastPhone = {};        // seat -> last state sent
  const lastPhonePid = {};     // seat -> playerId that state was made for
  const lobbyKey = {};
  const wasConnected = {};

  const safe = (fn, fallback = undefined) => { try { return fn(); } catch (e) { return fallback; } };
  const seatOf = (n) => (link.seats && link.seats[n - 1]) || { seat: n, playerId: null, name: '', connected: false, calibration: null, sensor: null, local: false };
  const seated = (n) => !!seatOf(n).playerId;
  const seatedSeats = () => [1, 2].filter(seated);
  const nameFor = (n) => seatOf(n).name || `Player ${n}`;
  const colorFor = (n) => SEAT_COLORS[n] || '#ffffff';

  function calibrationFor(n) {
    const s = seatOf(n);
    const mine = localCal[n];
    if (mine && mine.playerId === s.playerId) return mine.calibration;
    return s.calibration || DEFAULT_CALIBRATION;
  }
  const isCalibrated = (n) => (calibrationFor(n).swings || 0) > 0;

  function figureFor(n) {
    if (!createFigure || !capture || capture.status !== 'running') return null;
    if (!(n in figures)) {
      figures[n] = safe(() => {
        const f = createFigure({ color: colorFor(n) });
        f.setVisible(false);
        world.scene.add(f.group);
        return f;
      }, null);
    }
    return figures[n];
  }

  function send(n, state) {
    const full = { screen: SCREEN.WAITING, armed: false, title: '', lines: [], club: null, buttons: [], accent: colorFor(n), ...state };
    lastPhone[n] = full;
    lastPhonePid[n] = seatOf(n).playerId;
    if (seated(n)) link.sendState(n, full);
  }

  const stroke = createStroke({
    link, world, capture, ui, audio, cameras, api, send, calibrationFor, colorFor, nameFor, figureFor, now, clubTrack,
    onSwingSamples: (s) => { lastSwing = s; },
  });

  // ---------- lobby ----------

  function sensorText(s) {
    if (!s.playerId) return 'Scan the code to join.';
    if (s.local) return 'Keyboard player.';
    if (!s.connected) return 'Phone is reconnecting. The seat is kept.';
    const m = s.sensor;
    if (!m || m.motion === 'pending') return 'Tap Start on the phone.';
    if (m.motion === 'denied') return 'Motion access was refused on the phone.';
    if (m.motion === 'unsupported') return 'This phone has no motion sensors.';
    if (!m.rateHz) return 'No motion data from this phone yet.';
    const parts = [`Sensors ready at ${fix(m.rateHz)} Hz.`];
    if (!m.hasGyro) parts.push('No gyroscope.');
    if (!m.wakeLock) parts.push('Keep the screen on.');
    return parts.join(' ');
  }

  function renderLobby() {
    const session = link.session;
    let typedUrl = '';
    if (session && session.primaryUrl) {
      typedUrl = safe(() => `${new URL(session.primaryUrl).origin}/j/${session.code}`, session.primaryUrl);
    }
    const n = seatedSeats().length;
    readCamera();
    ui.setLobby({
      code: session ? session.code : '',
      joinUrl: session ? session.primaryUrl : '',
      typedUrl,
      offline: !!link.offline,
      seats: [1, 2].map((i) => {
        const s = seatOf(i);
        return { seat: i, name: s.playerId ? nameFor(i) : '', seated: !!s.playerId, connected: !!s.connected, local: !!s.local,
          color: colorFor(i), sensorText: sensorText(s), calibrated: isCalibrated(i),
          selected: debug && selectedSeat === i };
      }),
      courses: safe(() => api.listCourses(), null) || FALLBACK_COURSES,
      canRange: n >= 1,
      canCourse: n >= 2,
      camera,
      // The optional camera phone: its own join link (never a seat) and one status sentence.
      camUrl: cameraJoinUrl ? safe(() => cameraJoinUrl(session), null) || '' : '',
      camLine: (camLineShown = camLine()),
    });
    showCamera();
  }

  // The body camera can change at any time: a camera phone joins or drops, the laptop camera starts late.
  // So nothing from boot is kept. This reads the capture as it is now.
  function readCamera() {
    const origin = capture ? safe(() => capture.origin, null) : null;
    if (origin === 'phone') {
      camera = { ok: true, phone: true, text: safe(() => capture.setupLine, '') || PHONE_LINE };
    } else if (capture && capture.status === 'running' && capture.source === 'camera') {
      camera = { ok: true, phone: false, text: WEBCAM_LINE };
    } else {
      camera = { ok: false, phone: false, text: cameraWhy };
    }
    return camera;
  }

  // Read the picture element every time, never from a cache. A camera phone sends no video:
  // its preview is a small canvas with the live skeleton.
  function showCamera() {
    readCamera();
    const el = !capture ? null : camera.phone ? safe(() => capture.previewEl, null) : safe(() => capture.videoEl, null);
    ui.setCamera({ videoEl: el, ...camera, text: cameraText() });
  }

  // The setup line, plus the live framing check while the camera runs ("Step back. Your feet are out of view.").
  function cameraText() {
    return camera.ok && framingText ? `${camera.text} ${framingText}` : camera.text;
  }

  // One sentence about the camera phone for the lobby.
  function camLine() {
    const p = capture ? safe(() => capture.phone, null) : null;
    if (!p) return '';
    if (p.live) {
      const st = p.status || {};
      const cam = Math.round(st.camFps || 0), track = Math.round(st.trackFps || 0);
      return cam > 0 ? `Camera phone connected. ${cam} frames a second, tracking ${track}.` : 'Camera phone connected.';
    }
    if (p.connected) return 'Camera phone is connecting.';
    return capture.status === 'running' && capture.source === 'camera' ? 'No camera phone. The laptop camera is used.' : 'No camera phone.';
  }

  const PHONE_FRAMING = { ok: 'Good. Stay there.', partial: 'Part of the body is out of view.', none: 'No one in view.' };

  function checkFraming(dt) {
    framingClock += dt;
    if (framingClock < 0.5) return;
    framingClock = 0;
    if (!capture) return;
    const was = camera;
    readCamera();
    let text = '';
    if (camera.phone) {
      // the phone checks the framing itself and reports the result in its status
      const st = safe(() => capture.phone.status, null);
      text = (st && PHONE_FRAMING[st.framing]) || '';
    } else if (camera.ok && typeof capture.framing === 'function') {
      const f = safe(() => capture.framing(), null);
      text = f && f.message ? f.message : '';
    }
    const line = camLine();
    if (line !== camLineShown) { framingText = text; renderLobby(); return; }
    if (text === framingText && was.ok === camera.ok && was.phone === camera.phone && was.text === camera.text) return;
    framingText = text;
    showCamera();
  }

  function syncLobbyPhones() {
    for (const i of [1, 2]) {
      const s = seatOf(i);
      const key = s.playerId ? `${s.playerId}:${s.connected}:${isCalibrated(i)}` : '';
      if (key === lobbyKey[i]) continue;
      lobbyKey[i] = key;
      if (!s.playerId) continue;
      send(i, { screen: SCREEN.LOBBY, title: 'You are in', buttons: [],
        lines: [`Seat ${i}.`, isCalibrated(i) ? 'Calibrated.' : 'Not calibrated yet.', 'Watch the laptop.'] });
    }
  }

  function toLobby() {
    stroke.end();
    view = 'lobby';
    cal = null; range = null; round = null;
    busy = false;
    holeLoaded = false;
    for (const i of [1, 2]) { lobbyKey[i] = null; safe(() => world.setBall(i, null)); }
    safe(() => world.clearTrails());
    safe(() => world.setGreenGrid(false));
    ui.showScorecard(null);
    ui.setCalibrate(null);
    ui.setRangeHistory(null);
    ui.setView('lobby');
    renderLobby();
    syncLobbyPhones();
  }

  // ---------- calibration ----------

  const readyLine = (n) => (seatOf(n).local ? 'Press Enter for Ready.' : 'Press Ready on the phone.');

  function calPanel(message) {
    ui.setCalibrate({ name: nameFor(cal.seat), color: colorFor(cal.seat), message,
      swings: cal.results.map((r) => speed(r.rawHeadSpeed)) });
  }

  function calTurn() {
    stroke.begin({ kind: 'calibrate', seat: cal.seat, swingNo: cal.results.length + 1,
      onPhase: (phase) => {
        if (phase === 'armed') calPanel('Take your grip. Hold still, then make your normal full swing.');
        else if (phase === 'turn') calPanel(readyLine(cal.seat));
      },
      onSwing: (result) => {
        cal.results.push(result);
        if (cal.results.length < 3) { calTurn(); return; }
        let c = safe(() => api.computeCalibration(cal.results), null);
        if (!c) { ui.toast('The calibration module is not ready.'); toLobby(); return; }
        c = { ...c, updatedAt: c.updatedAt || new Date().toISOString() };
        localCal[cal.seat] = { playerId: seatOf(cal.seat).playerId, calibration: c };
        safe(() => link.setCalibration(cal.seat, c));
        cal.doneIn = 3;
        calPanel(`Done. Speed scale ${fix(c.speedScale, 2)}. ${c.handed === 'L' ? 'Left handed.' : 'Right handed.'}`);
        send(cal.seat, { screen: SCREEN.CALIBRATE, title: 'Calibrated', lines: ['Watch the laptop.'], buttons: [] });
      } });
  }

  function startCalibration(seat) {
    if (view !== 'lobby' || !seated(seat)) return;
    view = 'calibrate';
    cal = { seat, results: [], doneIn: null };
    selectedSeat = seat;
    calPanel(readyLine(seat));
    calTurn();
  }

  // ---------- shared hole loading ----------

  async function loadHole(course, hole) {
    busy = true;
    ui.setPrompt('Loading.', 'soft');
    try {
      const terrain = api.createTerrain(course, hole);
      await world.loadHole(course, hole, terrain);
      world.setWind(hole.wind);
      world.clearTrails();
      cameras.setTerrain(terrain);
      // A new hole may rebuild the scene. Put the figures back.
      for (const f of Object.values(figures)) if (f) safe(() => world.scene.add(f.group));
      holeLoaded = true;
      return terrain;
    } finally {
      busy = false;
      ui.setPrompt(null);
    }
  }

  // ---------- driving range ----------

  async function startRange() {
    if (view !== 'lobby' || busy || seatedSeats().length < 1) return;
    let r, terrain;
    try {
      r = api.getRange();
      ui.setView('play');
      terrain = await loadHole(r.course, r.hole);
    } catch (e) {
      ui.setView('lobby');
      ui.toast('The driving range is not ready.');
      return;
    }
    const hole = r.hole;
    const tee = hole.tees[0].pos;
    // Straight down the middle of the range. The pin is the 50 m target, which sits left of the middle,
    // so aiming at it sent a driver toward the left edge.
    const b = hole.bounds;
    const aim = b ? bearingBetween(tee, [(b.minX + b.maxX) / 2, b.minZ]) : bearingBetween(tee, hole.pin);
    view = 'range';
    range = { course: r.course, hole, terrain, tee: [tee[0], terrain.heightAt(tee[0], tee[1]), tee[1]], baseAim: aim,
      perSeat: { 1: { clubId: 'DR', aimDeg: aim }, 2: { clubId: 'DR', aimDeg: aim } }, history: [], shots: 0 };
    ui.setHole({ title: 'Driving range', sub: r.course.name || '' });
    ui.setRangeHistory([]);
    renderPlayers();
    const first = seated(selectedSeat) ? selectedSeat : seatedSeats()[0];
    rangeTurn(first);
  }

  function rangeTurn(seat) {
    const R = range;
    const mine = R.perSeat[seat];
    stroke.begin({ kind: 'play', mode: 'range', seat, pos: R.tee.slice(), course: R.course, hole: R.hole, terrain: R.terrain,
      strokeNumber: R.shots + 1, clubId: mine.clubId, aimDeg: mine.aimDeg, baseAimDeg: R.baseAim, holdS: 3.5,
      onChange: (c) => { mine.clubId = c.clubId; mine.aimDeg = c.aimDeg; },
      onPhase: (phase) => {
        renderPlayers();
        for (const o of seatedSeats()) if (o !== seat) rangeOther(o, phase, seat);
      },
      onStop: (b) => {
        R.shots += 1;
        const L = b.shot.launch;
        R.history.unshift({ n: R.shots, name: nameFor(seat), color: colorFor(seat), club: getClub(b.clubId).name,
          head: fix(b.result.headSpeed, 1), ball: fix(L.ballSpeed, 1), launch: fix(L.launchDeg, 1), spin: fix(L.spinRpm),
          f2p: side(b.result.faceToPathDeg), carry: fix(b.shot.carryM), total: fix(b.shot.totalM), offline: side(b.shot.offlineM, 0, ' m') });
        if (R.history.length > 10) R.history.length = 10;
        ui.setRangeHistory(R.history);
        // Keep the last 10 trails under their own ids. The seat trail is reused for the next shot.
        const ok = safe(() => { world.setTrail(`range-${R.shots % 10}`, b.shot.points, { color: colorFor(seat) }); return true; }, false);
        if (ok) safe(() => world.setTrail(seat, null));
        return { phoneTitle: b.result.isPutt ? `Rolled ${metres(b.shot.totalM, 1)}` : `Carry ${metres(b.shot.carryM)}` };
      },
      onDone: () => { if (range === R) rangeTurn(seated(seat) ? seat : seatedSeats()[0] || seat); } });
  }

  // What the player who is not on the tee sees on the range.
  function rangeOther(o, phase, seat) {
    if (phase === 'turn') {
      const club = getClub(range.perSeat[o].clubId);
      send(o, { screen: SCREEN.TURN, title: 'Driving range', lines: ['Press Ready to take the tee.'],
        club: { id: club.id, name: club.name }, buttons: [BUTTON.AIM, BUTTON.CLUB, BUTTON.READY] });
    } else if (phase === 'armed' || phase === 'flight') {
      send(o, { screen: SCREEN.WAITING, title: 'Wait', lines: [`${nameFor(seat)} is on the tee.`], buttons: [] });
    }
  }

  function rangeButton(msg) {
    if (!seated(msg.seat)) return;
    if (msg.seat !== stroke.seat && stroke.phase === 'turn') rangeTurn(msg.seat);
    stroke.button(msg);
  }

  // ---------- course round ----------

  async function startRound(courseId) {
    if (view !== 'lobby' || busy) return;
    if (seatedSeats().length < 2) { ui.toast('A course needs two players.'); return; }
    let course;
    try {
      course = api.getCourse(courseId);
      const players = [1, 2].map((i) => ({ seat: i, playerId: seatOf(i).playerId, name: nameFor(i) }));
      round = { course, state: createRound(course, players), terrain: null, phase: 'load', final: false };
      view = 'round';
      ui.setView('play');
      await beginHole(0);
    } catch (e) {
      round = null;
      view = 'lobby';
      ui.setView('lobby');
      ui.toast('This course is not ready.');
    }
  }

  async function beginHole(index) {
    const R = round;
    const hole = R.course.holes[index];
    R.phase = 'load';
    stroke.end();
    ui.showScorecard(null);
    ui.setHole({ title: `Hole ${hole.number}`, sub: `Par ${hole.par}. ${fix(hole.lengthM)} m.`, name: hole.name || '', course: R.course.name });
    const terrain = await loadHole(R.course, hole);
    if (round !== R) return;
    R.terrain = terrain;
    startHole(R.state, index, terrain);
    for (const p of R.state.players) world.setBall(p.seat, R.state.balls[p.seat].pos, { color: colorFor(p.seat) });
    renderPlayers();
    R.phase = 'flyover';
    R.flyoverAt = now();
    cameras.flyover(hole.centerline, 6);
    ui.setPrompt(`Hole ${hole.number}. Par ${hole.par}. ${fix(hole.lengthM)} m.`, 'title');
    for (const p of R.state.players) {
      send(p.seat, { screen: SCREEN.WAITING, title: `Hole ${hole.number}`, lines: [`Par ${hole.par}. ${fix(hole.lengthM)} m.`], buttons: [BUTTON.OK] });
    }
  }

  function roundTurn() {
    const R = round;
    const st = R.state;
    const seat = nextToPlay(st);
    if (seat == null) { showCard(); return; }
    R.phase = 'play';
    const hole = R.course.holes[st.holeIndex];
    const ball = st.balls[seat];
    renderPlayers(seat);
    stroke.begin({ kind: 'play', mode: 'course', seat, pos: ball.pos.slice(), course: R.course, hole, terrain: R.terrain,
      strokeNumber: ball.strokes + 1, holdS: 5,
      onPhase: (phase) => {
        if (phase !== 'turn') return;
        for (const p of st.players) {
          if (p.seat !== seat) send(p.seat, { screen: SCREEN.WAITING, title: 'Wait', lines: [`${nameFor(seat)} is playing.`], buttons: [] });
        }
      },
      onStop: (b) => {
        const out = applyShot(st, seat, b.shot);
        const name = nameFor(seat);
        let banner = null;
        let kind = null;
        let phoneTitle = null;
        if (out.holed) {
          const label = scoreName(out.strokes, hole.par);
          banner = `In the hole. ${label} for ${name}.`;
          kind = 'good';
          phoneTitle = `${label}.`;
          world.setBall(seat, null);
        } else if (out.pickedUp) {
          banner = `Stroke limit reached. ${name} picks up and scores ${out.strokes}.`;
          kind = 'bad';
          phoneTitle = 'Ball picked up.';
          world.setBall(seat, null);
        } else if (b.shot.outcome === 'water') {
          banner = 'In the hazard. One penalty stroke. Drop near where it went in.';
          kind = 'bad';
          phoneTitle = 'Penalty. Drop.';
        } else if (b.shot.outcome === 'ob') {
          banner = 'Out of bounds. One penalty stroke. Play again from the same spot.';
          kind = 'bad';
          phoneTitle = 'Out of bounds.';
        }
        renderPlayers(seat);
        return { banner, kind, phoneTitle };
      },
      onDone: () => {
        if (round !== R) return;
        const ball2 = st.balls[seat];
        if (!ball2.holed && !ball2.pickedUp) world.setBall(seat, ball2.pos, { color: colorFor(seat) });
        if (holeFinished(st)) showCard(); else roundTurn();
      } });
  }

  function cardData() {
    const R = round;
    const card = scorecard(R.state);
    return { players: card.players.map((p) => ({ ...p, name: nameFor(p.seat), color: colorFor(p.seat), toParText: toPar(p.toPar) })),
      pars: card.pars, leader: card.leader, holeNumbers: R.course.holes.map((h) => h.number), courseName: R.course.name };
  }

  function showCard() {
    const R = round;
    const st = R.state;
    stroke.end();
    R.phase = 'card';
    R.final = st.finished;
    const data = cardData();
    const hole = R.course.holes[st.holeIndex];
    let title = `Hole ${hole.number} done`;
    let result = null;
    if (R.final) {
      const w = winner(st);
      title = 'Final result';
      result = w == null ? 'It is a tie.' : `${nameFor(w)} wins.`;
      audio.holed();
    }
    ui.showScorecard({ ...data, title, result, final: R.final,
      hint: R.final ? 'Press OK on a phone or Enter to go back to the lobby.' : 'Press OK on a phone or Enter for the next hole.' });
    for (const p of data.players) {
      const other = data.players.find((q) => q.seat !== p.seat);
      const lines = [`You: ${p.total} (${p.toParText}).`];
      if (other) lines.push(`${other.name}: ${other.total} (${other.toParText}).`);
      if (result) lines.push(result);
      send(p.seat, { screen: SCREEN.RESULT, title, lines, buttons: [BUTTON.OK] });
    }
    renderPlayers();
  }

  function roundButton(msg) {
    const R = round;
    if (R.phase === 'flyover') {
      // Both players tap OK on the scorecard. The second tap lands here a moment after the hole
      // has loaded and must not skip the flyover it has not even seen.
      if (now() - R.flyoverAt < FLYOVER_GUARD_MS) return;
      if (msg.id === BUTTON.OK || msg.id === BUTTON.READY) { R.phase = 'play'; ui.setPrompt(null); roundTurn(); }
    } else if (R.phase === 'card') {
      if (msg.id !== BUTTON.OK) return;
      if (R.final) toLobby();
      else beginHole(R.state.holeIndex + 1).catch(() => { ui.toast('The next hole is not ready.'); toLobby(); });
    } else if (R.phase === 'play') {
      stroke.button(msg);
    }
  }

  function renderPlayers(active = null) {
    if (view === 'round' && round) {
      const st = round.state;
      const card = scorecard(st);
      ui.setPlayers(card.players.map((p) => {
        const ball = st.balls[p.seat];
        const live = ball && !ball.holed && !ball.pickedUp;
        return { seat: p.seat, name: nameFor(p.seat), color: colorFor(p.seat), connected: seatOf(p.seat).connected,
          active: (active ?? stroke.seat) === p.seat && round.phase === 'play',
          main: `${p.total + (live ? ball.strokes : 0)}`, sub: toPar(p.toPar),
          note: !ball ? '' : ball.holed ? `Holed in ${ball.strokes}` : ball.pickedUp ? 'Picked up' : `Strokes ${ball.strokes}` };
      }));
    } else if (view === 'range' || range) {
      ui.setPlayers(seatedSeats().map((i) => ({ seat: i, name: nameFor(i), color: colorFor(i), connected: seatOf(i).connected,
        active: stroke.seat === i, main: '', sub: '', note: stroke.seat === i ? 'On the tee' : '' })));
    }
  }

  // ---------- events ----------

  function onButton(msg) {
    audio.unlock();
    if (!msg || busy) return;
    if (view === 'calibrate') { if (cal && cal.doneIn == null) stroke.button(msg); }
    else if (view === 'range') rangeButton(msg);
    else if (view === 'round') roundButton(msg);
  }

  function onSamples(msg) {
    if (view === 'lobby' || !msg || !Array.isArray(msg.s)) return;
    stroke.samples(msg);
  }

  function onSeat(seat) {
    if (!seat) return;
    const i = seat.seat;
    const back = seat.connected && wasConnected[i] === false;
    wasConnected[i] = !!seat.connected;
    if (view === 'lobby') { renderLobby(); syncLobbyPhones(); return; }
    renderPlayers();
    if (view === 'calibrate' && cal && cal.seat === i && !seat.playerId) { toLobby(); return; }
    // The server replays its cached state on resume. Sending it again covers a state that changed while the phone was away.
    const fresh = !!seat.playerId && (!lastPhone[i] || lastPhonePid[i] !== seat.playerId);
    if (fresh && view === 'range' && range) {
      // A phone that joins while the range is open. Without this it had no Ready button until
      // the player on the tee swung or the range was opened again.
      const ph = stroke.phase;
      if (stroke.seat === i) stroke.refreshTurn();
      else if (ph === 'armed' || ph === 'flight') rangeOther(i, ph, stroke.seat);
      else rangeOther(i, 'turn', stroke.seat);
      return;
    }
    if (back && lastPhone[i] && seat.playerId) link.sendState(i, lastPhone[i]);
    if (!seat.connected && stroke.seat === i && seat.playerId) ui.toast(`${nameFor(i)}'s phone is reconnecting. The seat is kept.`);
  }

  function onSession() {
    for (const i of [1, 2]) lobbyKey[i] = null;
    if (view === 'lobby') { renderLobby(); syncLobbyPhones(); }
  }

  const unsubs = [
    link.on('button', onButton),
    link.on('samples', onSamples),
    link.on('seat', onSeat),
    link.on('session', onSession),
    link.on('status', (s) => ui.setConnection(!!(s && s.connected) || !!link.offline, !!(s && s.replaced))),
  ];

  ui.handlers = {
    kick: (seat) => { if (view === 'lobby') { delete localCal[seat]; link.kick(seat); } },
    calibrate: (seat) => startCalibration(seat),
    cancelCalibrate: () => { if (view === 'calibrate') toLobby(); },
    pickMode: (id) => { audio.unlock(); if (id === 'range') startRange(); else startRound(id); },
    newSession: () => { if (view === 'lobby') link.newSession(); },
    quit: () => { if (view !== 'lobby' && !busy) toLobby(); },
  };

  async function startCamera() {
    if (!capture) { camera = { ok: false, text: 'Body capture is not ready. The game works without it.' }; return; }
    let res = await Promise.resolve().then(() => capture.start({ source: 'camera' })).catch(() => ({ ok: false, reason: 'model_failed' }));
    // The answer is only used for the text shown while no camera runs. Whether there is a camera is asked
    // again at every swing and every lobby draw (capture.status), because a camera phone can join later.
    if (res && res.ok) {
      cameraWhy = 'Camera is starting.';
    } else if (debug) {
      res = await Promise.resolve().then(() => capture.start({ source: 'synthetic' })).catch(() => ({ ok: false }));
      cameraWhy = res && res.ok ? 'No camera. Debug mode uses a canned body swing.' : 'No camera. Body replay is off.';
    } else {
      const why = res && res.reason === 'denied' ? 'Camera access was refused.' : res && res.reason === 'no_camera' ? 'No camera found.' : 'Body tracking did not start.';
      cameraWhy = `${why} The game works without the body replay.`;
    }
    safe(() => capture.setActive(false));
    readCamera();
    if (view === 'lobby') renderLobby();
  }

  // A camera phone that joins or drops changes the source without a new start().
  if (capture && typeof capture.onSourceChange === 'function') {
    unsubs.push(capture.onSourceChange(() => {
      framingText = '';
      if (view === 'lobby') renderLobby();
    }));
  }

  function start() {
    ui.setView('lobby');
    renderLobby();
    syncLobbyPhones();
    return startCamera();
  }

  function update(dt) {
    stroke.update(dt);
    if (view === 'lobby') checkFraming(dt);
    if (view === 'calibrate' && cal && cal.doneIn != null) {
      cal.doneIn -= dt;
      if (cal.doneIn <= 0) toLobby();
    }
    if (view === 'round' && round && round.phase === 'flyover' && !cameras.flying && !busy) {
      round.phase = 'play';
      ui.setPrompt(null);
      roundTurn();
    }
    for (const f of Object.values(figures)) if (f) safe(() => f.update(dt));
    if (holeLoaded) cameras.update(dt);
  }

  // Update, then draw the world and the replay inset.
  function frame(dt) {
    update(dt);
    if (!holeLoaded || view === 'lobby') return;
    // At the next address the replay figure of the last swing is shown in the inset only. In the
    // main view it stood on the aim line and hid the target.
    const rep = stroke.replay;
    const hideMain = !!rep && stroke.phase === 'turn' && !!rep.figure.group && rep.figure.group.visible;
    if (hideMain) rep.figure.group.visible = false;
    world.render(dt);
    if (hideMain) rep.figure.group.visible = true;
    if (!rep) return;
    const rect = ui.insetRect();
    if (!rect || rect.w < 4 || rect.h < 4) return;
    if (!insetCam) { insetCam = safe(() => world.camera.clone(), null); safe(() => insetCam.clearViewOffset()); }
    if (!insetCam) return;
    insetClock += dt;
    const center = safe(() => { const p = rep.figure.group.position; return [p.x, p.y, p.z]; }, null);
    cameras.inset(insetCam, { ...rep, center }, Math.floor(insetClock / 5) % 2 === 0 ? 'face' : 'line');
    insetCam.aspect = rect.w / rect.h;
    safe(() => insetCam.updateProjectionMatrix());
    safe(() => world.renderInset(insetCam, rect));
  }

  return {
    start, update, frame, toLobby, startRange, startRound, startCalibration,
    disarm: () => stroke.disarm('Stopped. Press Ready again.'),
    toggleDetail: () => ui.toggleShotDetail(),
    selectSeat(n) { if (n === 1 || n === 2) { selectedSeat = n; if (view === 'lobby') renderLobby(); } },
    // What the keyboard needs to know.
    context() {
      const inPlay = view === 'round' && round && round.phase === 'play';
      const seat = inPlay || view === 'calibrate' ? (stroke.seat ?? selectedSeat) : selectedSeat;
      let clubId = 'DR';
      if (stroke.seat === seat && stroke.clubId) clubId = stroke.clubId;
      else if (view === 'range' && range) clubId = range.perSeat[seat].clubId;
      const wantsOk = (view === 'round' && round && (round.phase === 'card' || round.phase === 'flyover')) || stroke.phase === 'hold';
      return { view, seat, clubId, phase: stroke.phase, wantsOk: !!wantsOk, lastSwing, handed: calibrationFor(seat).handed || 'R' };
    },
    get view() { return view; },
    get round() { return round; },
    get range() { return range; },
    get stroke() { return stroke; },
    dispose() { for (const u of unsubs) if (typeof u === 'function') u(); },
  };
}
