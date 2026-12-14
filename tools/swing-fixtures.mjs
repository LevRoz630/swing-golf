// Owner: swing-analysis. Writes the synthetic swing fixtures to fixtures/swings.
// Run: node tools/swing-fixtures.mjs
// Recorded fixtures (source "recorded") already in the folder are kept and stay in index.json.

import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { buildFixtures, fixtureToJson } from '../public/js/swing/fixtures.js';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'swings');
mkdirSync(dir, { recursive: true });
const names = [];
for (const f of buildFixtures()) {
  writeFileSync(join(dir, `${f.name}.json`), fixtureToJson(f));
  names.push(`${f.name}.json`);
}
for (const file of readdirSync(dir).sort()) {
  if (!file.endsWith('.json') || file === 'index.json' || names.includes(file)) continue;
  try {
    if (JSON.parse(readFileSync(join(dir, file), 'utf8')).source === 'recorded') names.push(file);
  } catch { /* not a fixture */ }
}
writeFileSync(join(dir, 'index.json'), JSON.stringify({ fixtures: names }, null, 2) + '\n');
console.log(`Wrote ${names.length} fixtures to ${dir}`);
