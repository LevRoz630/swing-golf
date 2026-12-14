// Owner: courses-render. Driving range: flat ground, calm, five target greens.

import { buildHole } from '../build.js';

const cfg = {
  id: 'range',
  name: 'Practice Ground',
  setting: 'range',
  description: 'Flat range with targets from 50 to 250 metres. No wind.',
  stimp: 10,
  firmness: 0.5,
  bunkerDepth: 0.6,
  margin: 0,
  elev: { base: 10, noise: { amp: 0, ampFar: 0, scale: 40 }, walls: null },
  theme: {
    sky: { top: '#447fcb', horizon: '#c9e3f1', bottom: '#b3d2e0' },
    fog: { color: '#c4dde9', near: 380, far: 2100 },
    sun: { bearingDeg: 200, elevDeg: 46, color: '#fffbe9', intensity: 2.5 },
    ambient: { sky: '#d8ecff', ground: '#557a40', intensity: 1.15 },
    colors: {
      rough: '#4f8c3d', roughAlt: '#47843a', fairway: '#66ab47', fairwayAlt: '#70b54e', green: '#57c26a', fringe: '#5eb555',
      tee: '#5fb257', bunker: '#f0e7ca', bunkerEdge: '#c2b58a', waste: '#9c8a5c', water: '#2e6e8e', waterBed: '#4b5d3d',
      ob: '#6c8f55', steep: [0.9, 0.94, 0.86], far: '#417636',
    },
    water: 'pond',
    backdrop: 'forest',
    clouds: 5,
    decor: { kind: 'tree', color: '#3c7a32', n: 220 },
  },
};

const targets = [
  { pos: [-10, -50], distanceM: 50, radiusM: 6 },
  { pos: [14, -100], distanceM: 100, radiusM: 7 },
  { pos: [-18, -150], distanceM: 150, radiusM: 8 },
  { pos: [16, -200], distanceM: 200, radiusM: 9 },
  { pos: [-6, -250], distanceM: 250, radiusM: 10 },
].map((t) => {
  // put each target at its exact distance from the tee
  const k = t.distanceM / Math.hypot(t.pos[0], t.pos[1]);
  return { ...t, pos: [Math.round(t.pos[0] * k * 100) / 100, Math.round(t.pos[1] * k * 100) / 100] };
});

const first = targets[0];
const hole = buildHole(cfg, {
  n: 1, name: 'Range', par: 0,
  line: [[0, 0], first.pos],
  green: { r: [first.radiusM, first.radiusM], pin: [0, 0], tilt: [180, 0] },
  margin: 0,
});
// The green polygon is a plain circle so it matches the target ring.
hole.green.polygon = Array.from({ length: 24 }, (_, i) => [
  Math.round((first.pos[0] + first.radiusM * Math.cos((i / 24) * Math.PI * 2)) * 100) / 100,
  Math.round((first.pos[1] + first.radiusM * Math.sin((i / 24) * Math.PI * 2)) * 100) / 100,
]);
hole.green.center = [first.pos[0], first.pos[1]];
hole.green.undulations = [];
hole.par = 0;
hole.lengthM = 0;
hole.bounds = { minX: -70, maxX: 70, minZ: -300, maxZ: 30 };
hole.fairway = [[[-52, -292], [52, -292], [52, -12], [-52, -12]]];
hole.teeBox = [[-12, -4], [12, -4], [12, 4], [-12, 4]];
hole.wind = { speed: 0, dirDeg: 0 };
hole.targets = targets;
hole.obstacles = [];
hole.elevation.coreBox = { minX: -52, maxX: 52, minZ: -292, maxZ: 4 };
delete hole.windDelta;

export const course = {
  id: 'range', name: cfg.name, setting: 'range', description: cfg.description,
  par: 0, lengthM: 0, stimp: cfg.stimp, firmness: cfg.firmness, theme: cfg.theme,
  holes: [hole],
};
export { hole };
export default course;
