// End to end check of the camera phone wiring in the host page.
// Starts the real server, opens the real host page in headless Chromium, joins a fake camera client
// (the camera page's own link module, public/js/camera/cam-link.js, run in Node) and reads the lobby.
//
//   PW=/tmp/pw/node_modules/playwright-core CHROME=<chrome binary> PORT=8452 node docs/courses-review/check-camera-wiring.mjs

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import WebSocket from 'ws';
import { createCamLink } from '../../public/js/camera/cam-link.js';
import { syntheticFrame } from '../../scripts/check-camera-relay.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW || 'playwright-core');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = process.env.PORT || '8452';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const ok = (cond, what, extra = '') => { console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${what}${extra ? `  (${extra})` : ''}`); if (!cond) failed++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'swing-cam-'));
const server = spawn(process.execPath, ['-e', `import('${ROOT}/server/server.js').then((m) => m.startServer({ port: ${PORT}, certDir: '${tmp}/certs', dataDir: '${tmp}/data', log: () => {} }))`], { stdio: 'inherit' });
await sleep(1500);

const browser = await chromium.launch({ executablePath: process.env.CHROME,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-certificate-errors', '--no-sandbox'] });
class WS extends WebSocket { constructor(u) { super(u, { rejectUnauthorized: false }); } }

function fakeCamera(code, { fps = 30 } = {}) {
  const cam = createCamLink({ url: `wss://localhost:${PORT}/ws`, code, cameraId: 'fake-camera-1', name: 'Fake camera', WebSocketImpl: WS });
  cam.connect();
  let k = 0;
  const frames = setInterval(() => cam.queueFrame(syntheticFrame(performance.now(), k++)), 1000 / fps);
  const status = setInterval(() => cam.sendStatus({ camFps: fps, trackFps: fps - 2, settingsFps: fps, width: 720, height: 1280, delegate: 'GPU', model: 'lite',
    view: 'face_on', framing: 'ok', wakeLock: true, active: true, captureClock: true, rttMs: 2, visible: true }), 500);
  return { cam, stop() { clearInterval(frames); clearInterval(status); cam.close(); } };
}

try {
  // ---- 1. the normal page (no debug): no webcam in headless Chromium, so the phone is the only camera
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, ignoreHTTPSErrors: true });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`https://localhost:${PORT}/`);
  await page.waitForFunction(() => /^[A-Z2-9]{4}$/.test(document.getElementById('join-code').textContent), null, { timeout: 30000 });
  const code = await page.evaluate(() => document.getElementById('join-code').textContent);
  await page.waitForFunction(() => /camera|Camera|tracking/.test(document.getElementById('camera-text').textContent) && !/starting/.test(document.getElementById('camera-text').textContent), null, { timeout: 30000 });
  const lobby = () => page.evaluate(() => ({ text: document.getElementById('camera-text').textContent,
    preview: !!document.querySelector('#camera-box canvas.camera-phone-preview'), video: !!document.querySelector('#camera-box video'),
    boxShown: !document.getElementById('camera-box').classList.contains('hidden') }));
  let l = await lobby();
  console.log(`session ${code}. Before the camera phone joins: "${l.text}"`);
  ok(!l.preview, 'no phone preview before the phone joins');
  ok(/The game works without the body replay\.|Stand 2\.5 to 3 m/.test(l.text), 'lobby shows the laptop camera state');

  const fake = fakeCamera(code);
  await page.waitForFunction(() => !!document.querySelector('#camera-box canvas.camera-phone-preview'), null, { timeout: 15000 }).catch(() => {});
  await sleep(1200);
  l = await lobby();
  console.log(`After it joins: "${l.text}"`);
  ok(l.preview && l.boxShown, 'the phone preview canvas (capture.previewEl) is in the camera box');
  ok(!l.video, 'no video element while the phone is the source');
  ok(l.text.startsWith('Put the camera phone on a stand 3 to 4 m from the player at hip height.'), 'setup line is the camera phone one');
  ok(/Good\. Stay there\.$/.test(l.text), 'the phone framing result is shown after the setup line');
  const drawn = await page.evaluate(() => { const c = document.querySelector('#camera-box canvas.camera-phone-preview'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 1] > 180) n++; return n; });
  ok(drawn > 200, 'the preview shows the live skeleton', `${drawn} bright pixels`);

  fake.stop();
  await page.waitForFunction(() => !document.querySelector('#camera-box canvas.camera-phone-preview') || document.getElementById('camera-box').classList.contains('hidden'), null, { timeout: 15000 }).catch(() => {});
  l = await lobby();
  console.log(`After it drops: "${l.text}"`);
  ok(!l.boxShown || !l.preview, 'the preview is gone after the phone drops');
  ok(/The game works without the body replay\./.test(l.text), 'lobby is back to the laptop camera state');
  ok(errors.length === 0, 'no page errors', errors.slice(0, 3).join(' | '));
  await page.close();

  // ---- 2. debug page: what the game passes to ui.setLobby, and a swing recorded by the phone
  const dbg = await browser.newPage({ viewport: { width: 1280, height: 720 }, ignoreHTTPSErrors: true });
  dbg.on('pageerror', (e) => errors.push(String(e)));
  await dbg.goto(`https://localhost:${PORT}/?debug=1`);
  await dbg.waitForFunction(() => window.swingGolf && window.swingGolf.link.session, null, { timeout: 30000 });
  const code2 = await dbg.evaluate(() => window.swingGolf.link.session.code);
  const state = () => dbg.evaluate(async () => {
    const { capture, link } = window.swingGolf;
    const m = await import('/js/camera/remote-capture.js');
    return { origin: capture.origin, status: capture.status, source: capture.source, live: capture.phone.live, camUrl: m.cameraJoinUrl(link.session),
      own: capture.cameraUrl(), hasPreview: !!capture.previewEl, video: !!capture.videoEl, phoneStatus: capture.phone.status && capture.phone.status.camFps };
  });
  let s = await state();
  ok(typeof s.origin !== 'undefined' && s.origin !== 'phone', 'main.js uses the withCameraPhone wrapper (capture.origin exists)', `origin ${s.origin}`);
  ok(new RegExp(`/camera\\.html\\?c=${code2}$`).test(s.camUrl) && s.camUrl === s.own, 'camUrl is the camera join link', s.camUrl);
  const fake2 = fakeCamera(code2, { fps: 60 });
  await dbg.waitForFunction(() => window.swingGolf.capture.origin === 'phone', null, { timeout: 15000 }).catch(() => {});
  await sleep(1200);
  s = await state();
  ok(s.origin === 'phone' && s.status === 'running' && s.source === 'camera' && !s.video, 'phone is the source once it is connected', JSON.stringify(s));
  // a debug swing on the range: the body clip must come from the phone frames
  await dbg.evaluate(() => document.querySelector('[data-act="mode"][data-id="range"]').click());
  await dbg.waitForFunction(() => window.swingGolf.game.view === 'range' && window.swingGolf.game.stroke.phase === 'turn', null, { timeout: 30000 });
  await dbg.keyboard.press('Enter');
  await dbg.waitForFunction(() => window.swingGolf.game.stroke.phase === 'armed', null, { timeout: 5000 });
  await dbg.keyboard.down('Space'); await sleep(900); await dbg.keyboard.up('Space');
  await dbg.waitForFunction(() => ['flight', 'hold'].includes(window.swingGolf.game.stroke.phase), null, { timeout: 30000 });
  // the body clip is taken 0.2 s after the swing; wait for it instead of a fixed pause (a loaded machine is slow)
  await dbg.waitForFunction(() => !!window.swingGolf.game.stroke.replay, null, { timeout: 15000 }).catch(() => {});
  const rep = await dbg.evaluate(() => { const g = window.swingGolf; const r = g.game.stroke.replay; return { replay: !!r, phase: g.game.stroke.phase, origin: g.capture.origin, frames: g.capture.phone.stats.frames }; });
  ok(rep.replay && rep.origin === 'phone', 'a swing made while the phone is the source gets a body replay from its frames', JSON.stringify(rep));
  fake2.stop();
  await dbg.waitForFunction(() => window.swingGolf.capture.origin !== 'phone', null, { timeout: 15000 }).catch(() => {});
  s = await state();
  ok(s.origin !== 'phone', 'the wrapper falls back when the phone drops', `origin ${s.origin}, status ${s.status}`);
  ok(errors.length === 0, 'no page errors in debug mode', errors.slice(0, 3).join(' | '));
  await dbg.close();
} finally {
  await browser.close();
  server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? `FAILED: ${failed}` : 'PASS. The host page uses the camera phone when it is connected and falls back when it drops.');
process.exit(failed ? 1 : 0);
