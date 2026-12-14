// Owner: courses-render. See SPEC.md section 8.
// The three.js scene for one hole: ground, surroundings, balls, trails, aim line, green grid.

import * as THREE from 'three';
import { BALL_RADIUS } from '../shared/constants.js';
import { bearingToDir, pointInPolygon } from '../shared/geom.js';
import { paintGroundTexture, drawHoleMap } from './holemap.js';
import { buildScenery } from './scenery.js';
import { createCameraRigs } from './cameras.js';

const MAX_TRAIL_POINTS = 2048;
const SHADOW_HALF = 75;          // half width of the shadowed area round the view, metres
const BALL_MIN_PX = 2.6;         // a far ball is drawn at least this many pixels in radius

// Ground mesh from the terrain grids. Same triangles as terrain.heightAt.
function buildGround(course, hole, terrain) {
  const { cell, sub, nx, nz, coarse, fineIdx, fine, fineCells } = terrain.grid;
  const b = terrain.bounds;
  const W = b.maxX - b.minX, D = b.maxZ - b.minZ;
  const cw = nx + 1, s1 = sub + 1, subN = s1 * s1;
  const nVert = cw * (nz + 1) + fineCells * subN;
  const pos = new Float32Array(nVert * 3), nrm = new Float32Array(nVert * 3), uv = new Float32Array(nVert * 2), col = new Float32Array(nVert * 3);
  const steep = course.theme.colors.steep || [1, 1, 1];
  const H = terrain.heightAt;

  const put = (v, x, y, z, eps, tint) => {
    pos[v * 3] = x; pos[v * 3 + 1] = y; pos[v * 3 + 2] = z;
    const dx = (H(x + eps, z) - H(x - eps, z)) / (2 * eps), dz = (H(x, z + eps) - H(x, z - eps)) / (2 * eps);
    const inv = 1 / Math.sqrt(dx * dx + 1 + dz * dz);
    nrm[v * 3] = -dx * inv; nrm[v * 3 + 1] = inv; nrm[v * 3 + 2] = -dz * inv;
    uv[v * 2] = (x - b.minX) / W; uv[v * 2 + 1] = 1 - (z - b.minZ) / D;
    // steep ground (dune faces, canyon walls) takes the theme's slope tint
    let t = 0;
    if (tint) { const k = (1 - inv - 0.012) / 0.1; t = k < 0 ? 0 : k > 1 ? 1 : k; }
    col[v * 3] = 1 + (steep[0] - 1) * t; col[v * 3 + 1] = 1 + (steep[1] - 1) * t; col[v * 3 + 2] = 1 + (steep[2] - 1) * t;
  };

  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) put(j * cw + i, b.minX + i * cell, coarse[j * cw + i], b.minZ + j * cell, cell, true);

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
      for (let q = 0; q <= sub; q++) for (let p = 0; p <= sub; p++) put(base + q * s1 + p, x0 + p * fstep, fine[f * subN + q * s1 + p], z0 + q * fstep, fstep, false);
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
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  geo.computeBoundingSphere();

  // texture: the hole painted from above, at most 1024 px a side
  const cv = document.createElement('canvas');
  const px = (m) => Math.min(1024, Math.max(256, 2 ** Math.ceil(Math.log2(m * 4))));
  cv.width = px(W); cv.height = px(D);
  paintGroundTexture(cv, course, hole);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const mat = new THREE.MeshLambertMaterial({ map: tex, vertexColors: true });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'ground';
  mesh.receiveShadow = true;
  return { mesh, geo, mat, tex, triangles: nTri };
}

// Slope grid on the green: 1 m squares draped on the surface, blue low, red high.
function buildGreenGrid(hole, terrain) {
  const poly = hole.green.polygon;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of poly) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
  x0 = Math.floor(x0); z0 = Math.floor(z0); x1 = Math.ceil(x1); z1 = Math.ceil(z1);
  const inside = (x, z) => pointInPolygon(x, z, poly);
  const pts = [], cols = [];
  let lo = Infinity, hi = -Infinity;
  for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) if (inside(x, z)) { const h = terrain.heightAt(x, z); lo = Math.min(lo, h); hi = Math.max(hi, h); }
  const span = Math.max(0.05, hi - lo);
  const c = new THREE.Color();
  const push = (x, z) => {
    const h = terrain.heightAt(x, z);
    pts.push(x, h + 0.035, z);
    const t = (h - lo) / span;
    c.setHSL(0.62 - 0.62 * t, 0.9, 0.62);
    cols.push(c.r, c.g, c.b);
  };
  const step = 0.5;
  for (let z = z0; z <= z1; z++) for (let x = x0; x < x1; x += step) if (inside(x, z) && inside(x + step, z)) { push(x, z); push(x + step, z); }
  for (let x = x0; x <= x1; x++) for (let z = z0; z < z1; z += step) if (inside(x, z) && inside(x, z + step)) { push(x, z); push(x, z + step); }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.75, depthWrite: false });
  const lines = new THREE.LineSegments(geo, mat);
  lines.name = 'greenGrid';
  lines.visible = false;
  lines.renderOrder = 2;
  return { lines, geo, mat };
}

