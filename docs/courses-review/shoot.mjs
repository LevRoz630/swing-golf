// Screenshots of every hole (tee view and green view) and the range, plus draw call and triangle counts.
// Needs a running server and playwright-core installed outside the repo:
//
//   PORT=8451 node server/server.js &
//   PW=/tmp/pw/node_modules/playwright-core CHROME=~/.cache/ms-playwright/chromium-XXXX/chrome-linux64/chrome \
//     node docs/courses-review/shoot.mjs --out docs/courses-review/after [--only links:1,canyon:3,range] [--views tee,green]
//
// The tee view is the game's own address camera (4 m behind the ball, 2 m up, picture shifted up 13 percent).
// The green view is the raised green camera of render/cameras.js.

import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW || 'playwright-core');

const arg = (name, dflt = null) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const out = arg('out', 'docs/courses-review/after');
const only = arg('only') ? arg('only').split(',') : null;
const views = (arg('views') || 'tee,green').split(',');
const url = arg('url', `https://localhost:${process.env.PORT || 8451}/?debug=1`);
const W = Number(arg('w', 1120)), H = Number(arg('h', 630));
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-certificate-errors', '--no-sandbox'],
});
const page = await browser.newPage({ viewport: { width: W, height: H }, ignoreHTTPSErrors: true });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(url);
await page.waitForFunction(() => window.swingGolf && window.swingGolf.world && window.swingGolf.world.renderer, null, { timeout: 60000 });
await page.addStyleTag({ content: 'body > :not(#world) { display: none !important; }' });

const list = await page.evaluate(async () => {
  const c = await import('/js/course/index.js');
  const o = [];
  for (const id of ['links', 'parkland', 'canyon']) for (const h of c.getCourse(id).holes) o.push(`${id}:${h.number}`);
  o.push('range');
  return o;
});

const stats = {};
for (const key of list) {
  if (only && !only.includes(key) && !only.includes(key.split(':')[0])) continue;
  for (const view of key === 'range' ? ['tee', 'far'] : views) {
    const res = await page.evaluate(async ({ key, view }) => {
      const { world } = window.swingGolf;
      const C = await import('/js/course/index.js');
      const T = await import('/js/course/terrain.js');
      const F = await import('/js/game/format.js');
      const G = await import('/js/shared/geom.js');
      let course, hole;
      if (key === 'range') { const r = C.getRange(); course = r.course; hole = r.hole; } else {
        const [id, n] = key.split(':'); course = C.getCourse(id); hole = course.holes[Number(n) - 1];
      }
      const st = window.__shot || (window.__shot = {});
      if (st.key !== key) {
        const t0 = performance.now();
        st.terrain = T.createTerrain(course, hole);
        await world.loadHole(course, hole, st.terrain);
        world.setWind(hole.wind);
        st.key = key; st.loadMs = performance.now() - t0;
      }
      const terrain = st.terrain;
      const cam = world.camera;
      const tee = hole.tees[0].pos;
      const ty = terrain.heightAt(tee[0], tee[1]);
      world.setGreenGrid(false);
      world.setAimLine(null);
      world.setBall(1, null);
      if (cam.fov !== 55) { cam.fov = 55; cam.updateProjectionMatrix(); }
      cam.up.set(0, 1, 0);
      if (view === 'tee') {
        const pos = [tee[0], ty, tee[1]];
        const far = hole.centerline[hole.centerline.length - 1];
        const aim = key === 'range' ? G.bearingBetween(tee, far) : F.pickAim(pos, hole, 225);
        const [dx, dz] = G.bearingToDir(aim);
        world.setBall(1, pos, { color: '#ff9a3c' });
        const p = [pos[0] - dx * 4, ty + 2, pos[2] - dz * 4];
        p[1] = Math.max(p[1], terrain.heightAt(p[0], p[2]) + 0.5);
        cam.position.set(p[0], p[1], p[2]);
        cam.lookAt(pos[0] + dx * 8, ty, pos[2] + dz * 8);
      } else if (view === 'fw' || view === 'haz') {
        // extra views for checking detail: from the fairway toward the green, or over the first water or bunker
        const line = hole.centerline, a = line[Math.max(0, line.length - 2)], b2 = line[line.length - 1];
        let p = [a[0] + (b2[0] - a[0]) * 0.35, a[1] + (b2[1] - a[1]) * 0.35], look = b2;
        if (view === 'haz') {
          const w = hole.water.find((q) => !q.sea) || hole.water[0] || hole.bunkers[0];
          if (w) { let cx = 0, cz = 0; for (const q of w.polygon) { cx += q[0]; cz += q[1]; } look = [cx / w.polygon.length, cz / w.polygon.length]; const d = Math.hypot(look[0] - tee[0], look[1] - tee[1]) || 1; p = [look[0] + ((tee[0] - look[0]) / d) * 22, look[1] + ((tee[1] - look[1]) / d) * 22]; }
        }
        const gy = terrain.heightAt(p[0], p[1]);
        cam.position.set(p[0], gy + (view === 'haz' ? 5 : 2.2), p[1]);
        cam.lookAt(look[0], terrain.heightAt(look[0], look[1]) + 0.5, look[1]);
      } else if (view === 'fly') {
        const pose = world.cameras.poses.flyover(terrain, hole, 0.45);
        cam.position.set(...pose.position); cam.lookAt(...pose.target);
      } else if (view === 'far') {
        cam.position.set(30, ty + 9, -20);
        cam.lookAt(-5, ty, -150);
      } else {
        const pose = world.cameras.poses.green(terrain, hole, null);
        // a little lower and closer than the default rig so the slope and the surrounds can be judged
        const c = hole.green.center, gy = terrain.heightAt(c[0], c[1]);
        const k = 0.8;
        const p = [c[0] + (pose.position[0] - c[0]) * k, 0, c[1] + (pose.position[2] - c[1]) * k];
        p[1] = Math.max(gy + 5.5, terrain.heightAt(p[0], p[2]) + 2);
        cam.position.set(p[0], p[1], p[2]);
        cam.lookAt(c[0], gy + 0.5, c[1]);
      }
      const frame = () => new Promise((r) => requestAnimationFrame(r));
      for (let i = 0; i < 4; i++) { await frame(); world.render(0.4); }
      const info = world.renderer.info;
      const r = { calls: info.render.calls, triangles: info.render.triangles, geometries: info.memory.geometries, textures: info.memory.textures,
        meshTriangles: world.stats.triangles, loadMs: Math.round(st.loadMs) };
      await frame(); world.render(0.016);
      return r;
    }, { key, view });
    const name = key === 'range' ? `range-${view}` : `${key.replace(':', '-')}-${view}`;
    await page.waitForTimeout(120);
    await page.screenshot({ path: join(out, `${name}.jpg`), type: 'jpeg', quality: 80 });
    stats[name] = res;
    console.log(name, JSON.stringify(res));
  }
}
if (!only) writeFileSync(join(out, 'stats.json'), JSON.stringify(stats, null, 1));
if (errors.length) console.log('page errors:', [...new Set(errors)].slice(0, 10));
await browser.close();
