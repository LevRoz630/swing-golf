// Owner: courses-render. Private helper of scenery.js.
// Water with some life: moving ripples, the sky mirrored at a low angle, sun glitter,
// shallows near the bank and foam where the sea meets the shore. One material per hole,
// shared by every pond, stream and the sea.

import * as THREE from 'three';
import { noiseTexture } from './ground.js';
import { SDF_RANGE_M } from './surfacemap.js';

const VERT = /* glsl */`
varying vec3 vWPos;
#include <fog_pars_vertex>
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWPos = wp.xyz;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const FRAG = /* glsl */`
uniform sampler2D uNoise;
uniform sampler2D uSdfB;
uniform vec4 uMapRect;
uniform vec3 uDeep; uniform vec3 uShallow; uniform vec3 uFoam;
uniform vec3 uSkyTop; uniform vec3 uSkyHorizon;
uniform vec3 uSunDir; uniform vec3 uSunCol;
uniform vec4 uWave;      // chop, swell, alpha, depth m
uniform vec4 uFlow;      // wind x, wind z, time, wind speed
uniform vec2 uFoamCaps;  // shore foam, whitecaps
uniform vec4 uBank;      // colour mirrored at a low angle, and how much
varying vec3 vWPos;
#include <fog_pars_fragment>
void main() {
  vec2 p = vWPos.xz;
  vec3 toCam = cameraPosition - vWPos;
  float dist = length(toCam);
  vec3 V = toCam / dist;
  vec2 flow = uFlow.xy * uFlow.z;
  float near = 1.0 / (1.0 + dist * 0.012);
  // ripples are stretched across the wind, so they read as wind on water and not as static
  vec2 wd = normalize(uFlow.xy + vec2(1e-4, 0.0));
  vec2 ps = wd * dot(p, wd) * 1.9 + vec2(-wd.y, wd.x) * dot(p, vec2(-wd.y, wd.x)) * 0.6;
  vec2 w1 = texture2D(uNoise, ps * 0.043 + flow * 0.016).rg - 0.5;
  vec2 w2 = texture2D(uNoise, ps * 0.151 - flow * 0.031 + 0.4).ba - 0.5;
  vec2 w3 = texture2D(uNoise, p * 0.0093 + flow * 0.005).gb - 0.5;
  vec2 tilt = (w1 * 0.55 + w2 * 0.45 * near) * uWave.x + w3 * uWave.y;
  vec3 N = normalize(vec3(tilt.x, 1.0, tilt.y));
  float fres = 0.04 + 0.96 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
  // depth from the distance to the bank
  vec2 muv = (p - uMapRect.xy) * uMapRect.zw;
  float inMap = step(0.0, muv.x) * step(muv.x, 1.0) * step(0.0, muv.y) * step(muv.y, 1.0);
  float dW = mix(-${SDF_RANGE_M.toFixed(1)}, (texture2D(uSdfB, muv).r - 0.5) * ${(2 * SDF_RANGE_M).toFixed(1)}, inMap);
  float depth = clamp(-dW / uWave.w, 0.0, 1.0);
  vec3 body = mix(uShallow, uDeep, depth);
  body *= 0.94 + 0.12 * (w1.x * 0.5 + w3.y + 0.5);
  vec3 R = reflect(-V, N);
  vec3 sky = mix(uSkyHorizon, uSkyTop, pow(clamp(R.y, 0.0, 1.0), 0.6));
  // at a low angle still water mirrors the far bank (trees, dunes, rock), not the bright horizon
  sky = mix(sky, uBank.rgb, uBank.a * (1.0 - smoothstep(0.02, 0.2, R.y + (w1.x + w2.y) * 0.08)));
  vec3 col = mix(body, sky, clamp(fres, 0.0, 0.8));
  // sun: a tight glint and a wide glitter path broken by the ripples
  float sdot = max(dot(R, uSunDir), 0.0);
  col += uSunCol * (pow(sdot, 260.0) * 1.4 + pow(sdot, 22.0) * 0.16 * smoothstep(0.1, 0.4, w2.x + w1.y + 0.5));
  // foam washing in and out along the shore
  float wash = 0.5 + 0.5 * sin(uFlow.z * 0.8 + w3.x * 9.0 + p.x * 0.05);
  float lace = texture2D(uNoise, p * 0.23 + flow * 0.03).r;
  float foam = smoothstep(-1.3 - 1.4 * wash, -0.15, dW) * smoothstep(0.32, 0.55, lace + wash * 0.25) * uFoamCaps.x * inMap;
  // whitecaps out at sea when it blows
  float caps = smoothstep(0.74, 0.8, texture2D(uNoise, ps * 0.021 + flow * 0.011).a * 0.62 + lace * 0.38) * uFoamCaps.y * clamp((uFlow.w - 3.0) / 6.0, 0.0, 1.0) * depth;
  col = mix(col, uFoam, clamp(foam + caps, 0.0, 1.0) * 0.9);
  float alpha = mix(uWave.z * 0.55, 1.0, max(max(depth * uWave.z + (1.0 - uWave.z) * depth * depth, fres), foam));
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

// sea: true for the open sea, false for ponds, streams and burns (calmer, no surf).
export function makeWaterMaterial(theme, look, sunDir, maps, { sea = true } = {}) {
  const c = (hex) => new THREE.Color(hex);
  const w = sea || !look.water.inland ? look.water : { ...look.water, ...look.water.inland };
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
    uDeep: { value: c(w.deep) }, uShallow: { value: c(w.shallow) }, uFoam: { value: c(w.foam) },
    uSkyTop: { value: c(theme.sky.top) }, uSkyHorizon: { value: c(theme.sky.horizon) },
    uSunDir: { value: sunDir.clone() }, uSunCol: { value: c(theme.sun.color) },
    uWave: { value: new THREE.Vector4(w.chop, w.swell, w.alpha, w.depthM) },
    uFlow: { value: new THREE.Vector4(1, 0, 0, 0) },
    uFoamCaps: { value: new THREE.Vector2(w.foamAmount, w.caps) },
    uBank: { value: new THREE.Vector4(...c(theme.colors.far).multiplyScalar(0.55).toArray(), w.bank ?? 0.75) },
    uMapRect: { value: new THREE.Vector4(maps.minX, maps.minZ, 1 / maps.sizeX, 1 / maps.sizeZ) },
  }]);
  // textures are set after the merge: merging clones values, and a cloned texture would be uploaded twice
  uniforms.uNoise = { value: noiseTexture() };
  uniforms.uSdfB = { value: maps.texB };
  const mat = new THREE.ShaderMaterial({ uniforms, vertexShader: VERT, fragmentShader: FRAG, transparent: true, fog: true, side: THREE.DoubleSide, depthWrite: false });
  let t = 0;
  return {
    mat,
    setWind(dx, dz, speed) { uniforms.uFlow.value.x = dx; uniforms.uFlow.value.y = dz; uniforms.uFlow.value.w = speed; },
    update(dt, speed) { t += dt * (0.5 + speed * 0.12); uniforms.uFlow.value.z = t; },
    dispose() { mat.dispose(); },
  };
}
