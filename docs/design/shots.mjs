// Screenshot driver for Swing Golf. Not part of the repo.
//   node shots.mjs <outDir> [host|phone|all]
// Starts the server, drives the host page with two simulated phones, and the phone page in a mobile context.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const REPO = process.env.REPO || '/opt/workspace/worktrees/swing-golf-design';
const PORT = process.env.PORT || '8457';
const URL_ = `https://localhost:${PORT}`;
const OUT = path.resolve(process.argv[2] || 'out');
const WHAT = process.argv[3] || 'all';
const CHROME = fs.globSync(`${process.env.HOME}/.cache/ms-playwright/chromium-*/chrome-linux64/chrome`).sort().pop();
fs.mkdirSync(OUT, { recursive: true });

const { createFakePhone, loadFixture } = await import(`${REPO}/tools/fake-phone.mjs`);
const { BUTTON, SCREEN, TIMING } = await import(`${REPO}/public/js/shared/protocol.js`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(14, 19), ...a);

{
  const net = await import('node:net');
  const busy = await new Promise((r) => { const c = net.connect(Number(PORT), '127.0.0.1'); c.on('connect', () => { c.destroy(); r(true); }); c.on('error', () => r(false)); });
  if (busy) { console.error(`port ${PORT} is in use`); process.exit(2); }
}
const server = spawn('node', ['server/server.js'], { cwd: REPO, env: { ...process.env, PORT, NO_OPEN: '1' }, stdio: 'ignore' });
let browser = null;
server.on('exit', (c) => { if (!browser || browser.isConnected()) { console.error('SERVER EXITED', c); } });
const phones = [];
async function cleanup() {
  for (const p of phones) { try { p.stop(); } catch { /* gone */ } }
  if (browser) await browser.close().catch(() => {});
  server.kill('SIGTERM');
}
process.on('SIGINT', () => cleanup().then(() => process.exit(1)));

const HOST_SIZES = [[1920, 1080], [1366, 768]];
const PHONE_SIZES = [[375, 667], [412, 915]];
let n = 0;
async function snap(page, name, sizes) {
  n += 1;
  const id = String(n).padStart(2, '0');
  for (const [w, h] of sizes) {
    await page.setViewportSize({ width: w, height: h });
    await sleep(350);
    await page.screenshot({ path: path.join(OUT, `${id}-${name}-${w}.png`) });
  }
  log('shot', id, name);
}
const vis = (page, sel, timeout = 90000) => page.waitForSelector(sel, { state: 'visible', timeout });

// Press Ready on a simulated phone, then play a swing fixture through it.
async function arm(phone) {
  phone.press(BUTTON.READY, null);
  await phone.waitFor('armed', (on) => on, 15000);
}
async function stream(phone, fixture) {
  const fx = await loadFixture(URL_, fixture);
  if (fx.missing) log('fixture missing', fixture);
  const t0 = performance.now();
  const base = fx.samples[0][0];
  let i = 0;
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      const elapsed = performance.now() - t0;
      const batch = [];
      while (i < fx.samples.length && fx.samples[i][0] - base <= elapsed) {
        const s = fx.samples[i++].slice();
        s[0] = Math.round((t0 + (s[0] - base)) * 1e4) / 1e4;
        batch.push(s);
      }
      if (batch.length) phone.link.sendSamples(batch, fx.rateHz);
      if (i >= fx.samples.length) { clearInterval(timer); resolve(); }
    }, TIMING.SAMPLE_BATCH_MS);
  });
}
async function turnPhone(list, timeout = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const p = list.find((q) => q.state && q.state.screen === SCREEN.TURN && !q.state.armed);
    if (p) return p;
    await sleep(200);
  }
  throw new Error('no phone got a turn');
}

