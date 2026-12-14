// Can a ball get stuck in a bunker? Tries a lob and a sand wedge at three strengths in twelve directions from 16 spots in every bunker.
// Run: node docs/courses-review/audit-bunkers.mjs
const R = new URL('../../public/js/', import.meta.url).href;
const { getCourse } = await import(R + 'course/index.js');
const { createTerrain } = await import(R + 'course/terrain.js');
const { computeLaunch } = await import(R + 'physics/launch.js');
const { simulateShot } = await import(R + 'physics/flight.js');
const { makeSwingResult } = await import(R + 'shared/contracts.js');
const { getClub } = await import(R + 'shared/clubs.js');
const G = await import(R + 'shared/geom.js');
const { polyCentroid } = await import(R + 'course/build.js');
function shoot(course, hole, terrain, pos2, clubId, aimDeg, k = 1) {
  const pos = [pos2[0], terrain.heightAt(pos2[0], pos2[1]), pos2[1]];
  const sw = makeSwingResult({ clubId }); sw.headSpeed *= k; sw.rawHeadSpeed *= k;
  const lie = { surface: terrain.surfaceAt(pos[0], pos[2]), normal: terrain.normalAt(pos[0], pos[2]), aimDeg };
  const launch = computeLaunch(sw, getClub(clubId), lie, { seed: 3 });
  return { s: simulateShot(launch, { pos, aimDeg }, { terrain, wind: hole.wind, pin: hole.pin, stimp: course.stimp, firmness: course.firmness, seed: 3 }), launch };
}
let spots = 0, stuckAll = 0, stuckPin = 0; const worst = [];
for (const id of ['links', 'parkland', 'canyon']) { const course = getCourse(id);
  for (const hole of course.holes) { const terrain = createTerrain(course, hole);
    hole.bunkers.forEach((b, bi) => { const c = polyCentroid(b.polygon);
      for (let a = 0; a < 360; a += 45) for (const f of [0.45, 0.8]) {
        // a spot part of the way from the centre to the edge
        const e = b.polygon[Math.round((a / 360) * b.polygon.length) % b.polygon.length];
        const p = [c[0] + (e[0] - c[0]) * f, c[1] + (e[1] - c[1]) * f];
        if (terrain.surfaceAt(p[0], p[1]) !== 'bunker') continue;
        spots++;
        const toPin = G.bearingBetween(p, hole.pin);
        let any = false, pin = false;
        for (const clubId of ['LW', 'SW']) for (const k of [0.5, 0.7, 1]) {
          for (let d = 0; d < 360; d += 30) { const r = shoot(course, hole, terrain, p, clubId, d, k).s; if (r.outcome === 'in_play' && r.final.surface !== 'bunker') any = true; }
          const r = shoot(course, hole, terrain, p, clubId, toPin, k).s; if ((r.outcome === 'in_play' && r.final.surface !== 'bunker') || r.outcome === 'holed') pin = true;
        }
        if (!any) { stuckAll++; worst.push(`${id} ${hole.number} bunker ${bi} depth ${b.depth} spot f=${f} a=${a}: no escape with LW or SW in any direction`); }
        else if (!pin) stuckPin++;
      } }); } }
console.log(`spots ${spots}, no escape at all ${stuckAll}, no escape toward the pin (sideways works) ${stuckPin}`);
console.log(worst.slice(0, 20).join('\n'));
const course = getCourse('links'), hole = course.holes[7], terrain = createTerrain(course, hole);
const c = polyCentroid(hole.bunkers[0].polygon);
for (const k of [0.5, 0.7, 1]) { const r = shoot(course, hole, terrain, c, 'LW', G.bearingBetween(c, hole.pin), k); console.log('LW', k, 'launch', r.launch.launchDeg.toFixed(1), 'speed', r.launch.ballSpeed.toFixed(1), '->', r.s.final.surface, r.s.totalM.toFixed(1), r.s.events.map((e) => e.type).slice(0, 6).join(',')); }
