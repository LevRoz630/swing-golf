// Owner: courses-render. Alderwick Park: an original, fictional wooded parkland. 9 holes, par 36.
// Soft ground, tree-lined fairways, ponds and a stream. Light wind.
// Hole descriptions use (s, off), see ../build.js.

import { buildCourse } from '../build.js';

const cfg = {
  id: 'parkland',
  name: 'Alderwick Park',
  setting: 'parkland',
  description: 'Soft tree-lined fairways with ponds and a stream. Little wind.',
  stimp: 10,
  firmness: 0.3,
  wind: { speed: 2, dirDeg: 110 },
  windRange: [1, 3],
  bunkerDepth: 0.7,
  margin: 48,
  elev: {
    base: 22,
    noise: { amp: 0.22, ampFar: 0.9, scale: 44, near: 14, far: 50 },
    walls: { height: 2.6, inner: 40, outer: 85, side: 'B', rough: 0.5, scale: 50 },
  },
  scatter: [
    { kind: 'tree', style: ['oak', 'oak', 'beech', 'pine', 'birch'], inner: 23, outer: 80, n: 30, perM: true, gap: 0.72 },
    { kind: 'bush', style: 'shrub', inner: 24, outer: 70, n: 5, perM: true },
  ],
  theme: {
    sky: { top: '#3d7dce', horizon: '#c2e2f3', bottom: '#a9cfe0' },
    fog: { color: '#bedbe8', near: 380, far: 2100 },
    sun: { bearingDeg: 160, elevDeg: 50, color: '#fffbe9', intensity: 2.5 },
    ambient: { sky: '#d5ecff', ground: '#4b6b3a', intensity: 1.15 },
    colors: {
      rough: '#4d8a3b', roughAlt: '#458136', fairway: '#62a843', fairwayAlt: '#6db44b', green: '#57c26a', fringe: '#5db454',
      tee: '#5fb257', bunker: '#f0e7ca', bunkerEdge: '#c2b58a', waste: '#9c8a5c', water: '#2e6e8e', waterBed: '#4b5d3d',
      ob: '#6c8f55', steep: [0.9, 0.94, 0.86], far: '#3f7434',
    },
    water: 'pond',
    backdrop: 'forest',
    clouds: 6,
    decor: { kind: 'tree', color: '#3c7a32', n: 320 },
  },
};

const B = (o) => ({ r: [5, 7], depth: 0.7, ...o });

