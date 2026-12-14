// Owner: courses-render. Private helper of world.js.
// The ground: the mesh built from the terrain grids (the same triangles as terrain.heightAt),
// and the material that draws every surface on it from the distance maps of surfacemap.js.

import * as THREE from 'three';
import { bearingToDir } from '../shared/geom.js';
import { createRng } from '../shared/rng.js';
import { buildSurfaceMaps, SDF_RANGE_M } from './surfacemap.js';
import { lookOf } from './looks.js';

// One small tiling noise picture, shared by the ground, the sky and the water. Four independent channels.
let noiseTex = null;
export function noiseTexture() {
  if (noiseTex) return noiseTex;
  const N = 128;
  const rng = createRng(20261214);
  const raw = new Float32Array(N * N * 4);
  for (let i = 0; i < raw.length; i++) raw[i] = rng.next();
  // one soft blur so neighbouring texels are related, then stretch back to the full range
  const data = new Uint8Array(N * N * 4);
  for (let c = 0; c < 4; c++) {
    let lo = Infinity, hi = -Infinity;
    const tmp = new Float32Array(N * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const w = (dx === 0 ? 2 : 1) * (dy === 0 ? 2 : 1);
        s += w * raw[((((y + dy + N) % N) * N) + ((x + dx + N) % N)) * 4 + c];
      }
      const v = s / 16;
      tmp[y * N + x] = v;
      if (v < lo) lo = v; if (v > hi) hi = v;
    }
    for (let i = 0; i < N * N; i++) data[i * 4 + c] = Math.round(((tmp[i] - lo) / (hi - lo)) * 255);
  }
  noiseTex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  noiseTex.wrapS = noiseTex.wrapT = THREE.RepeatWrapping;
  noiseTex.magFilter = THREE.LinearFilter;
  noiseTex.minFilter = THREE.LinearMipmapLinearFilter;
  noiseTex.generateMipmaps = true;
  noiseTex.needsUpdate = true;
  return noiseTex;
}

function mapTexture(bytes, w, h) {
  const t = new THREE.DataTexture(bytes, w, h, THREE.RGBAFormat);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  return t;
}

const VERT_PARS = /* glsl */`
attribute float aRelief;
attribute float aTone;
uniform float uRelief;
varying vec3 vWPos;
varying vec3 vWNrm;
varying float vTone;
`;

const FRAG_PARS = /* glsl */`
uniform sampler2D uSdfA;
uniform sampler2D uSdfB;
uniform sampler2D uNoise;
uniform vec4 uMapRect;            // minX, minZ, 1 / sizeX, 1 / sizeZ
uniform vec3 cRough; uniform vec3 cRoughAlt; uniform vec3 cFair; uniform vec3 cFairAlt; uniform vec3 cGreen; uniform vec3 cFringe;
uniform vec3 cTee; uniform vec3 cSand; uniform vec3 cSandEdge; uniform vec3 cWaste; uniform vec3 cBed; uniform vec3 cOb;
uniform vec3 cSteep; uniform vec3 cSteepAlt; uniform vec3 cStraw; uniform vec3 cShade;
uniform vec2 uStripeDir;
uniform vec4 uStripe;             // fairway band m, green band m, weave 0|1, contrast
uniform vec3 uSteep;              // slope start, slope end, noise
uniform vec4 uMisc;               // first cut m, lip m, shade amount, cloud shadow
uniform vec3 uFlow;               // wind x, wind z, time
uniform float uSeaLevel;
uniform vec3 uArc;                // tee x, tee z, spacing in metres (0 = no distance arcs)
varying vec3 vWPos;
varying vec3 vWNrm;
varying float vTone;
float sdm(float v) { return (v - 0.5) * ${(2 * SDF_RANGE_M).toFixed(1)}; }
`;

