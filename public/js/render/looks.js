// Owner: courses-render. Private helper of render/. Pure data, no three.
// How each setting is drawn: ground detail, sky, clouds, water, flags and tee furniture.
// Colours that the HUD map also needs stay in course.theme.colors; everything here is 3D only.

const base = {
  style: 1,                       // shader variant: 0 links, 1 parkland, 2 canyon
  // ground
  stripeM: 7, greenStripeM: 1.6, weave: 0,          // mowing: band width on fairways and greens, 1 = criss-cross
  stripeTurnDeg: 0,                                 // stripes run across the line of play, turned by this
  stripeContrast: 1,
  cutM: 3,                                          // width of the first cut round the fairway
  steep: [0.07, 0.2, 0.05],                         // slope (1 - normal.y) where bare ground starts and ends, and noise
  lipM: 0.4,                                        // dark band under a bunker edge
  relief: 7,                                        // how much the lighting exaggerates green slopes
  shade: { amount: 0.55, tint: '#5a6f8a' },         // baked shade under trees and rocks
  cloudShadow: 0.12,
  straw: '#b9a565', steepColor: '#6f7a4a', steepAlt: '#5f6c40', cut: null,
  // sky
  sky: { curve: 0.5, haze: 0.05, sunSize: 1 },
  clouds: { cover: 0.42, soft: 0.16, scale: 0.55, color: '#ffffff', shade: '#b8c4d2', alpha: 0.95, speed: 0.004, streak: 1 },
  // water
  water: { deep: '#1f4f6e', shallow: '#4f8f8a', foam: '#f2f6f4', foamAmount: 0.0, chop: 0.5, swell: 0.0, alpha: 0.72, depthM: 5, caps: 0 },
  // things
  flag: '#e3382c', marker: '#2f6fd0', markerShape: 'block',
  tuft: null, reeds: false, pads: false,
};

export const LOOKS = {
  links: {
    ...base,
    style: 0,
    stripeM: 8, greenStripeM: 1.8, weave: 0, stripeTurnDeg: 90, stripeContrast: 0.8, cutM: 2.4,
    steep: [0.05, 0.16, 0.06],
    lipM: 0.85, relief: 7,
    shade: { amount: 0.5, tint: '#66748a' },
    cloudShadow: 0.2,
    straw: '#c9b672', steepColor: '#d8c890', steepAlt: '#a6a565',
    sky: { curve: 0.42, haze: 0.07, sunSize: 0.9 },
    clouds: { cover: 0.6, soft: 0.22, scale: 0.42, color: '#f6f7f8', shade: '#9aa7b6', alpha: 0.96, speed: 0.011, streak: 1.9 },
    water: { deep: '#1d4f72', shallow: '#4fa39b', foam: '#f4f8f6', foamAmount: 0.9, chop: 0.75, swell: 0.5, alpha: 0.86, depthM: 7, caps: 0.3, bank: 0.0,
      inland: { deep: '#2b4f5a', shallow: '#5d8f86', foamAmount: 0.12, chop: 0.45, swell: 0, alpha: 0.78, depthM: 2.5, caps: 0, bank: 0.5 } },
    flag: '#f2c22e', marker: '#f4f1e4', markerShape: 'stone',
    tuft: { n: 1700, h: [0.7, 1.5] },
  },
  parkland: {
    ...base,
    style: 1,
    stripeM: 5, greenStripeM: 1.5, weave: 0, stripeTurnDeg: 90, stripeContrast: 1, cutM: 3.2,
    steep: [0.12, 0.3, 0.05],
    lipM: 0.45, relief: 7,
    shade: { amount: 0.62, tint: '#4c6480' },
    cloudShadow: 0.1,
    straw: '#7f9a48', steepColor: '#4f7a3a', steepAlt: '#44703a',
    sky: { curve: 0.55, haze: 0.04, sunSize: 1 },
    clouds: { cover: 0.36, soft: 0.1, scale: 0.6, color: '#ffffff', shade: '#bcc8d8', alpha: 0.97, speed: 0.003, streak: 1 },
    water: { deep: '#1c4a55', shallow: '#4d8676', foam: '#e9f1ea', foamAmount: 0.15, chop: 0.35, swell: 0, alpha: 0.8, depthM: 4, caps: 0 },
    flag: '#e3382c', marker: '#2f6fd0', markerShape: 'block',
    reeds: true, pads: true,
  },
  canyon: {
    ...base,
    style: 2,
    stripeM: 6, greenStripeM: 1.5, weave: 0, stripeTurnDeg: 0, stripeContrast: 0.85, cutM: 2.2,
    steep: [0.045, 0.14, 0.05],
    lipM: 0.4, relief: 7,
    shade: { amount: 0.6, tint: '#7a5a6e' },
    cloudShadow: 0.0,
    straw: '#d9b98a', steepColor: '#b8603c', steepAlt: '#e0a878',
    sky: { curve: 0.6, haze: 0.16, sunSize: 1.3 },
    clouds: { cover: 0.22, soft: 0.2, scale: 0.36, color: '#ffe9cf', shade: '#d9a98c', alpha: 0.8, speed: 0.002, streak: 3.2 },
    water: { deep: '#3a5d63', shallow: '#7a9a8a', foam: '#f0e8d8', foamAmount: 0, chop: 0.3, swell: 0, alpha: 0.7, depthM: 3, caps: 0 },
    flag: '#f4f1e6', marker: '#d7572f', markerShape: 'rock',
  },
};
LOOKS.range = {
  ...LOOKS.parkland,
  stripeM: 10, weave: 0, stripeTurnDeg: 0, stripeContrast: 0.9, cutM: 0,
  clouds: { ...LOOKS.parkland.clouds, cover: 0.28 },
  reeds: false, pads: false,
};

