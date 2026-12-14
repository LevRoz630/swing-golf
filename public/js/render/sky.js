// Owner: courses-render. Private helper of scenery.js.
// The sky: a dome that follows the camera, with a gradient, the sun and its haze, and drifting clouds.
// One draw call, no textures of its own (it shares the small noise picture of ground.js).

import * as THREE from 'three';
import { noiseTexture } from './ground.js';

const VERT = /* glsl */`
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * p;
  gl_Position.z = gl_Position.w * 0.99999;      // always behind everything
}
`;

const FRAG = /* glsl */`
uniform sampler2D uNoise;
uniform vec3 uTop; uniform vec3 uHorizon; uniform vec3 uBottom;
uniform vec3 uSunDir; uniform vec3 uSunCol;
uniform vec3 uCloud; uniform vec3 uCloudShade;
uniform vec4 uSky;        // curve, haze, sun size, time
uniform vec4 uClouds;     // cover, soft, scale, alpha
uniform vec3 uDrift;      // wind x, wind z, streak
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  vec3 col = h >= 0.0 ? mix(uHorizon, uTop, pow(h, uSky.x)) : mix(uHorizon, uBottom, min(1.0, -h * 4.0));
  float s = max(dot(d, uSunDir), 0.0);
  // haze round the sun, strongest near the horizon
  float low = 1.0 - smoothstep(0.0, 0.5, h);
  col += uSunCol * (pow(s, 8.0) * uSky.y * (0.6 + 1.6 * low) + pow(s, 64.0) * 0.18);
  if (h > 0.01) {
    // clouds on a flat layer overhead: stretched along the wind, thinner toward the horizon
    vec2 q = d.xz / (h + 0.1) * uClouds.z;
    vec2 wdir = normalize(uDrift.xy + vec2(1e-4, 0.0));
    vec2 across = vec2(-wdir.y, wdir.x);
    q = wdir * dot(q, wdir) / uDrift.z + across * dot(q, across);
    q += wdir * uSky.w;
    float n = texture2D(uNoise, q * 0.11).r * 0.5 + texture2D(uNoise, q * 0.27 + 0.31).g * 0.3 + texture2D(uNoise, q * 0.71 + 0.63).b * 0.2;
    float edge = 1.0 - uClouds.x;
    float c = smoothstep(edge - uClouds.y, edge + uClouds.y, n);
    // lit from the sun side: sample the layer a step toward the sun
    float n2 = texture2D(uNoise, (q + uSunDir.xz * 0.35) * 0.11).r * 0.5 + texture2D(uNoise, (q + uSunDir.xz * 0.35) * 0.27 + 0.31).g * 0.3 + 0.1;
    float thick = smoothstep(edge - 0.05, edge + 0.3, n2);
    vec3 cc = mix(uCloud, uCloudShade, thick * 0.85);
    cc += uSunCol * pow(s, 10.0) * 0.35 * (1.0 - thick);
    float fade = smoothstep(0.01, 0.16, h);
    col = mix(col, mix(uHorizon, cc, fade * 0.75 + 0.25), c * uClouds.w * fade);
  }
  // the sun itself
  float disc = smoothstep(1.0 - 0.00028 * uSky.z, 1.0 - 0.00016 * uSky.z, s);
  col = mix(col, vec3(1.0, 0.97, 0.88) * 1.25 + uSunCol * 0.2, disc);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export function makeSky(theme, look, sunDir) {
  const geo = new THREE.SphereGeometry(2400, 32, 16);
  const c = (hex) => new THREE.Color(hex);
  const uniforms = {
    uNoise: { value: noiseTexture() },
    uTop: { value: c(theme.sky.top) }, uHorizon: { value: c(theme.sky.horizon) }, uBottom: { value: c(theme.sky.bottom) },
    uSunDir: { value: sunDir.clone() }, uSunCol: { value: c(theme.sun.color) },
    uCloud: { value: c(look.clouds.color) }, uCloudShade: { value: c(look.clouds.shade) },
    uSky: { value: new THREE.Vector4(look.sky.curve, look.sky.haze, look.sky.sunSize, 0) },
    uClouds: { value: new THREE.Vector4(look.clouds.cover, look.clouds.soft, look.clouds.scale, look.clouds.alpha) },
    uDrift: { value: new THREE.Vector3(1, 0, look.clouds.streak) },
  };
  const mat = new THREE.ShaderMaterial({ uniforms, vertexShader: VERT, fragmentShader: FRAG, side: THREE.BackSide, depthWrite: false, depthTest: true, fog: false });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'sky';
  mesh.renderOrder = -10;
  mesh.frustumCulled = false;
  let drift = 0;
  return {
    mesh, geo, mat,
    setWind(dx, dz) { uniforms.uDrift.value.x = dx; uniforms.uDrift.value.y = dz; },
    update(dt, windSpeed) { drift += dt * look.clouds.speed * (0.6 + windSpeed * 0.35); uniforms.uSky.value.w = drift; },
    dispose() { geo.dispose(); mat.dispose(); },
  };
}
