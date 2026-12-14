// Owner: swing-analysis. Runs every fixture in fixtures/swings through the swing analysis
// and prints a table. Exit code 1 when a fixture misses its expect block.
// Run: node tools/swing-check.mjs            all fixtures in index.json, whole file at once
//      node tools/swing-check.mjs --stream   through the streaming detector in batches of 3
//      node tools/swing-check.mjs file.json  one fixture file (for example a recorded swing)

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, isAbsolute } from 'node:path';
import { analyzeSwing } from '../public/js/swing/analyze.js';
import { createSwingDetector } from '../public/js/swing/detector.js';
import { checkExpect } from '../public/js/swing/fixtures.js';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'swings');
const args = process.argv.slice(2);
const stream = args.includes('--stream');
const files = args.filter((a) => !a.startsWith('--'));
const list = files.length ? files : JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')).fixtures;

function viaDetector(fx) {
  const det = createSwingDetector({ clubId: fx.clubId });
  let last = null;
  for (let i = 0; i < fx.samples.length; i += 3) {
    for (const e of det.push(fx.samples.slice(i, i + 3))) if (e.type === 'swing') last = e.result;
  }
  return last || { valid: false, reason: 'no_event', quality: { score: 0, flags: [] } };
}

const cols = [['fixture', 17], ['club', 4], ['ok', 4], ['valid', 5], ['reason', 12], ['hand', 4], ['head', 6], ['raw', 6],
  ['omega', 6], ['face', 6], ['path', 6], ['f2p', 6], ['attack', 6], ['loft', 6], ['tempo', 5], ['back', 5], ['down', 5],
  ['score', 5], ['flags', 0]];
const line = (cells) => cells.map((c, i) => (cols[i][1] ? String(c).padEnd(cols[i][1]) : String(c))).join(' ');
const f2 = (x) => (Number.isFinite(x) ? x.toFixed(2) : '-');
console.log(line(cols.map((c) => c[0])));
let failed = 0;
for (const file of list) {
  const fx = JSON.parse(readFileSync(isAbsolute(file) ? file : join(dir, file), 'utf8'));
  const r = stream ? viaDetector(fx) : analyzeSwing(fx.samples, { clubId: fx.clubId });
  const bad = checkExpect(r, fx.expect);
  if (bad.length) failed++;
  const v = r.valid;
  console.log(line([fx.name, fx.clubId, bad.length ? 'FAIL' : 'ok', v, r.reason || '', v ? r.handed : '-',
    v ? f2(r.headSpeed) : '-', v ? f2(r.rawHeadSpeed) : '-', v ? f2(r.omegaImpact) : '-', v ? f2(r.faceDeg) : '-',
    v ? f2(r.pathDeg) : '-', v ? f2(r.faceToPathDeg) : '-', v ? f2(r.attackDeg) : '-', v ? f2(r.dynamicLoftDeltaDeg) : '-',
    v ? f2(r.tempoRatio) : '-', v ? Math.round(r.backswingMs) : '-', v ? Math.round(r.downswingMs) : '-',
    f2(r.quality.score), r.quality.flags.join(',')]));
  for (const b of bad) console.log(`    ${b}`);
}
console.log(failed ? `${failed} of ${list.length} fixtures failed.` : `All ${list.length} fixtures pass.`);
process.exit(failed ? 1 : 0);
