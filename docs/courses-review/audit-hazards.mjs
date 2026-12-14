// Course audit with the real physics: hazard overlaps, water drops, out of bounds replays, sprayed shots and putts on every hole.
// Prints one line per problem. Bunker lines list what gets out of each deep bunker. Run: node docs/courses-review/audit-hazards.mjs
const R = new URL('../../public/js/', import.meta.url).href;
const { getCourse, getRange } = await import(R + 'course/index.js');
const { createTerrain } = await import(R + 'course/terrain.js');
const { computeLaunch } = await import(R + 'physics/launch.js');
const { simulateShot } = await import(R + 'physics/flight.js');
const { makeSwingResult } = await import(R + 'shared/contracts.js');
const { getClub, suggestClub } = await import(R + 'shared/clubs.js');
const G = await import(R + 'shared/geom.js');
const { polyCentroid } = await import(R + 'course/build.js');

function shoot(course, hole, terrain, pos2, clubId, aimDeg, k = 1, over = {}) {
  const pos = [pos2[0], terrain.heightAt(pos2[0], pos2[1]), pos2[1]];
  const surface = terrain.surfaceAt(pos[0], pos[2]);
  const club = getClub(clubId);
  const sw = makeSwingResult({ clubId, ...over });
  sw.headSpeed *= k; sw.rawHeadSpeed *= k;
  const lie = { surface, normal: terrain.normalAt(pos[0], pos[2]), aimDeg };
  const launch = computeLaunch(sw, club, lie, { seed: 7 });
  return simulateShot(launch, { pos, aimDeg }, { terrain, wind: hole.wind, pin: hole.pin, stimp: course.stimp, firmness: course.firmness, seed: 7 });
}
const out = [];
for (const id of ['links', 'parkland', 'canyon']) {
  const course = getCourse(id);
  for (const hole of course.holes) {
    const terrain = createTerrain(course, hole);
    const tag = `${id} ${hole.number}`;
    // A. bunkers
    hole.bunkers.forEach((b, bi) => {
      const c = polyCentroid(b.polygon);
      const toPin = G.bearingBetween(c, hole.pin), dPin = G.groundDist(c, hole.pin);
      let anyOut = 0, tries = 0, pinOut = [];
      for (const clubId of ['LW', 'SW', 'GW', 'PW']) for (const k of [0.35, 0.5, 0.7, 1]) {
        for (let a = 0; a < 360; a += 30) {
          const s = shoot(course, hole, terrain, c, clubId, a, k);
          tries++; if (s.final.surface !== 'bunker' && s.outcome === 'in_play' || s.outcome === 'holed') anyOut++;
        }
        const s = shoot(course, hole, terrain, c, clubId, toPin, k);
        pinOut.push(`${clubId}x${k}:${s.final.surface}/${s.totalM.toFixed(0)}`);
      }
      // what the game suggests
      const sug = suggestClub(dPin, 'bunker');
      const s0 = shoot(course, hole, terrain, c, sug, toPin, 1);
      if (anyOut / tries < 0.5 || s0.final.surface === 'bunker') out.push(`${tag} bunker ${bi} depth ${b.depth} dPin ${dPin.toFixed(0)} escape ${(100 * anyOut / tries).toFixed(0)}% suggested ${sug} full -> ${s0.final.surface} ${s0.totalM.toFixed(1)}m | toPin ${pinOut.join(' ')}`);
    });
    // B. overlaps
    const P = (p) => p.polygon || p;
    const hit = (a, b) => a.some((p) => G.pointInPolygon(p[0], p[1], b)) || b.some((p) => G.pointInPolygon(p[0], p[1], a));
    hole.bunkers.forEach((b, i) => {
      hole.bunkers.forEach((b2, j) => { if (j > i && hit(b.polygon, b2.polygon)) out.push(`${tag} bunker ${i} overlaps bunker ${j}`); });
      hole.water.forEach((w, j) => { if (hit(b.polygon, w.polygon)) out.push(`${tag} bunker ${i} overlaps water ${j}`); });
      if (hit(b.polygon, hole.teeBox)) out.push(`${tag} bunker ${i} overlaps tee`);
      const md = Math.min(...b.polygon.map((p) => G.distToPolygonEdge(p[0], p[1], hole.green.polygon)));
      if (md < 1.5) out.push(`${tag} bunker ${i} is ${md.toFixed(2)} m from green edge (inside fringe)`);
      hole.water.forEach((w, j) => { const d = Math.min(...b.polygon.map((p) => G.distToPolygonEdge(p[0], p[1], w.polygon))); if (d < (w.bank ?? 8)) out.push(`${tag} bunker ${i} within bank (${d.toFixed(1)} m) of water ${j}`); });
    });
    hole.water.forEach((w, j) => {
      const dT = Math.min(...hole.teeBox.map((p) => G.pointInPolygon(p[0], p[1], w.polygon) ? 0 : G.distToPolygonEdge(p[0], p[1], w.polygon)));
      if (dT < 10) out.push(`${tag} water ${j} ${dT.toFixed(1)} m from tee box`);
      const dG = Math.min(...hole.green.polygon.map((p) => G.distToPolygonEdge(p[0], p[1], w.polygon)));
      if (dG < 4) out.push(`${tag} water ${j} ${dG.toFixed(1)} m from green edge`);
    });
    hole.waste.forEach((w, j) => { if (hit(w, hole.green.polygon)) out.push(`${tag} waste ${j} overlaps green`); if (hit(w, hole.teeBox)) out.push(`${tag} waste ${j} overlaps tee`); });
    hole.ob.forEach((w, j) => { for (const f of hole.fairway) if (hit(w, f)) out.push(`${tag} ob ${j} overlaps fairway`); if (hit(w, hole.green.polygon)) out.push(`${tag} ob ${j} overlaps green`); });
    for (const o of hole.obstacles) {
      const s = terrain.surfaceAt(o.pos[0], o.pos[1]);
      if (s === 'fairway') out.push(`${tag} ${o.kind}/${o.style} on fairway at ${o.pos} (${G.groundDist([0,0], o.pos).toFixed(0)} m from tee)`);
    }
    // C. water drops and D. spray from the tee and from the fairway
    let n = 0, wet = 0, badDrop = [], nan = 0, long = 0, surf = {};
    const starts = [hole.tees[0].pos, ...hole.centerline.slice(1, -1)];
    for (const st of starts) for (const clubId of ['DR', '3W', '5I', '8I', 'SW']) for (const face of [-8, -4, 0, 4, 8]) for (const da of [-25, -12, 0, 12, 25]) {
      const aim = G.bearingBetween(st, hole.pin) + da;
      const s = shoot(course, hole, terrain, st, clubId, aim, 1, { faceDeg: face });
      n++;
      if (![...s.final.pos, s.totalM, s.carryM].every(Number.isFinite)) nan++;
      if (s.totalTimeS > 45) long++;
      surf[s.outcome] = (surf[s.outcome] || 0) + 1;
      if (s.outcome === 'water') {
        wet++;
        const np = s.next.pos, ns = terrain.surfaceAt(np[0], np[2]);
        const slope = terrain.normalAt(np[0], np[2]); const pct = Math.hypot(slope[0], slope[2]) / slope[1] * 100;
        const dy = Math.abs(np[1] - terrain.heightAt(np[0], np[2]));
        if (ns === 'water' || ns === 'ob' || dy > 0.05 || ns !== s.next.surface) badDrop.push(`drop on ${ns} (says ${s.next.surface}) dy ${dy.toFixed(2)} slope ${pct.toFixed(0)}% at ${np.map((v) => v.toFixed(1))} from ${clubId} aim ${aim.toFixed(0)}`);
      }
      if (s.outcome === 'ob') { if (G.groundDist(s.next.pos, s.start.pos) > 0.01) badDrop.push('ob next is not the start'); }
      if (s.outcome === 'in_play') { const fs = terrain.surfaceAt(s.final.pos[0], s.final.pos[2]); if (fs === 'water' || fs === 'ob') badDrop.push(`in_play but rests on ${fs} at ${s.final.pos.map((v) => v.toFixed(1))} (${clubId} aim ${aim.toFixed(0)} face ${face})`); if (fs !== s.final.surface) badDrop.push(`final.surface ${s.final.surface} but terrain says ${fs}`); }
    }
    if (nan || long || badDrop.length) out.push(`${tag} spray n=${n} ${JSON.stringify(surf)} nan ${nan} long ${long} bad ${badDrop.length}: ${[...new Set(badDrop)].slice(0, 4).join(' ; ')}`);
    // E. putts
    let pl = 0, pn = 0, worst = 0;
    for (let a = 0; a < 360; a += 30) for (const r of [3, 6, 9]) for (const v of [0.8, 1.2, 1.8, 2.4]) {
      const p = [hole.pin[0] + r * Math.cos(a * Math.PI / 180), hole.pin[1] + r * Math.sin(a * Math.PI / 180)];
      if (terrain.surfaceAt(p[0], p[1]) !== 'green') continue;
      const s = shoot(course, hole, terrain, p, 'PT', G.bearingBetween(p, hole.pin), v / 1.5);
      pn++; if (s.totalTimeS > 30) pl++; worst = Math.max(worst, s.totalTimeS);
      if (s.outcome !== 'in_play' && s.outcome !== 'holed') out.push(`${tag} putt from ${r} m ends ${s.outcome}`);
    }
    if (pl) out.push(`${tag} putts: ${pl}/${pn} roll over 30 s (worst ${worst.toFixed(0)} s)`);
  }
}
console.log(out.join('\n'));