// Replaces <map_fragment>: sets diffuseColor.rgb from the surface under the pixel.
const FRAG_SURFACE = /* glsl */`
{
  vec2 gp = vWPos.xz;
  float px = length(fwidth(gp));                 // metres covered by one pixel
  float aa = clamp(px * 0.75, 0.05, 3.0);
  vec4 nL = texture2D(uNoise, gp * 0.0011);
  vec4 nM = texture2D(uNoise, gp * 0.0131 + 0.37);
  vec4 nS = texture2D(uNoise, gp * 0.117 + 0.71);
  float nX = texture2D(uNoise, gp * 0.61).a;
  float close = 1.0 - smoothstep(0.004, 0.05, px);          // 1 within a few metres of the camera
  float grain = 0.88 + 0.24 * nS.b;
  float fine = 1.0 + (nX - 0.5) * (0.1 + 0.22 * close);
  // blades: short streaks that only show close up
  float blades = texture2D(uNoise, vec2(gp.x * 2.9, gp.y * 0.55) + nS.rg * 0.3).g;
  fine *= 1.0 + (blades - 0.5) * 0.3 * close;
  vec3 wn = normalize(vWNrm);
  float slope = 1.0 - wn.y;

#ifdef APRON
  vec4 A = vec4(1.0);
  vec4 B = vec4(1.0, 1.0, 0.0, 1.0);
#else
  vec2 muv = (gp - uMapRect.xy) * uMapRect.zw;
  vec4 A = texture2D(uSdfA, muv);
  vec4 B = texture2D(uSdfB, muv);
#endif
  float dF = sdm(A.r), dG = sdm(A.g), dB = sdm(A.b), dT = sdm(A.a);
  float dW = sdm(B.r), dS = sdm(B.g), dO = sdm(B.a);

  // ---- rough: two tones in patches, grain close up
  float tones = smoothstep(0.36, 0.64, nL.r * 0.55 + nM.g * 0.45);
  vec3 col = mix(cRough, cRoughAlt, tones) * grain * fine;
#if STYLE == 0
  // links: pale wisps of fescue through the rough
  col = mix(col, cStraw * grain, smoothstep(0.5, 0.78, nM.a * 0.6 + nS.r * 0.4) * 0.6);
#elif STYLE == 1
  // parkland: darker, lusher patches
  col *= 0.9 + 0.16 * smoothstep(0.3, 0.7, nL.g);
#else
  // canyon: desert floor with pale sand drifts and dark pebbles
  col = mix(col, cStraw * grain, smoothstep(0.52, 0.8, nL.g * 0.5 + nM.a * 0.5) * 0.55);
  col *= 1.0 - 0.3 * smoothstep(0.74, 0.82, nS.r) * (1.0 - smoothstep(0.05, 0.3, px));
#endif

  // ---- waste sand: rippled, flecked, never as clean as a bunker
  float inS = 1.0 - smoothstep(-aa, aa, dS);
  vec3 waste = cWaste * (0.9 + 0.18 * nS.g) * fine;
  waste *= 0.965 + 0.07 * sin(dot(gp, vec2(0.83, 0.56)) * 2.6 + nM.r * 9.0) * (1.0 - smoothstep(0.3, 1.2, px));
  waste = mix(waste, cSandEdge, smoothstep(0.7, 0.8, nS.r) * 0.45);
  waste = mix(waste, col, smoothstep(-1.6, 0.2, dS) * smoothstep(0.45, 0.75, nM.b) * 0.7);    // ragged edge
  col = mix(col, waste, inS);

  // ---- bare steep ground: dune faces, banks, rock walls
  float steep = smoothstep(uSteep.x, uSteep.y, slope + (nM.r - 0.5) * uSteep.z);
#if STYLE == 2
  // layered rock: bands that follow height, bent a little by noise
  float bandY = vWPos.y * 0.36 + nL.b * 2.2 + nM.g * 0.35;
  float layer = texture2D(uNoise, vec2(bandY * 0.031, 0.37)).r;
  vec3 rock = mix(cSteep, cSteepAlt, smoothstep(0.3, 0.7, layer));
  float lines = smoothstep(0.0, 0.12, abs(fract(bandY * 1.3) - 0.5) - 0.38);
  rock *= 1.0 - 0.2 * lines * (1.0 - smoothstep(0.2, 0.9, px));
  rock *= 0.86 + 0.24 * nS.g;
  float rockAmt = steep;
  col = mix(col, rock, steep);
#elif STYLE == 0
  // dunes: sand shows through where the face is steep
  vec3 dune = mix(cSteep, cSteepAlt, smoothstep(0.35, 0.7, nS.g * 0.6 + nM.b * 0.4)) * grain;
  float rockAmt = 0.0;
  col = mix(col, dune, steep * 0.85);
#else
  vec3 bank = mix(cSteep, cSteepAlt, nM.b) * grain;
  float rockAmt = 0.0;
  col = mix(col, bank, steep * 0.8);
#endif

#ifdef APRON
#if STYLE == 0
  // land beyond the hole on the links: beach where it meets the sea, sea bed under it
  col = mix(col, cWaste * (0.9 + 0.18 * nS.g), 1.0 - smoothstep(uSeaLevel + 0.5, uSeaLevel + 1.6, vWPos.y));
  col = mix(col, cBed, 1.0 - smoothstep(uSeaLevel - 0.8, uSeaLevel + 0.15, vWPos.y));
#endif
#else
  // ---- out of bounds ground inside the hole rectangle
  col = mix(col, mix(col, cOb, 0.55), 1.0 - smoothstep(-aa, aa, dO));

  // ---- first cut, then fairway with mowing bands
  float inCut = 1.0 - smoothstep(-aa, aa, dF - uMisc.x);
  vec3 cut = mix(cFair, cRough, 0.5) * (0.9 + 0.2 * nS.b) * fine;
  col = mix(col, cut, inCut * step(0.01, uMisc.x));
  float inF = 1.0 - smoothstep(-aa, aa, dF);
  float sw = uStripe.x;
  float e1 = clamp(px / sw, 0.0, 0.5);
  float s1 = abs(fract(dot(gp, uStripeDir) / (2.0 * sw)) * 2.0 - 1.0);
  float band = smoothstep(0.5 - e1, 0.5 + e1, s1);
  if (uStripe.z > 0.5) {
    float s2 = abs(fract(dot(gp, vec2(-uStripeDir.y, uStripeDir.x)) / (2.0 * sw)) * 2.0 - 1.0);
    band = 0.5 * (band + smoothstep(0.5 - e1, 0.5 + e1, s2));
  }
  float bandFade = uStripe.w * (1.0 - smoothstep(sw * 0.35, sw * 1.4, px));
  float bandMix = mix(0.5, band, bandFade);
  vec3 fair = mix(cFair, cFairAlt, bandMix) * (0.955 + 0.09 * bandMix);
  fair *= (0.92 + 0.16 * nM.g) * (0.95 + 0.1 * nS.b) * fine;
#if STYLE == 0
  fair = mix(fair, cStraw * 0.92, smoothstep(0.55, 0.85, nL.b * 0.5 + nM.a * 0.5) * 0.3);   // dry patches on firm turf
#endif
  if (uArc.z > 0.0) {
    // range: a white arc every 50 m from the tee
    float rd = length(gp - uArc.xy);
    float da = abs(fract(rd / uArc.z + 0.5) - 0.5) * uArc.z;
    fair = mix(fair, vec3(0.92), (1.0 - smoothstep(0.12, 0.12 + max(aa, 0.08), da)) * step(25.0, rd) * 0.8);
  }
  col = mix(col, fair, inF);

  // ---- fringe collar and green
  float inFr = 1.0 - smoothstep(-aa, aa, dG - 1.5);
  col = mix(col, cFringe * (0.94 + 0.12 * nS.b) * fine, inFr);

  // ---- tee: mown tight, bands along the line of play
  float inT = 1.0 - smoothstep(-aa, aa, dT);
  float e2 = clamp(px / uStripe.y, 0.0, 0.5);
  float gs1 = abs(fract(dot(gp, vec2(-uStripeDir.y, uStripeDir.x)) / (2.0 * uStripe.y)) * 2.0 - 1.0);
  float gband = smoothstep(0.5 - e2, 0.5 + e2, gs1);
  float gFade = 1.0 - smoothstep(uStripe.y * 0.35, uStripe.y * 1.4, px);
  float e3 = clamp(px / 0.55, 0.0, 0.5);
  float ts = abs(fract(dot(gp, vec2(-uStripeDir.y, uStripeDir.x)) / 1.1) * 2.0 - 1.0);
  float tband = smoothstep(0.5 - e3, 0.5 + e3, ts);
  vec3 tee = cTee * mix(1.0, mix(0.95, 1.05, tband), 1.0 - smoothstep(0.2, 0.8, px)) * fine;
  tee *= 0.93 + 0.14 * nS.g;
  tee = mix(tee, cStraw * 0.8, smoothstep(0.64, 0.82, nS.r * 0.6 + nM.b * 0.4) * 0.13);   // divots and wear
  tee *= 1.0 - 0.12 * smoothstep(-0.45, 0.0, dT);                    // worn edge
  col *= 1.0 - 0.16 * (1.0 - smoothstep(0.0, 1.1, dT)) * (1.0 - inT); // the bank round the tee
  col = mix(col, tee, inT);

  // ---- bunker: raked sand, a dark lip under the edge
  float inB = 1.0 - smoothstep(-aa, aa, dB);
  vec3 sand = cSand * (0.92 + 0.1 * nS.g + 0.06 * nX);
  sand *= 1.0 - 0.06 * (0.5 + 0.5 * sin(dB * 13.0 + nM.r * 5.0)) * (1.0 - smoothstep(0.03, 0.14, px));
#if STYLE == 0
  // revetted face: stacked turf in layers down the wall of a pot bunker
  float wall = smoothstep(-uMisc.y, -uMisc.y + 0.25, dB);
  float sodE = clamp(px * 5.0, 0.02, 0.5);
  float sod = smoothstep(0.5 - sodE, 0.5 + sodE, abs(fract(vWPos.y * 4.5) * 2.0 - 1.0));
  vec3 revet = mix(vec3(0.2, 0.15, 0.08), vec3(0.34, 0.33, 0.15), mix(0.5, sod, 1.0 - smoothstep(0.03, 0.12, px))) * (0.85 + 0.3 * nS.b);
  sand = mix(sand, revet, wall);
#else
  sand = mix(sand, cSandEdge, smoothstep(-uMisc.y, -0.03, dB) * 0.75);
#endif
  col = mix(col, sand, inB);
  // grass collar: a touch darker just outside the edge, where the lip casts its shade
  col *= 1.0 - 0.14 * (1.0 - smoothstep(0.0, 0.5, abs(dB - 0.22))) * (1.0 - inB);

  float inG = 1.0 - smoothstep(-aa, aa, dG);
  float gs2 = abs(fract(dot(gp, uStripeDir) / (2.0 * uStripe.y)) * 2.0 - 1.0);
  float gb2 = smoothstep(0.5 - e2, 0.5 + e2, gs2);
  vec3 green = cGreen * mix(1.0, mix(0.968, 1.032, gb2), gFade);
  green *= 1.0 + vTone * 0.11;                                       // high ground lighter, low ground darker
  green *= 0.985 + 0.03 * nX;
  col = mix(col, green, inG);

  // ---- bed under water, or the dry wash
  float inW = 1.0 - smoothstep(-aa, aa, dW);
#if STYLE == 2
  vec3 bed = cBed * (0.88 + 0.22 * nS.g) * fine;
  bed = mix(bed, vec3(0.36, 0.27, 0.2), smoothstep(0.7, 0.78, nS.r) * 0.8 * (1.0 - smoothstep(0.05, 0.3, px)));   // stones
  bed *= 0.93 + 0.1 * smoothstep(0.42, 0.5, abs(fract(nM.b * 5.0 + dW * 0.15) - 0.5));                         // cracked silt
  bed = mix(bed, bed * 0.72, smoothstep(-1.1, -0.1, dW));                                                     // cut bank
#else
  vec3 bed = mix(cBed, cBed * 0.35, smoothstep(0.0, -4.5, dW)) * grain;
  col = mix(col, col * 0.78, (1.0 - smoothstep(0.0, 0.8, dW)) * (1.0 - inW));                                  // damp margin
#endif
  col = mix(col, bed, inW);

  // ---- shade under trees and rocks, where the shadow map does not reach
  col *= mix(vec3(1.0), cShade, B.b * uMisc.z);
#endif

  // ---- drifting cloud shadows
  float cs = texture2D(uNoise, gp * 0.0007 + uFlow.xy * uFlow.z * 0.0016).g * 0.6 + texture2D(uNoise, gp * 0.0019 + uFlow.xy * uFlow.z * 0.0016 + 0.3).r * 0.4;
  col *= 1.0 - uMisc.w * smoothstep(0.5, 0.68, cs);

  diffuseColor.rgb = col;
  groundRock = rockAmt;
}
`;