export function createWorld(canvas, opts = {}) {
  const renderer = opts.renderer || new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  const dpr = typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1;
  renderer.setPixelRatio(Math.min(1.5, dpr));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.autoClear = true;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#bcd7e6');
  const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.25, 4200);
  camera.position.set(0, 3, 6);
  camera.lookAt(0, 1, -40);

  const hemi = new THREE.HemisphereLight('#ffffff', '#55703f', 1.1);
  const sun = new THREE.DirectionalLight('#ffffff', 2.4);
  sun.castShadow = true;
  const shadowSize = Math.min(2048, opts.shadowMapSize || 1024);
  sun.shadow.mapSize.set(shadowSize, shadowSize);
  const sc = sun.shadow.camera;
  sc.left = -SHADOW_HALF; sc.right = SHADOW_HALF; sc.top = SHADOW_HALF; sc.bottom = -SHADOW_HALF; sc.near = 10; sc.far = 700;
  sc.updateProjectionMatrix();
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.25;
  scene.add(hemi, sun, sun.target);

  // things that stay between holes
  const overlay = new THREE.Group();
  overlay.name = 'overlay';
  scene.add(overlay);

  const ballGeo = new THREE.SphereGeometry(BALL_RADIUS, 14, 10);
  const blobGeo = new THREE.CircleGeometry(BALL_RADIUS * 1.25, 14); blobGeo.rotateX(-Math.PI / 2);
  const balls = new Map();     // id → { mesh, blob, pos, mat, blobMat }
  const trails = new Map();    // id → { line, geo, mat }

  const aimGeo = new THREE.BufferGeometry();
  aimGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(600 * 3), 3));
  aimGeo.setDrawRange(0, 0);
  const aimMat = new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.85, depthWrite: false });
  const aimLine = new THREE.Line(aimGeo, aimMat);
  aimLine.frustumCulled = false; aimLine.visible = false; aimLine.renderOrder = 3;
  const aimEndGeo = new THREE.RingGeometry(0.75, 1, 24); aimEndGeo.rotateX(-Math.PI / 2);
  const aimEndMat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide });
  const aimEnd = new THREE.Mesh(aimEndGeo, aimEndMat);
  aimEnd.visible = false; aimEnd.renderOrder = 3;
  overlay.add(aimLine, aimEnd);

  let current = null;          // { course, hole, terrain, ground, scenery, grid, group }
  let wind = { speed: 0, dirDeg: 0 };
  let cssW = canvas && canvas.clientWidth ? canvas.clientWidth : 1280;
  let cssH = canvas && canvas.clientHeight ? canvas.clientHeight : 720;
  const _v = new THREE.Vector3(), _f = new THREE.Vector3();
  const groundY = (x, z) => (current ? current.terrain.heightAt(x, z) : 0);
  const zOf = (p) => (p.length === 3 ? p[2] : p[1]);

  function unloadHole() {
    if (!current) return;
    scene.remove(current.group);
    current.ground.geo.dispose(); current.ground.mat.dispose(); current.ground.tex.dispose();
    current.grid.geo.dispose(); current.grid.mat.dispose();
    current.scenery.dispose();
    current = null;
  }

  async function loadHole(course, hole, terrain) {
    unloadHole();
    world.clearTrails();
    for (const b of balls.values()) { b.mesh.visible = false; b.blob.visible = false; b.pos = null; }
    world.setAimLine(null);
    const theme = course.theme;
    const group = new THREE.Group();
    group.name = `hole-${course.id}-${hole.number}`;
    const ground = buildGround(course, hole, terrain);
    group.add(ground.mesh);
    current = { course, hole, terrain, ground, group, scenery: null, grid: null };
    const scenery = buildScenery(course, hole, terrain, { groundY: terrain.heightAt });
    group.add(scenery.group);
    const grid = buildGreenGrid(hole, terrain);
    group.add(grid.lines);
    current.scenery = scenery; current.grid = grid;

    scene.background.set(theme.sky.horizon);
    scene.fog = new THREE.Fog(theme.fog.color, theme.fog.near, theme.fog.far);
    hemi.color.set(theme.ambient.sky); hemi.groundColor.set(theme.ambient.ground); hemi.intensity = theme.ambient.intensity;
    sun.color.set(theme.sun.color); sun.intensity = theme.sun.intensity;
    scene.add(group);
    scenery.setWind(hole.wind || wind);
    wind = hole.wind || wind;
    world.stats = { triangles: ground.triangles + scenery.triangles, groundTriangles: ground.triangles, sceneryTriangles: scenery.triangles };
    // let the page breathe before the first frame uploads the buffers
    await Promise.resolve();
    return world.stats;
  }

  function ballEntry(id) {
    let b = balls.get(id);
    if (!b) {
      const mat = new THREE.MeshLambertMaterial({ color: '#ffffff', emissive: '#ffffff', emissiveIntensity: 0.22 });
      const mesh = new THREE.Mesh(ballGeo, mat);
      mesh.castShadow = true; mesh.visible = false; mesh.name = `ball-${id}`;
      const blobMat = new THREE.MeshBasicMaterial({ color: '#000000', transparent: true, opacity: 0.35, depthWrite: false });
      const blob = new THREE.Mesh(blobGeo, blobMat);
      blob.visible = false; blob.renderOrder = 1;
      overlay.add(mesh, blob);
      b = { mesh, blob, mat, blobMat, pos: null };
      balls.set(id, b);
    }
    return b;
  }

  const _white = new THREE.Color('#ffffff'), _tint = new THREE.Color();
  function placeBalls(cam, viewH) {
    const k = (2 * Math.tan((cam.fov * Math.PI) / 360)) / Math.max(1, viewH);
    for (const b of balls.values()) {
      if (!b.pos) continue;
      const d = _v.set(b.pos[0], b.pos[1], b.pos[2]).distanceTo(cam.position);
      const s = Math.min(60, Math.max(1, (BALL_MIN_PX * d * k) / BALL_RADIUS));
      b.mesh.scale.setScalar(s);
      b.mesh.position.set(b.pos[0], b.pos[1] + BALL_RADIUS * s, b.pos[2]);
      const gy = groundY(b.pos[0], b.pos[2]);
      const air = Math.max(0, b.pos[1] - gy);
      b.blob.visible = b.mesh.visible && air > 0.03;
      if (b.blob.visible) {
        b.blob.position.set(b.pos[0], gy + 0.03, b.pos[2]);
        b.blob.scale.setScalar(s * (1 + Math.min(1.5, air * 0.03)));
        b.blobMat.opacity = 0.38 / (1 + air * 0.04);
      }
    }
  }

  const world = {
    scene, camera, renderer,
    stats: { triangles: 0 },
    cameras: null,
    get terrain() { return current ? current.terrain : null; },

    loadHole,

    setBall(id, pos, { color } = {}) {
      const b = ballEntry(id);
      if (color) {
        _tint.set(color);
        b.mat.color.copy(_white).lerp(_tint, 0.55);
        b.mat.emissive.copy(b.mat.color);
      }
      if (!pos) { b.pos = null; b.mesh.visible = false; b.blob.visible = false; return; }
      b.pos = [pos[0], pos.length === 3 ? pos[1] : groundY(pos[0], pos[1]), zOf(pos)];
      b.mesh.visible = true;
    },

    // points: [[t, x, y, z], ...]. Any id works, so the range can keep several trails (for example 'r1' to 'r10').
    setTrail(id, points, { color } = {}) {
      let t = trails.get(id);
      if (!points || points.length < 2) { if (t) t.line.visible = false; return; }
      if (!t) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_TRAIL_POINTS * 3), 3));
        const mat = new THREE.LineBasicMaterial({ color: color || '#ffffff', transparent: true, opacity: 0.9 });
        const line = new THREE.Line(geo, mat);
        line.frustumCulled = false; line.name = `trail-${id}`;
        overlay.add(line);
        t = { line, geo, mat };
        trails.set(id, t);
      }
      if (color) t.mat.color.set(color);
      const arr = t.geo.attributes.position.array;
      const n = points.length, stride = Math.max(1, Math.ceil(n / (MAX_TRAIL_POINTS - 1)));
      let c = 0;
      for (let i = 0; i < n; i += stride) { const p = points[i]; arr[c * 3] = p[1]; arr[c * 3 + 1] = p[2] + 0.04; arr[c * 3 + 2] = p[3]; c++; }
      if ((n - 1) % stride !== 0) { const p = points[n - 1]; arr[c * 3] = p[1]; arr[c * 3 + 1] = p[2] + 0.04; arr[c * 3 + 2] = p[3]; c++; }
      t.geo.setDrawRange(0, c);
      t.geo.attributes.position.needsUpdate = true;
      t.line.visible = true;
    },

    clearTrails() { for (const t of trails.values()) t.line.visible = false; },

    setAimLine(from, aimDeg = 0, lengthM = 0) {
      if (!from || !(lengthM > 0)) { aimLine.visible = false; aimEnd.visible = false; return; }
      const [dx, dz] = bearingToDir(aimDeg);
      const x0 = from[0], z0 = zOf(from);
      const arr = aimGeo.attributes.position.array;
      const n = Math.min(599, Math.max(2, Math.ceil(lengthM / (lengthM > 40 ? 1 : 0.25))));
      for (let i = 0; i <= n; i++) {
        const d = (lengthM * i) / n, x = x0 + dx * d, z = z0 + dz * d;
        arr[i * 3] = x; arr[i * 3 + 1] = groundY(x, z) + (lengthM > 40 ? 0.12 : 0.03); arr[i * 3 + 2] = z;
      }
      aimGeo.setDrawRange(0, n + 1);
      aimGeo.attributes.position.needsUpdate = true;
      aimLine.visible = true;
      const ex = x0 + dx * lengthM, ez = z0 + dz * lengthM;
      aimEnd.position.set(ex, groundY(ex, ez) + 0.15, ez);
      aimEnd.scale.setScalar(lengthM > 40 ? 2.2 : 0.12);
      aimEnd.visible = true;
    },

    setGreenGrid(visible) { if (current) current.grid.lines.visible = !!visible; },

    setWind(w) {
      wind = { speed: (w && w.speed) || 0, dirDeg: (w && w.dirDeg) || 0 };
      if (current) current.scenery.setWind(wind);
    },
    getWind() { return { ...wind }; },

    render(dtSec = 0) {
      if (current) {
        current.scenery.update(dtSec, camera);
        // the shadowed area follows the view
        camera.getWorldDirection(_f);
        const reach = Math.min(SHADOW_HALF * 0.8, 20 + camera.position.y * 0.6);
        let fx = camera.position.x + _f.x * reach, fz = camera.position.z + _f.z * reach;
        fx = Math.round(fx / 4) * 4; fz = Math.round(fz / 4) * 4;
        const fy = groundY(fx, fz);
        sun.target.position.set(fx, fy, fz);
        sun.position.set(fx, fy, fz).addScaledVector(current.scenery.sunDir, 350);
        sun.target.updateMatrixWorld();
      }
      placeBalls(camera, cssH);
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, cssW, cssH);
      renderer.render(scene, camera);
    },

    // Draws the scene again into a rectangle given in css pixels from the top left of the canvas.
    renderInset(cam, { x, y, w, h }) {
      if (cam.isPerspectiveCamera && Math.abs(cam.aspect - w / h) > 1e-3) { cam.aspect = w / h; cam.updateProjectionMatrix(); }
      if (current) current.scenery.skyGroup.position.copy(cam.position);
      placeBalls(cam, h);
      const yb = cssH - y - h;
      const auto = renderer.autoClear;
      renderer.autoClear = false;
      renderer.setScissorTest(true);
      renderer.setScissor(x, yb, w, h);
      renderer.setViewport(x, yb, w, h);
      renderer.clear(true, true, true);
      renderer.render(scene, cam);
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, cssW, cssH);
      renderer.autoClear = auto;
      if (current) current.scenery.skyGroup.position.copy(camera.position);
    },

    resize(width, height) {
      cssW = Math.max(1, Math.floor(width)); cssH = Math.max(1, Math.floor(height));
      renderer.setSize(cssW, cssH, false);
      camera.aspect = cssW / cssH;
      camera.updateProjectionMatrix();
    },

    // 2D overhead map of the loaded hole for the HUD. opts as in render/holemap.js drawHoleMap.
    // With no balls given it marks the balls set with setBall.
    drawMap(canvas2d, mapOpts = {}) {
      if (!current) return null;
      let list = mapOpts.balls;
      if (!list) {
        list = [];
        for (const b of balls.values()) if (b.pos && b.mesh.visible) list.push({ pos: b.pos, color: `#${b.mat.color.getHexString()}` });
      }
      return drawHoleMap(canvas2d, current.course, current.hole, { ...mapOpts, balls: list });
    },

    dispose() {
      unloadHole();
      for (const b of balls.values()) { b.mat.dispose(); b.blobMat.dispose(); }
      for (const t of trails.values()) { t.geo.dispose(); t.mat.dispose(); }
      balls.clear(); trails.clear();
      ballGeo.dispose(); blobGeo.dispose(); aimGeo.dispose(); aimMat.dispose(); aimEndGeo.dispose(); aimEndMat.dispose();
      if (sun.shadow.map) sun.shadow.map.dispose();
      if (!opts.renderer) renderer.dispose();
    },
  };

  world.cameras = createCameraRigs(camera, () => (current ? current.terrain : null));
  if (canvas && canvas.clientWidth) world.resize(canvas.clientWidth, canvas.clientHeight);
  return world;
}

export { drawHoleMap } from './holemap.js';
export { createCameraRigs, poses as cameraPoses, applyPose } from './cameras.js';
