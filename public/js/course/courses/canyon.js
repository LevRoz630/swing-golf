// Owner: courses-render. Ember Gulch: an original, fictional desert canyon course. 9 holes, par 35.
// Firm ground between rock walls, big elevation changes, sandy waste areas.
// The dry washes are penalty areas and use the water surface.
// Hole descriptions use (s, off), see ../build.js.

import { buildCourse } from '../build.js';

const cfg = {
  id: 'canyon',
  name: 'Ember Gulch',
  setting: 'canyon',
  description: 'Red rock walls, big drops and climbs, waste sand and dry washes.',
  stimp: 10.5,
  firmness: 0.8,
  wind: { speed: 3.5, dirDeg: 200 },
  windRange: [2, 5],
  bunkerDepth: 0.8,
  margin: 58,
  dryWater: true,
  elev: {
    base: 60,
    noise: { amp: 0.28, ampFar: 1.3, scale: 34, near: 14, far: 46 },
    walls: { height: 22, inner: 44, outer: 96, side: 'B', rough: 0.45, scale: 42 },
  },
  scatter: [
    { kind: 'rock', style: ['boulder', 'boulder', 'slab'], inner: 24, outer: 84, n: 9, perM: true, gap: 0.9 },
    { kind: 'tree', style: ['mesquite', 'cactus', 'cactus'], inner: 25, outer: 80, n: 7, perM: true, gap: 1.2 },
    { kind: 'bush', style: 'sage', inner: 20, outer: 80, n: 12, perM: true, gap: 1.0 },
  ],
  theme: {
    sky: { top: '#2f6dbd', horizon: '#f3d6b0', bottom: '#e2b98f' },
    fog: { color: '#ecccaa', near: 320, far: 1900 },
    sun: { bearingDeg: 250, elevDeg: 27, color: '#ffd7a3', intensity: 3.2 },
    ambient: { sky: '#ffe6c9', ground: '#a8623f', intensity: 1.45 },
    colors: {
      rough: '#bb8f60', roughAlt: '#b08253', fairway: '#69a74e', fairwayAlt: '#74b155', green: '#4fb363', fringe: '#62ab54',
      tee: '#62a955', bunker: '#f3e4be', bunkerEdge: '#c9a877', waste: '#d9aa70', water: '#cdb48d', waterBed: '#c2a57c',
      ob: '#a87850', steep: [0.93, 0.6, 0.47], far: '#a3583b',
    },
    water: 'wash',
    backdrop: 'mesa',
    clouds: 3,
    decor: { kind: 'rock', color: '#a5583c', n: 260 },
  },
};

const B = (o) => ({ r: [4, 6], depth: 0.8, ...o });

