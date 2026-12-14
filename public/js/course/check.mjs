// Owner: courses-render. Run: node public/js/course/check.mjs
// Loads the three courses and the range, validates them and prints a table. Exit code 1 on any error.

import { listCourses, getCourse, getRange } from './index.js';
import { validateCourse, validateHole } from './validate.js';

const pad = (v, n) => String(v).padEnd(n);
const num = (v, d = 1) => v.toFixed(d);
let errors = 0;

for (const info of listCourses()) {
  const course = getCourse(info.id);
  const r = validateCourse(course);
  console.log(`\n${course.name} (${course.id}, ${course.setting}). Par ${course.par}, ${course.lengthM} m. Stimp ${course.stimp}, firmness ${course.firmness}.`);
  console.log('  #  name            par  len   area      low   high   tee    pin   pin%  near%      shots carry  wind      tris   obst  us');
  for (const h of r.holes) {
    if (!h) continue;
    console.log(`  ${h.number}  ${pad(h.name, 15)} ${h.par}    ${pad(h.lengthM, 5)} ${pad(`${h.width}x${h.length}`, 9)} ${pad(num(h.lowM), 6)}${pad(num(h.highM), 6)} ${pad(num(h.teeY), 6)} ${pad(num(h.pinY), 6)}${pad(num(h.pinSlope, 2), 6)}${pad(`${num(h.nearLo, 1)}-${num(h.nearHi, 1)}`, 10)} ${pad(h.shots, 5)} ${pad(h.carryM, 6)} ${pad(`${h.wind.speed}@${h.wind.dirDeg}`, 9)} ${pad(h.triangles, 6)} ${pad(h.obstacles, 5)} ${num(h.usHeight, 3)}`);
  }
  console.log(`  routing: closest pair ${r.routing.minGap.a} and ${r.routing.minGap.b} at ${num(r.routing.minGap.d, 0)} m, longest walk ${num(r.routing.longestWalk, 0)} m, 9th green to 1st tee ${num(r.routing.homeM, 0)} m`);
  for (const w of r.warnings) console.log(`  warning: ${w}`);
  for (const e of r.errors) console.log(`  ERROR: ${e}`);
  errors += r.errors.length;
}

{
  const { course, hole } = getRange();
  const r = validateHole(course, hole, { range: true });
  const h = r.stats;
  console.log(`\n${course.name} (range). ${h ? `${h.width}x${h.length} m, height ${num(h.lowM)} to ${num(h.highM)}, ${h.triangles} triangles, heightAt ${num(h.usHeight, 3)} us.` : ''}`);
  console.log(`  targets: ${(hole.targets || []).map((t) => `${t.distanceM} m (r ${t.radiusM})`).join(', ')}`);
  for (const w of r.warnings) console.log(`  warning: ${w}`);
  for (const e of r.errors) console.log(`  ERROR: ${e}`);
  errors += r.errors.length;
}

console.log(errors ? `\nFAILED: ${errors} errors.` : '\nAll courses pass.');
process.exit(errors ? 1 : 0);
