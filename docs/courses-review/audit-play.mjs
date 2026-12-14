// Plays every hole the way the game suggests (suggested club, default aim, square reference swing at full strength).
// Shows where the suggestion runs long. It never eases off for a short shot, so the wedge lines near the green are not a fault.
// Run: node docs/courses-review/audit-play.mjs
const R = new URL('../../public/js/', import.meta.url).href;
const { getCourse } = await import(R + 'course/index.js');
const { createTerrain } = await import(R + 'course/terrain.js');
const { computeLaunch } = await import(R + 'physics/launch.js');
const { simulateShot } = await import(R + 'physics/flight.js');
const { makeSwingResult } = await import(R + 'shared/contracts.js');
const { getClub, suggestClub } = await import(R + 'shared/clubs.js');
const { pickAim } = await import(R + 'game/format.js');
const G = await import(R + 'shared/geom.js');
// Play each hole like the game does: suggested club, default aim, square reference swing.
for (const id of ['links', 'parkland', 'canyon']) { const course = getCourse(id); const rows = [];
  for (const hole of course.holes) { const terrain = createTerrain(course, hole);
    let pos = [0, terrain.heightAt(0, 0), 0], n = 0, log = [], pen = 0;
    while (n < 12) {
      const surface = terrain.surfaceAt(pos[0], pos[2]);
      if (surface === 'green') break;
      const d = G.groundDist(pos, hole.pin);
      const clubId = suggestClub(d, surface);
      const aim = pickAim(pos, hole, surface === 'tee' ? 225 : 205);
      const sw = makeSwingResult({ clubId });
      const launch = computeLaunch(sw, getClub(clubId), { surface, normal: terrain.normalAt(pos[0], pos[2]), aimDeg: aim }, { seed: 5 });
      const s = simulateShot(launch, { pos, aimDeg: aim }, { terrain, wind: hole.wind, pin: hole.pin, stimp: course.stimp, firmness: course.firmness, seed: 5 });
      n += 1 + s.penaltyStrokes; pen += s.penaltyStrokes;
      log.push(`${clubId} ${s.totalM.toFixed(0)}${s.outcome !== 'in_play' ? '!' + s.outcome : ''}>${s.final.surface}`);
      if (s.holed) break; pos = s.next.pos;
    }
    rows.push(`${id} ${hole.number} par ${hole.par} ${hole.lengthM} m: on green in ${n} (regulation ${hole.par - 2})${n > hole.par - 2 ? '  <<<' : ''}${pen ? ' pen ' + pen : ''}  ${log.join(', ')}`);
  }
  console.log(rows.join('\n'));
}