const holes = [
  { n: 1, name: 'Rimfall', par: 4, routing: [[0, 0], 60],
    line: [[0, 0], [-6, -225], [10, -372]],
    fw: [{ from: 100, to: -18, w: 36, wAt: [[100, 32], [220, 40], [320, 28]] }],
    green: { r: [13, 15], pin: [-3, 3], tilt: [160, 1.4], und: [[6, -5, 6, 0.2]] },
    bunkers: [B({ s: 242, off: 23 }), B({ gs: 238 }), B({ gs: 81 })],
    waste: [{ s: 225, off: -36, r: [13, 40] }, { s: 175, off: 36, r: [12, 34] }],
    elev: { steps: [{ s: 58, off: 0, height: -21, width: 64 }] } },

  { n: 2, name: 'Dry Creek', par: 4, routing: [[349, -103], 165],
    line: [[0, 0], [8, -200], [-10, -331]],
    fw: [{ from: 50, to: 214, w: 34 }, { from: 264, to: -16, w: 30 }],
    green: { r: [12, 14], pin: [3, -3], tilt: [210, 1.5], und: [[-5, 5, 5, 0.2]] },
    bunkers: [B({ gs: 121 }), B({ gs: 277 })],
    water: [{ path: [[198, -76], [224, -26], [240, 4], [262, 40], [276, 80]], w: 9, dry: true }],
    waste: [{ s: 150, off: -32, r: [11, 30] }] },

  { n: 3, name: 'Balanced Rock', par: 3, routing: [[397, 271], 210],
    line: [[0, 0], [-5, -166]],
    fw: [{ from: -32, to: -15, w: 16 }],
    green: { r: [12, 13], pin: [2, 2], tilt: [170, 1.5], und: [[-5, -4, 5, 0.18]] },
    bunkers: [B({ gs: 135, r: [4, 5] })],
    waste: [{ s: 84, off: 0, r: [27, 36] }],
    place: [{ kind: 'rock', style: 'spire', g: [-19, -10] }, { kind: 'rock', style: 'slab', g: [3, 21] }],
    elev: { steps: [{ s: 72, off: 0, height: -14, width: 90 }] } },

  { n: 4, name: 'Switchback', par: 5, routing: [[257, 421], 285],
    line: [[0, 0], [-20, -205], [18, -372], [-2, -490]],
    fw: [{ from: 55, to: -18, w: 32, wAt: [[55, 30], [200, 36], [290, 30], [372, 34], [450, 26]] }],
    green: { r: [13, 15], pin: [-3, -3], tilt: [180, 1.5], und: [[6, 5, 6, 0.22]], raise: 1 },
    bunkers: [B({ s: 228, off: -21 }), B({ s: 398, off: 21 }), B({ gs: 227 }), B({ gs: 84 })],
    waste: [{ s: 200, off: 31, r: [12, 24] }, { s: 372, off: -31, r: [12, 22] }],
    elev: { slope: [180, 3.0] } },

  { n: 5, name: 'The Slot', par: 4, routing: [[-253, 224], 330],
    line: [[0, 0], [4, -180], [-8, -292]],
    fw: [{ from: 48, to: -15, w: 26, wAt: [[48, 26], [180, 28], [260, 22]] }],
    green: { r: [11, 13], pin: [2, 2], tilt: [190, 1.4], und: [[-4, -4, 5, 0.18]] },
    bunkers: [B({ s: -26, off: 13 }), B({ gs: 270, r: [3.5, 6] })],
    waste: [{ s: 120, off: -22, r: [6, 40] }],
    elev: { walls: { inner: 27, outer: 58, height: 26 } }, margin: 50 },

  { n: 6, name: 'Ledge', par: 3, routing: [[-425, -88], 285],
    line: [[0, 0], [6, -188]],
    fw: [{ from: -30, to: -15, w: 16 }],
    green: { r: [13, 13], pin: [-2, -2], tilt: [180, 1.6], und: [[5, 5, 5, 0.2]], raise: 1.2 },
    bunkers: [B({ gs: 223, r: [4, 5] })],
    water: [{ path: [[104, -90], [112, -34], [106, 8], [118, 46], [110, 95]], w: 17, dry: true, depth: 2.5, bank: 8 }],
    elev: { steps: [{ s: 226, off: 0, height: 16, width: 26 }], teeRaise: 1 } },

  { n: 7, name: 'Coyote Run', par: 4, routing: [[-559, -173], 30],
    line: [[0, 0], [12, -240], [-6, -388]],        // was 405 m: out of reach in two for the reference swing (203 m drive, 189 m 3 wood)
    fw: [{ from: 60, to: -18, w: 40, wAt: [[60, 34], [230, 42], [340, 32]] }],
    green: { r: [14, 16], pin: [3, -4], tilt: [20, 1.5], und: [[-6, 5, 6, 0.22]] },
    bunkers: [B({ s: 252, off: 25 }), B({ gs: 238 }), B({ gs: 118 })],
    water: [{ path: [[110, -52], [200, -43], [300, -47], [385, -38]], w: 8, dry: true }],
    waste: [{ s: 200, off: 38, r: [12, 60] }],
    place: [{ kind: 'rock', style: 'boulder', s: 232, off: -3, scale: 1.3 }],
    elev: { slope: [0, 2.5] } },

  { n: 8, name: 'Chimney', par: 3, routing: [[-288, -479], 90],
    line: [[0, 0], [3, -126]],
    fw: [{ from: -28, to: -13, w: 14 }],
    green: { r: [11, 12], pin: [-2, 1], tilt: [180, 1.6], raise: 1.5 },
    bunkers: [B({ gs: 210, r: [3.5, 5], depth: 1.2 }), B({ gs: 86, r: [3.5, 5] })],
    waste: [{ s: 62, off: 2, r: [18, 24] }],
    place: [{ kind: 'rock', style: 'spire', s: -24, off: 19 }],
    elev: { steps: [{ s: 74, off: 0, height: 9, width: 70 }] } },

  { n: 9, name: 'Last Light', par: 5, routing: [[-196, -432], 165],
    line: [[0, 0], [-12, -225], [14, -380], [0, -452]],
    fw: [{ from: 55, to: 318, w: 36 }, { from: 372, to: -16, w: 28 }],
    green: { r: [13, 15], pin: [-3, 3], tilt: [140, 1.4], und: [[5, -5, 6, 0.22]] },
    bunkers: [B({ s: 232, off: 22 }), B({ s: -42, off: -15 }), B({ gs: 263 })],
    water: [{ path: [[300, -72], [325, -30], [345, 0], [366, 36], [402, 50], [480, 54]], w: 10, dry: true }],
    waste: [{ s: 150, off: -34, r: [11, 34] }],
    elev: { slope: [0, 2.0] } },
];

export const course = buildCourse(cfg, holes);
export default course;
