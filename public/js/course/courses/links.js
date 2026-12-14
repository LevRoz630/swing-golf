// Owner: courses-render. Skerry Head Links: an original, fictional seaside links. 9 holes, par 35.
// Holes 1 to 4 run out along the shore with the sea on the right. Hole 5 turns inland.
// Holes 6 to 9 come home between the dunes, into the wind.
// Hole descriptions use (s, off): metres along the hole from the tee (negative = back from the pin)
// and metres right of the line of play. See ../build.js.

import { buildCourse } from '../build.js';

const cfg = {
  id: 'links',
  name: 'Skerry Head Links',
  setting: 'links',
  description: 'Firm seaside ground, a steady sea wind, deep pot bunkers and dunes.',
  stimp: 9,
  firmness: 0.85,
  wind: { speed: 7, dirDeg: 60 },        // course frame: blows from the south west, out to sea
  windRange: [5, 9],
  bunkerDepth: 1.5,
  margin: 46,
  elev: {
    base: 4.6,
    noise: { amp: 0.45, ampFar: 1.5, scale: 21, near: 12, far: 40 },
    walls: { height: 5, inner: 30, outer: 58, side: 'B', rough: 0.8, scale: 26 },
  },
  scatter: [
    { kind: 'bush', style: 'gorse', inner: 25, outer: 62, n: 9, perM: true, gap: 0.7 },
    { kind: 'tree', style: 'scrub', inner: 34, outer: 62, n: 1.2, perM: true },
  ],
  theme: {
    sky: { top: '#5b8dc2', horizon: '#d3e0e8', bottom: '#b9c9d2' },
    fog: { color: '#c9d6de', near: 260, far: 1700 },
    sun: { bearingDeg: 215, elevDeg: 36, color: '#fff3df', intensity: 2.8 },
    ambient: { sky: '#dfeaf5', ground: '#8c8a66', intensity: 1.25 },
    colors: {
      rough: '#959c5e', roughAlt: '#a3a468', fairway: '#7dab58', fairwayAlt: '#89b560', green: '#5db567', fringe: '#70ad5c',
      tee: '#6aa85e', bunker: '#ecdfae', bunkerEdge: '#b9a56c', waste: '#dccb96', water: '#3d7ea4', waterBed: '#b9b184',
      ob: '#aaa67a', steep: [1.14, 1.08, 0.86], far: '#8f9763',
    },
    water: 'sea',
    backdrop: 'sea',
    seaBearingDeg: 90,                   // course frame: the sea lies to the east
    clouds: 9,
    decor: { kind: 'grass', color: '#b5ad6a', n: 900 },
  },
};

const pot = (o) => ({ r: 3, depth: 1.5, ...o });

