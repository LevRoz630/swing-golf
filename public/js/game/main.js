// Owner: game-ui. Boot of the host page. See SPEC.md section 10.1.
// Other owners' modules are loaded one by one, so a module that is missing or broken turns one feature off, not the page.

import { createGame } from './game.js';
import { createUi } from './ui.js';
import { createCameras } from './cameras.js';
import { createAudio } from './audio.js';
import { createDebugInput } from './debug-input.js';
import { createLocalLink } from './local-link.js';

const debug = new URLSearchParams(location.search).get('debug') === '1';
const ui = createUi();
const problems = [];

async function load(path, names) {
  let mod = {};
  try { mod = await import(path); } catch (e) { console.error(`Could not load ${path}`, e); problems.push(path); }
  const out = {};
  for (const n of names) {
    out[n] = typeof mod[n] === 'function' ? mod[n] : () => { throw new Error(`not ready: ${n}`); };
  }
  return out;
}

// Stands in when the 3D world cannot start, so the lobby and the flow still work.
function nullWorld() {
  const cam = { position: { set() {} }, lookAt() {}, clone() { return null; } };
  const base = { scene: { add() {}, remove() {} }, camera: cam, renderer: null, loadHole: async () => {} };
  return new Proxy(base, { get: (t, k) => (k in t ? t[k] : () => {}) });
}

async function boot() {
  const [render, net, cap, fig, det, calib, synth, launch, flight, course, terrain, metrics, camPhone] = await Promise.all([
    load('../render/world.js', ['createWorld']),
    load('../net/host-link.js', ['createHostLink']),
    load('../body/capture.js', ['createBodyCapture']),
    load('../body/figure.js', ['createFigure', 'clubTrackFromSamples']),
    load('../swing/detector.js', ['createSwingDetector']),
    load('../swing/calibration.js', ['computeCalibration']),
    load('../swing/synth.js', ['generateSwing']),
    load('../physics/launch.js', ['computeLaunch']),
    load('../physics/flight.js', ['simulateShot']),
    load('../course/index.js', ['listCourses', 'getCourse', 'getRange']),
    load('../course/terrain.js', ['createTerrain']),
    load('../body/metrics.js', ['computeBodyMetrics']),
    load('../camera/remote-capture.js', ['withCameraPhone', 'cameraJoinUrl']),
  ]);

  const canvas = document.getElementById('world');
  let world;
  try { world = render.createWorld(canvas); } catch (e) { console.error(e); world = nullWorld(); problems.push('3D world'); }
  let link;
  try { link = net.createHostLink(); } catch (e) { console.error(e); link = createLocalLink(); problems.push('server link'); }
  let capture = null;
  try { capture = cap.createBodyCapture(); } catch (e) { console.error(e); }
  // A spare phone on a stand can be the body camera (SPEC-NOTES, camera-phone part). The wrapper has the same
  // interface as the laptop capture and prefers the phone while it is connected. Use it everywhere from here on.
  if (capture) {
    const webcam = capture;
    try {
      capture = camPhone.withCameraPhone(webcam, { link });
      // The wrapper does not pass the laptop framing check through. The lobby still wants it for the webcam.
      if (typeof webcam.framing === 'function') capture.framing = () => (capture.origin === 'phone' ? null : webcam.framing());
    } catch (e) { console.error(e); capture = webcam; }
  }

  const audio = createAudio();
  const cameras = createCameras(world.camera);
  const api = { ...det, ...calib, ...launch, ...flight, ...course, ...terrain, ...metrics };
  const game = createGame({ link, world, capture, ui, audio, cameras, api, debug, createFigure: fig.createFigure,
    clubTrack: fig.clubTrackFromSamples, cameraJoinUrl: camPhone.cameraJoinUrl });

  const input = createDebugInput({
    link, game, capture, debug, target: window, generateSwing: synth.generateSwing,
    fetchJson: (url) => fetch(url, { cache: 'no-store' }).then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); }),
    onStatus: (s) => ui.setDebug(s),
    download: (name, text) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    },
  });

  window.addEventListener('pointerdown', () => audio.unlock());
  window.addEventListener('keydown', () => audio.unlock());
  // The HUD covers the bottom of the screen, so the picture is shifted up a little: the ball at address stays in view.
  const resize = () => {
    try {
      const w = window.innerWidth, h = window.innerHeight;
      world.resize(w, h);
      if (world.camera.setViewOffset) world.camera.setViewOffset(w, h, 0, Math.round(h * 0.13), w, h);
    } catch (e) { /* world not ready */ }
  };
  window.addEventListener('resize', resize);
  resize();

  link.on('session', () => { input.fillSeats(); input.status(); });
  game.start();
  Promise.resolve().then(() => link.connect()).then(() => { input.fillSeats(); input.status(); })
    .catch((e) => { console.error(e); ui.toast('The server link did not start.'); });

  if (problems.length) ui.toast(`Not ready yet: ${problems.join(', ')}.`);

  let last = performance.now();
  function tick(t) {
    const dt = Math.min(0.1, Math.max(0, (t - last) / 1000));
    last = t;
    try {
      input.update();
      game.frame(dt);
    } catch (e) {
      console.error(e);
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);

  if (debug) window.swingGolf = { game, link, world, capture, input };
}

boot().catch((e) => {
  console.error(e);
  ui.fatal('Swing Golf could not start. Reload the page.');
});
