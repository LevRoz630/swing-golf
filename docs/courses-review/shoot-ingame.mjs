// In-game screenshots through the real game flow in keyboard test mode: address view with the HUD,
// a ball in flight, and the putt view with the slope grid. One course per run.
//   PORT=8451 node server/server.js &
//   PW=... CHROME=... node docs/courses-review/shoot-ingame.mjs --out docs/courses-review/ingame --course links

import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW || 'playwright-core');
const arg = (name, dflt = null) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const out = arg('out', 'docs/courses-review/ingame');
const course = arg('course', 'links');
const url = arg('url', `https://localhost:${process.env.PORT || 8451}/?debug=1`);
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ executablePath: process.env.CHROME,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-certificate-errors', '--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, ignoreHTTPSErrors: true });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(url);
await page.waitForFunction(() => window.swingGolf && window.swingGolf.link.seats.every((s) => s.playerId), null, { timeout: 60000 });
const shot = (name) => page.screenshot({ path: join(out, `${course}-${name}.jpg`), type: 'jpeg', quality: 82 });
const phase = (p, ms = 60000) => page.waitForFunction((q) => window.swingGolf.game.stroke.phase === q, p, { timeout: ms });

if (course === 'range') {
  await page.evaluate(() => document.querySelector('[data-act="mode"][data-id="range"]').click());
} else {
  // clicked from the page: at 1280 x 720 the debug panel lies over the third course button
  await page.evaluate((id) => document.querySelector(`[data-act="mode"][data-id="${id}"]`).click(), course);
  await page.waitForFunction(() => window.swingGolf.game.round && window.swingGolf.game.round.phase === 'flyover', null, { timeout: 60000 });
  await sleep(2600);
  await shot('1-flyover');
  await sleep(1200);
  await page.keyboard.press('Enter');
}
await phase('turn');
await sleep(2500);
await shot('2-address');
await page.keyboard.press('Enter');
await phase('armed');
await page.keyboard.down('Space'); await sleep(1350); await page.keyboard.up('Space');
await phase('flight');
await sleep(2600);
await shot('3-flight');
await phase('hold', 90000);
await sleep(400);
await shot('4-landed');
if (course !== 'range') {
  // put both balls on the green before the next turn starts, then let the hold run out
  await page.evaluate(() => {
    const g = window.swingGolf.game, st = g.round.state, hole = g.round.course.holes[st.holeIndex], t = g.round.terrain;
    const spots = { 1: [hole.pin[0] + 3.5, hole.pin[1] + 6], 2: [hole.pin[0] - 5, hole.pin[1] + 4] };
    for (const s of [1, 2]) { const p = spots[s]; st.balls[s].pos = [p[0], t.heightAt(p[0], p[1]), p[1]]; st.balls[s].teedOff = true; window.swingGolf.world.setBall(s, st.balls[s].pos); }
  });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.swingGolf.game.stroke.phase === 'turn' && window.swingGolf.game.stroke.clubId === 'PT', null, { timeout: 30000 });
  await sleep(2500);
  await shot('5-putt');
}
if (errors.length) console.log('page errors:', [...new Set(errors)].slice(0, 8));
console.log(`${course}: done`);
await browser.close();