const CARD = (final) => ({
  title: final ? 'Final result' : 'Hole 4 done', result: final ? 'Ann wins.' : null, final,
  hint: final ? 'Press OK on a phone or Enter to go back to the lobby.' : 'Press OK on a phone or Enter for the next hole.',
  courseName: 'Skerry Head Links', holeNumbers: [1, 2, 3, 4, 5, 6, 7, 8, 9], pars: [4, 3, 5, 4, 4, 3, 4, 5, 3], leader: 1,
  players: [
    { seat: 1, name: 'Ann', color: '#ff9a3c', holes: final ? [4, 2, 5, 5, 4, 3, 3, 6, 3] : [4, 2, 5, 5, null, null, null, null, null],
      total: final ? 35 : 16, toPar: 0, toParText: 'E' },
    { seat: 2, name: 'Ben', color: '#5cc8ff', holes: final ? [5, 3, 4, 6, 4, 4, 4, 7, 1] : [5, 3, 4, 6, null, null, null, null, null],
      total: final ? 38 : 18, toPar: final ? 3 : 2, toParText: final ? '+3' : '+2' },
  ],
});
const BODY = [
  { label: 'Hip turn', value: '41°' }, { label: 'Shoulder turn', value: '88°' }, { label: 'X-factor', value: '47°' },
  { label: 'Hips at impact', value: '32°' }, { label: 'Sway', value: '6 cm' }, { label: 'Head move', value: '4 cm' },
];