export const lookOf = (course) => LOOKS[course.setting] || LOOKS.parkland;

// Landmarks in the course frame (same axes as Hole.routing), so the same thing is seen from every hole.
// pos is [east, south] in metres from the first tee.
export const LANDMARKS = {
  links: [
    { kind: 'lighthouse', pos: [330, -1560], scale: 1 },
    { kind: 'stack', pos: [420, -620], scale: 1.4 }, { kind: 'stack', pos: [470, -700], scale: 0.9 }, { kind: 'stack', pos: [520, -180], scale: 1.1 },
    { kind: 'stack', pos: [390, -1180], scale: 1.0 }, { kind: 'stack', pos: [610, -1040], scale: 1.6 }, { kind: 'stack', pos: [360, 260], scale: 1.2 },
    { kind: 'hut', pos: [-70, 70], scale: 1 },
  ],
  parkland: [
    { kind: 'clubhouse', pos: [-70, 120], scale: 1 },
    { kind: 'spire', pos: [620, -260], scale: 1 },
  ],
  canyon: [
    { kind: 'arch', pos: [-760, 420], scale: 1 },
    { kind: 'butte', pos: [760, 620], scale: 1.2 }, { kind: 'butte', pos: [-1080, -720], scale: 1.5 }, { kind: 'butte', pos: [520, -900], scale: 1.0 },
    { kind: 'butte', pos: [1100, -260], scale: 1.7 }, { kind: 'butte', pos: [-260, 1050], scale: 1.3 }, { kind: 'butte', pos: [-1250, 180], scale: 1.1 },
    { kind: 'butte', pos: [150, -1250], scale: 1.4 },
  ],
  range: [{ kind: 'clubhouse', pos: [-95, 70], scale: 0.9 }],
};

// Course frame point → hole frame point. Inverse of course/build.js routedCenterline.
export function toHoleFrame(hole, p) {
  const r = hole.routing || { origin: [0, 0], bearingDeg: 0 };
  const a = (r.bearingDeg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const dx = p[0] - r.origin[0], dz = p[1] - r.origin[1];
  return [dx * c + dz * s, -dx * s + dz * c];
}