// After <normal_fragment_begin>: rock is lit by its facets, grass by the smooth normal.
const FRAG_NORMAL = /* glsl */`
#if STYLE == 2
{
  vec3 faceN = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
  normal = normalize(mix(normal, faceN, groundRock * 0.85));
}
#endif
`;

export function createGroundMaterial(course, hole, maps, { apron = false, seaLevel = 0 } = {}) {
  const look = lookOf(course);
  const c = course.theme.colors;
  const col = (hex) => new THREE.Color(hex);
  const play = hole.centerline;
  const end = play[play.length - 1];
  const chord = Math.atan2(end[0] - play[0][0], -(end[1] - play[0][1])) * 180 / Math.PI;
  const sd = bearingToDir(chord + 90 + look.stripeTurnDeg);      // direction the band pattern varies along
  const uniforms = {
    uSdfA: { value: maps ? maps.texA : null }, uSdfB: { value: maps ? maps.texB : null }, uNoise: { value: noiseTexture() },
    uMapRect: { value: maps ? new THREE.Vector4(maps.minX, maps.minZ, 1 / maps.sizeX, 1 / maps.sizeZ) : new THREE.Vector4(0, 0, 1, 1) },
    cRough: { value: col(c.rough) }, cRoughAlt: { value: col(c.roughAlt) }, cFair: { value: col(c.fairway) }, cFairAlt: { value: col(c.fairwayAlt) },
    cGreen: { value: col(c.green) }, cFringe: { value: col(c.fringe) }, cTee: { value: col(c.tee) }, cSand: { value: col(c.bunker) },
    cSandEdge: { value: col(c.bunkerEdge) }, cWaste: { value: col(c.waste) }, cBed: { value: col(c.waterBed) }, cOb: { value: col(c.ob) },
    cSteep: { value: col(look.steepColor) }, cSteepAlt: { value: col(look.steepAlt) }, cStraw: { value: col(look.straw) }, cShade: { value: col(look.shade.tint) },
    uStripeDir: { value: new THREE.Vector2(sd[0], sd[1]) },
    uStripe: { value: new THREE.Vector4(look.stripeM, look.greenStripeM, look.weave, look.stripeContrast) },
    uSteep: { value: new THREE.Vector3(look.steep[0], look.steep[1], look.steep[2]) },
    uMisc: { value: new THREE.Vector4(look.cutM, look.lipM, look.shade.amount, look.cloudShadow) },
    uFlow: { value: new THREE.Vector3(0, 0, 0) },
    uSeaLevel: { value: seaLevel },
    uArc: { value: new THREE.Vector3(hole.tees[0].pos[0], hole.tees[0].pos[1], hole.targets && hole.targets.length ? 50 : 0) },
    uRelief: { value: look.relief },
  };
  const mat = new THREE.MeshLambertMaterial({ color: '#ffffff', side: apron ? THREE.DoubleSide : THREE.FrontSide });
  mat.defines = { STYLE: look.style, ...(apron ? { APRON: 1 } : {}) };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n  objectNormal = normalize(vec3(objectNormal.x * (1.0 + aRelief * uRelief), objectNormal.y, objectNormal.z * (1.0 + aRelief * uRelief)));')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vWPos = position;\n  vWNrm = normal;\n  vTone = aTone;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAG_PARS}`)
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( diffuse, opacity );\n  float groundRock = 0.0;')
      .replace('#include <map_fragment>', FRAG_SURFACE)
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>\n${FRAG_NORMAL}`);
  };
  mat.customProgramCacheKey = () => `ground-${look.style}-${apron ? 1 : 0}`;
  mat.userData.uniforms = uniforms;
  return mat;
}

// Ground mesh from the terrain grids. Same triangles as terrain.heightAt.
export function buildGround(course, hole, terrain, { sun = null } = {}) {
  const { cell, sub, nx, nz, coarse, fineIdx, fine, fineCells } = terrain.grid;
  const b = terrain.bounds;
  const cw = nx + 1, s1 = sub + 1, subN = s1 * s1;
  const nVert = cw * (nz + 1) + fineCells * subN;
  const pos = new Float32Array(nVert * 3), nrm = new Float32Array(nVert * 3), relief = new Float32Array(nVert), tone = new Float32Array(nVert);
  const H = terrain.heightAt;

  const maps = buildSurfaceMaps(hole, terrain, { sun });
  // how far the green rises and falls, for the height tint
  const g = hole.green;
  let span = 0.2;
  for (const p of g.polygon) span = Math.max(span, Math.abs(H(p[0], p[1]) - terrain.greenHeight));
  const greenLike = !!(hole.targets && hole.targets.length);

  const put = (v, x, y, z, eps, fineCell) => {
    pos[v * 3] = x; pos[v * 3 + 1] = y; pos[v * 3 + 2] = z;
    const dx = (H(x + eps, z) - H(x - eps, z)) / (2 * eps), dz = (H(x, z + eps) - H(x, z - eps)) / (2 * eps);
    const inv = 1 / Math.sqrt(dx * dx + 1 + dz * dz);
    nrm[v * 3] = -dx * inv; nrm[v * 3 + 1] = inv; nrm[v * 3 + 2] = -dz * inv;
    if (fineCell) {
      // on and just round the green the light exaggerates the slope and high ground is tinted lighter
      const d = maps.sample(maps.a, 1, x, z);
      if (d < 3) {
        const w = d <= 0.5 ? 1 : 1 - (d - 0.5) / 2.5;
        relief[v] = w;
        if (!greenLike) tone[v] = Math.max(-1, Math.min(1, (y - terrain.greenHeight) / span)) * w;
      }
      // bunkers: the same trick, weaker, so a shallow hollow still shows a lit side and a shaded side
      const db = maps.sample(maps.a, 2, x, z);
      if (db < 0.6 && relief[v] < 0.35) relief[v] = 0.35 * (db <= 0 ? 1 : 1 - db / 0.6);
    }
  };

  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) put(j * cw + i, b.minX + i * cell, coarse[j * cw + i], b.minZ + j * cell, cell, false);

  const nTri = terrain.grid.triangles;
  const index = new Uint32Array(nTri * 3);
  let k = 0;
  const fineBase = cw * (nz + 1);
  const fstep = cell / sub;
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const f = fineIdx[j * nx + i];
    if (f < 0) {
      const a = j * cw + i, c = a + 1, d = a + cw, e = d + 1;      // a=00 c=10 d=01 e=11
      index[k++] = a; index[k++] = d; index[k++] = e;
      index[k++] = a; index[k++] = e; index[k++] = c;
    } else {
      const base = fineBase + f * subN;
      const x0 = b.minX + i * cell, z0 = b.minZ + j * cell;
      for (let q = 0; q <= sub; q++) for (let p = 0; p <= sub; p++) put(base + q * s1 + p, x0 + p * fstep, fine[f * subN + q * s1 + p], z0 + q * fstep, fstep, true);
      for (let q = 0; q < sub; q++) for (let p = 0; p < sub; p++) {
        const a = base + q * s1 + p, c = a + 1, d = a + s1, e = d + 1;
        index[k++] = a; index[k++] = d; index[k++] = e;
        index[k++] = a; index[k++] = e; index[k++] = c;
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geo.setAttribute('aRelief', new THREE.BufferAttribute(relief, 1));
  geo.setAttribute('aTone', new THREE.BufferAttribute(tone, 1));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  geo.computeBoundingSphere();

  maps.texA = mapTexture(maps.a, maps.width, maps.height);
  maps.texB = mapTexture(maps.b, maps.width, maps.height);
  const mat = createGroundMaterial(course, hole, maps);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'ground';
  mesh.receiveShadow = true;
  return {
    mesh, geo, mat, maps, triangles: nTri,
    dispose() { geo.dispose(); mat.dispose(); maps.texA.dispose(); maps.texB.dispose(); },
  };
}