async function host() {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1920, height: 1080 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => log('PAGEERROR', e.message));
  page.on('console', (m) => { if (m.type() === 'error') log('console', m.text().slice(0, 200)); });
  await page.goto(`${URL_}/`);
  await page.waitForFunction(() => /^[A-Z0-9]{4}$/.test(document.getElementById('join-code').textContent.trim()), null, { timeout: 60000 });
  const code = (await page.textContent('#join-code')).trim();
  log('code', code);
  await sleep(1500);
  await snap(page, 'host-lobby-empty', HOST_SIZES);

  const ann = createFakePhone({ url: URL_, code, name: 'Ann', id: 'shots-ann-0001', autoPlay: false });
  const ben = createFakePhone({ url: URL_, code, name: 'Ben', id: 'shots-ben-0002', autoPlay: false });
  phones.push(ann, ben);
  await ann.start();
  await ben.start();
  await sleep(1500);
  await snap(page, 'host-lobby-two-players', HOST_SIZES);

  // Calibration, one swing in.
  await page.click('[data-act="calibrate"][data-seat="1"]');
  await vis(page, '#calibrate');
  await sleep(600);
  await arm(ann);
  await stream(ann, 'driver-straight');
  await vis(page, '.cal-swing.done').catch(() => log('no calibration swing registered'));
  await sleep(400);
  await snap(page, 'host-calibration', HOST_SIZES);
  await page.click('[data-act="cancel-cal"]');
  await sleep(500);

  // Driving range.
  await page.click('[data-act="mode"][data-id="range"]');
  await vis(page, '#turn');
  await sleep(1500);
  await snap(page, 'host-range-turn', HOST_SIZES);
  let p = await turnPhone([ann, ben]);
  await arm(p);
  await sleep(500);
  await snap(page, 'host-range-armed', HOST_SIZES);
  await stream(p, 'driver-straight');
  await vis(page, '#flight');
  await sleep(1200);
  await snap(page, 'host-range-flight', HOST_SIZES);
  await vis(page, '#shot-full');
  await sleep(1200);
  await snap(page, 'host-range-numbers', HOST_SIZES);
  for (const fx of ['iron7-draw', 'driver-slice']) {
    p = await turnPhone([ann, ben]);
    await arm(p);
    await stream(p, fx);
    await vis(page, '#flight').catch(() => {});
    await page.waitForSelector('#flight', { state: 'hidden', timeout: 90000 }).catch(() => {});
    await sleep(1500);
  }
  await snap(page, 'host-range-history', HOST_SIZES);
  // The same panel with body numbers and the replay inset, fed with sample data.
  await page.evaluate(async (body) => {
    const { createUi } = await import('/js/game/ui.js');
    const ui = (window.__ui2 = window.__ui2 || createUi());
    const rows = (sel) => [...document.querySelectorAll(sel)].map((r) => ({ label: r.querySelector('span').textContent, value: r.querySelector('b').textContent }));
    ui.showShot({ clubName: 'Driver', isPutt: false, compact: [],
      swing: [{ label: 'Head speed', value: '41.3 m/s' }, { label: 'Face to path', value: '1.2° R' }, { label: 'Path', value: '2.1° L' },
        { label: 'Face', value: '0.9° L' }, { label: 'Attack', value: '-1.4°' }, { label: 'Tempo', value: '3.1 : 1' }],
      ball: [{ label: 'Ball speed', value: '61.0 m/s' }, { label: 'Smash', value: '1.48' }, { label: 'Launch', value: '12.6°' },
        { label: 'Spin', value: '2810 rpm' }, { label: 'Spin axis', value: '3.4° R' }, { label: 'Carry', value: '204 m' },
        { label: 'Total', value: '221 m' }, { label: 'Apex', value: '24.3 m' }, { label: 'Offline', value: '6.2 m R' }, { label: 'Landing', value: '38.1°' }],
      body, bodyNote: 'Low confidence', flags: ['Sensor hit its limit. Speed is an estimate.'] }, { compact: false });
    ui.setInset(true, { name: 'Ann', color: '#ff9a3c', large: true });
    void rows;
  }, BODY);
  await sleep(500);
  await snap(page, 'host-range-body-numbers', HOST_SIZES);
  await page.evaluate(() => { window.__ui2.setInset(false); });

  // Back to the lobby, then a course.
  await page.click('#quit');
  await sleep(300);
  await page.click('#quit');
  await vis(page, '#lobby');
  await sleep(800);
  await page.click('#modes [data-act="mode"]:nth-of-type(2)');
  await vis(page, '#prompt.kind-title');
  await sleep(2500);
  await snap(page, 'host-course-hole-title', HOST_SIZES);
  ann.press(BUTTON.OK, null);
  await vis(page, '#turn');
  await sleep(1500);
  await snap(page, 'host-course-turn', HOST_SIZES);
  p = await turnPhone([ann, ben]);
  await arm(p);
  await stream(p, 'driver-straight');
  await vis(page, '#flight');
  await sleep(1200);
  await snap(page, 'host-course-flight', HOST_SIZES);
  await vis(page, '#shot-compact');
  await sleep(800);
  await snap(page, 'host-course-numbers', HOST_SIZES);
  await page.keyboard.press('Tab');
  await sleep(500);
  await snap(page, 'host-course-numbers-detail', HOST_SIZES);
  await page.keyboard.press('Tab');
  await page.evaluate(async () => {
    const { createUi } = await import('/js/game/ui.js');
    const ui = (window.__ui2 = window.__ui2 || createUi());
    ui.setBanner('In the water. One penalty stroke.', 'bad');
    ui.setPrompt('Swing now. Back, then through.', 'go');
  });
  await sleep(400);
  await snap(page, 'host-course-banner-go', HOST_SIZES);
  await page.evaluate((card) => { window.__ui2.setBanner(null); window.__ui2.setPrompt(null); window.__ui2.showScorecard(card); }, CARD(false));
  await sleep(400);
  await snap(page, 'host-scorecard-hole', HOST_SIZES);
  await page.evaluate((card) => { window.__ui2.showScorecard(card); }, CARD(true));
  await sleep(400);
  await snap(page, 'host-scorecard-final', HOST_SIZES);
  await page.evaluate(() => { window.__ui2.showScorecard(null); });
  ann.stop(); ben.stop();
  await ctx.close();

  // Keyboard test mode lobby.
  const ctx2 = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1920, height: 1080 } });
  const dbg = await ctx2.newPage();
  await dbg.goto(`${URL_}/?debug=1`);
  await dbg.waitForFunction(() => /^[A-Z0-9]{4}$/.test(document.getElementById('join-code').textContent.trim()), null, { timeout: 60000 });
  await dbg.click('#new-session').catch(() => {});
  await sleep(2000);
  await snap(dbg, 'host-lobby-debug', HOST_SIZES);
  await ctx2.close();
}