const holes = [
  { n: 1, name: 'Away', par: 4, routing: [[0, 0], 5],
    line: [[0, 0], [6, -200], [-4, -338]],
    fw: [{ from: 55, to: -18, w: 36, wAt: [[55, 30], [190, 38], [250, 27], [320, 23]] }],
    green: { r: [12, 15], rot: 10, pin: [-3, 4], tilt: [150, 1.3], und: [[6, -7, 6, 0.2]] },
    bunkers: [pot({ s: 196, off: -17 }), pot({ s: 214, off: 19, r: 2.8, depth: 1.4 }), pot({ s: -24, off: -13, r: 3.2, depth: 1.6 }), pot({ gs: 83 })],
    water: [{ strip: 'R', off: 60, wob: 5 }],
    elev: { walls: { side: 'L' } } },

  { n: 2, name: 'Marram', par: 4, routing: [[7, -421], 5],
    line: [[0, 0], [-8, -215], [40, -365]],
    fw: [{ from: 60, to: -20, w: 34, wAt: [[60, 30], [200, 36], [260, 30], [345, 24]] }],
    green: { r: [13, 13], pin: [3, -3], tilt: [200, 1.5], und: [[-6, 5, 6, 0.22]] },
    bunkers: [pot({ s: 238, off: -19 }), pot({ s: -32, off: 12, depth: 1.6 }), pot({ gs: 259, r: 3.2 })],
    water: [{ strip: 'R', off: 64, wob: 6 }],
    waste: [{ s: 205, off: 33, r: [11, 22] }],
    elev: { walls: { side: 'L' }, hills: [{ s: 212, off: 34, radius: 20, height: 4.5 }] } },

  { n: 3, name: 'Kittiwake', par: 3, routing: [[96, -826], 355],
    line: [[0, 0], [5, -152]],
    fw: [{ from: -34, to: -15, w: 15 }],
    green: { r: [11, 12], pin: [2, 2], tilt: [180, 1.6], und: [[-5, 5, 5, 0.18]], raise: 0.6 },
    bunkers: [pot({ gs: 217, r: 2.8, depth: 1.8 }), pot({ gs: 138, r: 2.7, depth: 1.7 }), pot({ gs: 277, depth: 1.6 }), pot({ gs: 79, r: 2.8, depth: 1.9 }), pot({ gs: 7, r: 2.6, depth: 1.6 })],
    water: [{ strip: 'R', off: 46, wob: 5 }],
    elev: { walls: { side: 'L' }, teeRaise: 1.8, hills: [{ s: 78, off: 0, radius: 30, height: -2.4 }] } },

  { n: 4, name: 'Long Strand', par: 5, routing: [[105, -1061], 355],
    line: [[0, 0], [-10, -230], [8, -400], [0, -482]],
    fw: [{ from: 60, to: -20, w: 34, wAt: [[60, 30], [215, 36], [300, 34], [385, 24], [430, 30], [462, 24]] }],
    green: { r: [14, 17], rot: -8, pin: [4, -4], tilt: [90, 1.2], und: [[-5, 6, 6, 0.25]] },
    bunkers: [pot({ s: 206, off: 18 }), pot({ s: 226, off: -19 }), pot({ s: 384, off: -9, r: 2.7, depth: 1.7 }), pot({ s: 391, off: 10, r: 2.7, depth: 1.7 }), pot({ s: -27, off: -14 }), pot({ gs: 90 })],
    water: [{ strip: 'R', off: 58, wob: 6 }],
    elev: { walls: { side: 'L' } } },

  { n: 5, name: 'The Turn', par: 3, routing: [[38, -1488], 265], windDelta: 1,
    line: [[0, 0], [4, -160]],
    fw: [{ from: -34, to: -16, w: 15 }],
    green: { r: [12, 14], pin: [-3, 3], tilt: [200, 1.4], und: [[5, -5, 5, 0.2]] },
    bunkers: [pot({ gs: 218, r: 3.2, depth: 1.7 }), pot({ gs: 97 }), pot({ gs: 301, r: 2.8 })],
    waste: [{ s: 92, off: 20, r: [10, 17] }],
    elev: { walls: { inner: 24, outer: 46, height: 6 }, hills: [{ s: 80, off: -4, radius: 26, height: -1.6 }] } },

  { n: 6, name: 'Gorse Alley', par: 4, routing: [[-96, -1412], 180],
    line: [[0, 0], [-5, -190], [12, -300]],
    fw: [{ from: 50, to: -15, w: 30, wAt: [[50, 30], [180, 34], [232, 19], [286, 17]] }],
    green: { r: [10, 12], pin: [2, -2], tilt: [160, 1.6], und: [[-4, 5, 5, 0.18]] },
    bunkers: [pot({ s: 236, off: 12, r: 2.8 }), pot({ s: 252, off: -12 }), pot({ s: 271, off: 13, r: 2.8, depth: 1.7 }), pot({ gs: 266, depth: 1.7 })],
    scatter: [{ kind: 'bush', style: 'gorse', inner: 19, outer: 46, n: 22, perM: true, gap: 0.6 }],
    elev: { walls: { inner: 26, outer: 50 } } },

  { n: 7, name: 'Tidewater', par: 4, routing: [[-98, -1049], 175], windDelta: 1.2,
    line: [[0, 0], [8, -250], [0, -388]],          // was 396 m: out of reach in two for the reference swing (203 m drive, 189 m 3 wood)
    fw: [{ from: 55, to: 244, w: 36 }, { from: 272, to: -18, w: 32, wAt: [[272, 32], [370, 26]] }],
    green: { r: [14, 16], pin: [-4, -3], tilt: [180, 1.2], und: [[6, 6, 7, 0.22]] },
    bunkers: [pot({ s: 204, off: -19 }), pot({ s: -30, off: 14 }), pot({ gs: 270, r: 3.2 })],
    water: [{ path: [[150, 62], [215, 34], [256, 4], [270, -28], [300, -64]], w: 5.5 }],
    elev: { noise: { amp: 0.3 } } },

  { n: 8, name: 'Thimble', par: 3, routing: [[-97, -585], 170],
    line: [[0, 0], [-3, -120]],
    fw: [{ from: -30, to: -13, w: 12 }],
    green: { r: [8.5, 10], pin: [1, 1], tilt: [180, 1.5], raise: 1.4 },
    bunkers: [pot({ gs: 215, r: 2.8, depth: 2.0 }), pot({ gs: 138, r: 2.6, depth: 1.9 }), pot({ gs: 274, r: 2.6, depth: 2.0 }), pot({ gs: 81, r: 2.7, depth: 1.8 }), pot({ gs: 0, r: 2.6, depth: 1.8 })],
    elev: { walls: { inner: 24, outer: 48, height: 6 }, teeRaise: 1.2 } },

  { n: 9, name: 'Harbour Light', par: 5, routing: [[-110, -415], 180],
    line: [[0, 0], [10, -225], [-6, -380], [4, -456]],
    fw: [{ from: 58, to: -18, w: 34, wAt: [[58, 30], [220, 36], [330, 30], [400, 24], [440, 22]] }],
    green: { r: [14, 15], pin: [-3, 3], tilt: [135, 1.4], und: [[6, -6, 6, 0.24]] },
    bunkers: [pot({ s: 214, off: 20 }), pot({ s: 229, off: -18 }), pot({ s: 328, off: 1, r: 2.6, depth: 1.7 }), pot({ s: -32, off: 15 }), pot({ gs: 80 })],
    water: [{ s: -58, off: -30, r: [13, 20] }],
    ob: [{ strip: 'L', off: 52, from: -60 }],
    elev: { walls: { side: 'R' } } },
];

export const course = buildCourse(cfg, holes);
export default course;
