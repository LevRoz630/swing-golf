// Owner: swing-analysis. Private helper. Pure.
// Definitions of the synthetic swing fixtures in fixtures/swings (SPEC 5.6).
// tools/swing-fixtures.mjs writes them to disk. tests/swing.test.mjs checks them.

import { REF_DRIVER_SPEED } from '../shared/constants.js';
import { getClub } from '../shared/clubs.js';
import { generateSwing, generateNonSwing } from './synth.js';

const PUTT = { clubId: 'PT', tempoRatio: 2, backswingMs: 600 };

// Putter head speed that rolls the ball `metres` on a flat green of the given stimp.
// Taken from the flight model's own table (tools/physics-check.mjs, section 9), which includes
// the skid before the ball rolls. Distance scales with stimp / 10.
const PUTT_TABLE = [[0, 0], [0.27, 0.4], [0.88, 0.7], [1.87, 1.0], [2.97, 1.25], [4.34, 1.5], [7.84, 2.0], [12.35, 2.5]];
export function puttSpeedFor(metres, stimp = 10) {
  const d = Math.max(0, metres * 10 / stimp);
  const r = (x) => Math.round(x * 100) / 100;
  for (let i = 1; i < PUTT_TABLE.length; i++) {
    const [d0, v0] = PUTT_TABLE[i - 1], [d1, v1] = PUTT_TABLE[i];
    if (d <= d1) {
      // Distance grows about as speed squared, so interpolate on the square root.
      const k = (Math.sqrt(d) - Math.sqrt(d0)) / (Math.sqrt(d1) - Math.sqrt(d0));
      return r(v0 + k * (v1 - v0));
    }
  }
  return r(2.5 * Math.sqrt(d / 12.35));
}

const DEFS = [
  { name: 'driver-straight', description: 'Square driver swing at the reference speed.', params: {} },
  { name: 'driver-slice', description: 'Driver, path 3 left, face 3 right. Face is 6 right of the path.',
    params: { faceDeg: 3, pathDeg: -3, seed: 2 } },
  { name: 'driver-hook', description: 'Driver, path 3 right, face 3 left. Face is 6 left of the path.',
    params: { faceDeg: -3, pathDeg: 3, seed: 3 } },
  { name: 'driver-soft', description: 'Easy driver swing, 28 m/s.', params: { rawHeadSpeed: 28, seed: 4 } },
  { name: 'iron7-straight', description: 'Square 7 iron at the reference effort.', params: { clubId: '7I', seed: 5 } },
  { name: 'iron7-draw', description: '7 iron, path 4 right, face 1.5 right. Face is 2.5 left of the path.',
    params: { clubId: '7I', faceDeg: 1.5, pathDeg: 4, seed: 6 } },
  { name: 'wedge-half', description: 'Half swing with the pitching wedge, 15 m/s at the head.',
    params: { clubId: 'PW', rawHeadSpeed: 18.75, backswingMs: 600, seed: 7 } },
  { name: 'putt-1m', description: 'Putt that rolls about 1 m on a flat green of stimp 10.',
    params: { ...PUTT, rawHeadSpeed: puttSpeedFor(1), seed: 8 } },
  { name: 'putt-3m', description: 'Putt that rolls about 3 m on a flat green of stimp 10.',
    params: { ...PUTT, rawHeadSpeed: puttSpeedFor(3), seed: 9 } },
  { name: 'putt-10m', description: 'Putt that rolls about 10 m on a flat green of stimp 10.',
    params: { ...PUTT, rawHeadSpeed: puttSpeedFor(10), backswingMs: 700, seed: 10 } },
  { name: 'lefty-driver', description: 'Square driver swing by a left hander.', params: { handed: 'L', seed: 11 } },
  { name: 'driver-saturated', description: 'Fast driver swing on a phone whose gyro clips at 2000 degrees per second.',
    params: { rawHeadSpeed: 52, gyroLimit: 34.9, accelLimit: 78.45, seed: 12 } },
  { name: 'screen-away', description: 'Square driver swing with the screen facing away from the target.',
    params: { screenTowardTarget: false, seed: 13 } },
];

function expectFor(p) {
  const clubId = p.clubId || 'DR';
  const raw = p.rawHeadSpeed ?? 40;
  const head = clubId === 'PT' ? raw : raw * getClub(clubId).refHeadSpeed / REF_DRIVER_SPEED;
  const face = p.faceDeg || 0, path = p.pathDeg || 0, tempo = p.tempoRatio || 3;
  const sat = Number.isFinite(p.gyroLimit);
  const r2 = (x) => Math.round(x * 100) / 100;
  const tol = sat ? 0.08 : 0.05;
  const ang = sat ? 3 : 1.5;
  return {
    valid: true,
    handed: p.handed || 'R',
    headSpeed: [r2(head * (1 - tol)), r2(head * (1 + tol))],
    faceToPathDeg: [r2(face - path - ang), r2(face - path + ang)],
    pathDeg: [r2(path - ang), r2(path + ang)],
    tempoRatio: clubId === 'PT' ? [r2(tempo * 0.7), r2(tempo * 1.3)] : [r2(tempo * 0.87), r2(tempo * 1.13)],
  };
}

// → fixture objects in the SPEC 5.6 format, in the order of index.json.
export function buildFixtures() {
  const out = DEFS.map((d) => {
    const params = { ...d.params };
    return {
      format: 'swing-fixture/1',
      name: d.name,
      description: d.description,
      source: 'synthetic',
      clubId: params.clubId || 'DR',
      rateHz: params.rateHz || 60,
      params,
      samples: generateSwing(params),
      expect: expectFor(params),
    };
  });
  out.push({
    format: 'swing-fixture/1',
    name: 'not-a-swing',
    description: 'Address, a waggle, then the phone is laid flat. Must be rejected.',
    source: 'synthetic',
    clubId: 'DR',
    rateHz: 60,
    params: null,
    samples: generateNonSwing({ seed: 14 }),
    expect: { valid: false },
  });
  return out;
}

// Checks a SwingResult against a fixture's expect block. → list of failures (empty = pass).
export function checkExpect(result, expect) {
  const bad = [];
  for (const [key, want] of Object.entries(expect || {})) {
    const got = result[key];
    if (Array.isArray(want)) {
      if (!(got >= want[0] && got <= want[1])) bad.push(`${key} ${got} not in [${want[0]}, ${want[1]}]`);
    } else if (got !== want) bad.push(`${key} ${got} is not ${want}`);
  }
  return bad;
}

// One sample per line so the files stay readable.
export function fixtureToJson(f) {
  const { samples, ...rest } = f;
  const head = JSON.stringify({ ...rest, samples: '@@' }, null, 2);
  const body = '[\n' + samples.map((s) => '    ' + JSON.stringify(s)).join(',\n') + '\n  ]';
  return head.replace('"@@"', body) + '\n';
}