async function phone() {
  const hostCtx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1366, height: 768 } });
  const hp = await hostCtx.newPage();
  await hp.goto(`${URL_}/`);
  await hp.waitForFunction(() => /^[A-Z0-9]{4}$/.test(document.getElementById('join-code').textContent.trim()), null, { timeout: 60000 });
  await hp.click('#new-session');
  await sleep(1500);
  const code = (await hp.textContent('#join-code')).trim();
  log('phone phase code', code);

  const mobile = { ignoreHTTPSErrors: true, viewport: { width: 375, height: 667 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36' };
  const ctx = await browser.newContext(mobile);
  const pg = await ctx.newPage();
  pg.on('pageerror', (e) => log('PHONE PAGEERROR', e.message));
  await pg.goto(`${URL_}/phone.html?c=${code}`);
  await vis(pg, '#join');
  await sleep(600);
  await snap(pg, 'phone-join', PHONE_SIZES);
  await pg.tap('#start');
  await sleep(400);
  await snap(pg, 'phone-join-message', PHONE_SIZES);
  await pg.fill('#name', 'Ann');
  await pg.tap('#start');
  await vis(pg, '#play');
  await sleep(1500);
  await snap(pg, 'phone-lobby', PHONE_SIZES);

  const ben = createFakePhone({ url: URL_, code, name: 'Ben', id: 'shots-ben-0002', autoPlay: false });
  phones.push(ben);
  await ben.start();
  await sleep(500);

  // A third phone finds both seats taken.
  const ctx3 = await browser.newContext(mobile);
  const p3 = await ctx3.newPage();
  await p3.goto(`${URL_}/phone.html?c=${code}`);
  await vis(p3, '#join');
  await p3.fill('#name', 'Cleo');
  ben.lock();
  await sleep(7000);
  await p3.tap('#start');
  await vis(p3, '#full').catch(() => log('full screen did not show'));
  await sleep(600);
  await snap(p3, 'phone-full', PHONE_SIZES);
  await ctx3.close();
  ben.unlock();
  await sleep(1500);

  await hp.click('[data-act="calibrate"][data-seat="1"]');
  await sleep(1200);
  await snap(pg, 'phone-calibrate', PHONE_SIZES);
  await hp.click('[data-act="cancel-cal"]');
  await sleep(500);

  await hp.click('[data-act="mode"][data-id="range"]');
  await vis(hp, '#turn');
  for (let i = 0; i < 4; i++) {
    if (await pg.isVisible('#ready')) break;
    if (ben.state && ben.state.screen === SCREEN.TURN) { await arm(ben); await stream(ben, 'iron7-straight'); await sleep(12000); }
    await sleep(1000);
  }
  await sleep(600);
  await snap(pg, 'phone-turn', PHONE_SIZES);
  await pg.evaluate(() => { document.getElementById('motion').hidden = false; });
  await snap(pg, 'phone-motion-sheet', PHONE_SIZES);
  await pg.evaluate(() => { document.getElementById('motion').hidden = true; });
  await pg.tap('#ready');
  await vis(pg, '#armed').catch(() => log('armed did not show'));
  await sleep(600);
  await snap(pg, 'phone-armed', PHONE_SIZES);
  await hp.keyboard.press('Escape');
  await sleep(600);
  await hp.click('#quit');
  await sleep(300);
  await hp.click('#quit');
  await vis(hp, '#lobby');
  await sleep(600);
  await hp.click('#modes [data-act="mode"]:nth-of-type(3)');
  await vis(hp, '#prompt.kind-title');
  await sleep(1500);
  await snap(pg, 'phone-hole-ok', PHONE_SIZES);
  // Connection lost.
  await ctx.setOffline(true);
  await sleep(4000);
  await snap(pg, 'phone-reconnecting', PHONE_SIZES);
  await ctx.setOffline(false);
  await ctx.close();

  const ctxc = await browser.newContext(mobile);
  const cam = await ctxc.newPage();
  await cam.goto(`${URL_}/camera.html`);
  await sleep(1200);
  await snap(cam, 'camera-setup', PHONE_SIZES);
  await ctxc.close();
  ben.stop();
  await hostCtx.close();
}

try {
  await sleep(1500);
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-certificate-errors'] });
  if (WHAT === 'all' || WHAT === 'host') await host();
  if (WHAT === 'all' || WHAT === 'phone') await phone();
  log('done');
} catch (e) {
  console.error('FAILED', e);
  process.exitCode = 1;
} finally {
  await cleanup();
}