const holes = [
  { n: 1, name: 'Gatehouse', par: 4, routing: [[0, 0], 120],
    line: [[0, 0], [0, -210], [-14, -348]],
    fw: [{ from: 50, to: -16, w: 32, wAt: [[50, 28], [200, 34], [300, 28]] }],
    green: { r: [13, 15], pin: [3, 3], tilt: [170, 1.5], und: [[-5, -5, 6, 0.2]] },
    bunkers: [B({ s: 216, off: 21, r: [5, 8] }), B({ gs: 236, r: [5, 6] }), B({ gs: 84 })],
    elev: { slope: [180, 0.8] } },

  { n: 2, name: 'Mill Pond', par: 3, routing: [[343, 203], 75],
    line: [[0, 0], [6, -158]],
    fw: [{ from: -32, to: -15, w: 16 }],
    green: { r: [13, 14], pin: [-3, 2], tilt: [180, 1.7], und: [[6, 5, 6, 0.2]] },
    bunkers: [B({ gs: 276, r: [4, 7] }), B({ gs: 25, r: [6, 4] })],
    water: [{ s: 84, off: -4, r: [26, 33] }],
    elev: { teeRaise: 1.5, walls: { inner: 46 } } },

  { n: 3, name: 'Long Ride', par: 5, routing: [[518, 218], 135],
    line: [[0, 0], [14, -220], [-12, -390], [4, -490]],
    fw: [{ from: 50, to: 288, w: 34 }, { from: 334, to: -18, w: 30, wAt: [[334, 30], [440, 26]] }],
    green: { r: [14, 16], rot: 12, pin: [-4, -3], tilt: [140, 1.4], und: [[6, 6, 7, 0.24]] },
    bunkers: [B({ s: 226, off: -22, r: [5, 8] }), B({ s: 242, off: 23 }), B({ s: 420, off: 20, r: [6, 9] }), B({ gs: 258 }), B({ gs: 43, r: [4, 6] })],
    water: [{ path: [[282, -70], [298, -22], [318, 12], [332, 70]], w: 5 }] },

  { n: 4, name: 'The Copse', par: 4, routing: [[863, 634], 150],
    line: [[0, 0], [6, -195], [-52, -310]],
    fw: [{ from: 50, to: -15, w: 32, wAt: [[50, 28], [190, 36], [290, 26]] }],
    green: { r: [12, 14], pin: [2, -3], tilt: [240, 1.4], und: [[-5, 5, 5, 0.2]] },
    bunkers: [B({ s: 214, off: 24, r: [6, 9] }), B({ gs: 117, r: [5, 6] }), B({ gs: 283 })],
    scatter: [{ kind: 'tree', style: ['oak', 'beech', 'pine'], from: 110, to: 235, side: 'L', inner: 17, outer: 46, n: 46, gap: 0.6 }],
    elev: { hills: [{ s: 185, off: -34, radius: 26, height: 2.2 }] } },

  { n: 5, name: 'Beeches', par: 4, routing: [[991, 904], 225],
    line: [[0, 0], [-8, -230], [6, -392]],
    fw: [{ from: 55, to: -18, w: 30, wAt: [[55, 28], [220, 32], [340, 26]] }],
    green: { r: [14, 17], pin: [3, 4], tilt: [180, 1.7], und: [[-6, -6, 6, 0.22]] },
    bunkers: [B({ s: 210, off: -21 }), B({ s: 233, off: 21 }), B({ gs: 219, r: [5, 6] }), B({ gs: 137, r: [5, 6] })],
    place: [{ kind: 'tree', style: 'beech', s: 302, off: -16, scale: 1.25 }],
    elev: { slope: [180, 1.8] } },

  { n: 6, name: 'Kingfisher', par: 3, routing: [[666, 1132], 270],
    line: [[0, 0], [-4, -136]],
    fw: [{ from: -30, to: -14, w: 15 }],
    green: { r: [12, 13], pin: [3, -2], tilt: [100, 1.5], und: [[-5, 4, 5, 0.18]] },
    bunkers: [B({ gs: 264, r: [4, 7] }), B({ gs: 350, r: [6, 4] })],
    water: [{ s: 98, off: 27, r: [19, 29] }],
    elev: { teeRaise: 1 } },

  { n: 7, name: 'Orchard', par: 4, routing: [[458, 1135], 300],
    line: [[0, 0], [-6, -180], [10, -285]],
    fw: [{ from: 48, to: -14, w: 32, wAt: [[48, 28], [190, 36], [262, 24]] }],
    green: { r: [11, 13], pin: [-2, 2], tilt: [200, 1.6], und: [[5, -4, 5, 0.18]] },
    bunkers: [B({ s: 206, off: -21 }), B({ s: 246, off: 18, r: [4, 6] }), B({ gs: 180, r: [5, 3.5] }), B({ gs: 80, r: [4, 6] })],
    place: [{ kind: 'tree', style: 'oak', s: 198, off: 4, scale: 1.2 }],
    scatter: [{ kind: 'tree', style: 'orchard', from: 30, to: 250, side: 'R', inner: 20, outer: 52, n: 60, gap: 1.0 }] },

  { n: 8, name: 'Lake Bend', par: 5, routing: [[157, 965], 345],
    line: [[0, 0], [10, -215], [-40, -385], [-60, -468]],
    fw: [{ from: 52, to: -18, w: 32, wAt: [[52, 28], [215, 36], [300, 30], [420, 26]] }],
    green: { r: [14, 15], pin: [4, 2], tilt: [250, 1.5], und: [[-6, -5, 6, 0.22]] },
    bunkers: [B({ s: 226, off: 24 }), B({ s: 332, off: 22, r: [5, 8] }), B({ s: -46, off: 19 }), B({ gs: 99 }), B({ gs: 347, r: [6, 4] })],
    water: [{ s: 302, off: -58, r: [36, 84], n: 30, wob: 0.07 }] },

  { n: 9, name: 'Home Meadow', par: 4, routing: [[6, 460], 345],
    line: [[0, 0], [-10, -220], [4, -365]],
    fw: [{ from: 52, to: -17, w: 32, wAt: [[52, 28], [215, 34], [320, 26]] }],
    green: { r: [13, 14], pin: [-4, 3], tilt: [150, 1.5], und: [[5, -5, 6, 0.2]] },
    bunkers: [B({ s: 216, off: -22 }), B({ gs: 270 }), B({ gs: 16, r: [6, 4] })],
    water: [{ s: -44, off: 24, r: [14, 17] }] },
];

export const course = buildCourse(cfg, holes);
export default course;
