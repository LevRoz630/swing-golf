// Owner: body-capture. Imports three (browser, through the page import map).
// The third-person figure: an original low-poly mannequin with a club, driven by pose frames.
// All pose maths is in replay.js. This file only owns the meshes and the replay clock.

import * as THREE from 'three';
import { prepareReplay, solveLive, usableRecording, BALL_LOCAL } from './replay.js';
import { syntheticSwingFrames, syntheticAddressFrame } from './synthetic.js';

export { clubTrackFromSamples } from './clubtrack.js';

const UP = new THREE.Vector3(0, 1, 0);
const END_HOLD_MS = 700;        // pause on the finish before a loop restarts
const RING_SEGMENTS = 10;

const v3 = (a, out) => out.set(a[0], a[1], a[2]);

// A tube skin over a stack of elliptical rings. Used for the torso so the twist between hips
// and shoulders shows. Positions are rewritten every frame.
function makeLoft(ringCount, material) {
  const pos = new Float32Array(ringCount * RING_SEGMENTS * 3);
  const index = [];
  for (let r = 0; r < ringCount - 1; r++) {
    for (let s = 0; s < RING_SEGMENTS; s++) {
      const a = r * RING_SEGMENTS + s, b = r * RING_SEGMENTS + ((s + 1) % RING_SEGMENTS);
      const c = a + RING_SEGMENTS, d = b + RING_SEGMENTS;
      index.push(a, b, c, b, d, c);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setIndex(index);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

export function createFigure({ color = '#e8553a' } = {}) {
  const group = new THREE.Group();
  group.name = 'swing-figure';

  const shirt = new THREE.Color(color);
  const mats = {
    shirt: new THREE.MeshStandardMaterial({ color: shirt, roughness: 0.8, flatShading: true, side: THREE.DoubleSide }),
    sleeve: new THREE.MeshStandardMaterial({ color: shirt.clone().multiplyScalar(0.85), roughness: 0.8, flatShading: true }),
    legs: new THREE.MeshStandardMaterial({ color: '#2e3644', roughness: 0.85, flatShading: true, side: THREE.DoubleSide }),
    skin: new THREE.MeshStandardMaterial({ color: '#d8c3a8', roughness: 0.7, flatShading: true }),
    shoe: new THREE.MeshStandardMaterial({ color: '#f4f1ea', roughness: 0.6, flatShading: true }),
    cap: new THREE.MeshStandardMaterial({ color: '#f4f1ea', roughness: 0.7, flatShading: true }),
    shaft: new THREE.MeshStandardMaterial({ color: '#c9ced6', roughness: 0.3, metalness: 0.8 }),
    grip: new THREE.MeshStandardMaterial({ color: '#1b1d22', roughness: 0.9 }),
    clubHead: new THREE.MeshStandardMaterial({ color: '#30343c', roughness: 0.35, metalness: 0.6, flatShading: true }),
  };
  const geos = {
    limb: new THREE.CylinderGeometry(1, 1, 1, 8, 1),            // scaled per bone
    taper: new THREE.CylinderGeometry(0.8, 1, 1, 8, 1),         // thinner at the far end
    ball: new THREE.IcosahedronGeometry(1, 1),
    box: new THREE.BoxGeometry(1, 1, 1),
    capDome: new THREE.SphereGeometry(1, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2),
  };
  const all = [];
  const mesh = (geo, mat, parent = group) => {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = true;
    parent.add(m);
    if (parent === group) all.push(m);     // head and club parts are shown and hidden through their own groups
    return m;
  };
  const bone = (radius, mat, geo = geos.taper) => { const m = mesh(geo, mat); m.userData.radius = radius; return m; };
  const joint = (radius, mat) => { const m = mesh(geos.ball, mat); m.scale.setScalar(radius); return m; };

  const parts = {
    pelvis: makeLoft(3, mats.legs), chest: makeLoft(4, mats.shirt),
    neck: bone(0.045, mats.skin, geos.limb),
    upperL: bone(0.05, mats.sleeve), upperR: bone(0.05, mats.sleeve),
    foreL: bone(0.04, mats.skin), foreR: bone(0.04, mats.skin),
    thighL: bone(0.075, mats.legs), thighR: bone(0.075, mats.legs),
    shinL: bone(0.055, mats.legs), shinR: bone(0.055, mats.legs),
    shL: joint(0.058, mats.sleeve), shR: joint(0.058, mats.sleeve),
    elL: joint(0.042, mats.skin), elR: joint(0.042, mats.skin),
    handL: joint(0.045, mats.skin), handR: joint(0.045, mats.skin),
    knL: joint(0.06, mats.legs), knR: joint(0.06, mats.legs),
    footL: mesh(geos.box, mats.shoe), footR: mesh(geos.box, mats.shoe),
    head: new THREE.Group(), club: new THREE.Group(),
  };
  for (const loft of [parts.pelvis, parts.chest]) { loft.castShadow = true; group.add(loft); all.push(loft); }
  group.add(parts.head, parts.club);

  // Head: a skull, a cap and a visor so the facing direction reads at a glance. Faces +Z.
  const skull = mesh(geos.ball, mats.skin, parts.head); skull.scale.set(0.095, 0.11, 0.1);
  const dome = mesh(geos.capDome, mats.cap, parts.head); dome.scale.set(0.1, 0.085, 0.105); dome.position.y = 0.035;
  const visor = mesh(geos.box, mats.cap, parts.head); visor.scale.set(0.14, 0.01, 0.075); visor.position.set(0, 0.052, 0.125);

  // Club: built along +Y from the hands. Length is set per recording.
  const gripMesh = mesh(geos.limb, mats.grip, parts.club); gripMesh.scale.set(0.014, 0.26, 0.014);
  const shaftMesh = mesh(geos.limb, mats.shaft, parts.club);
  const headMesh = mesh(geos.box, mats.clubHead, parts.club); headMesh.scale.set(0.05, 0.06, 0.11);
  function setClubLength(lenM) {
    // The hands hold the top of the grip. The grip starts a little above them.
    gripMesh.position.y = 0.07;
    shaftMesh.scale.set(0.007, lenM - 0.1, 0.007);
    shaftMesh.position.y = 0.1 + (lenM - 0.1) / 2;
    headMesh.position.set(0, lenM - 0.02, 0.035);
  }
  setClubLength(0.98);

  const A = new THREE.Vector3(), B = new THREE.Vector3(), D = new THREE.Vector3();
  const X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3(), M = new THREE.Matrix4();

  function placeBone(m, a, b) {
    v3(a, A); v3(b, B); D.subVectors(B, A);
    const l = D.length();
    m.position.copy(A).addScaledVector(D, 0.5);
    if (l > 1e-6) m.quaternion.setFromUnitVectors(UP, D.multiplyScalar(1 / l));
    m.scale.set(m.userData.radius, l, m.userData.radius);
    m.visible = true;
  }
  const placeJoint = (m, a) => { m.position.set(a[0], a[1], a[2]); m.visible = true; };

  // rings: [{ c: centre, right: unit, fwd: unit, rx, rz }]
  function writeLoft(loft, rings) {
    const pos = loft.geometry.attributes.position;
    let k = 0;
    for (const r of rings) {
      for (let s = 0; s < RING_SEGMENTS; s++) {
        const a = (s / RING_SEGMENTS) * Math.PI * 2, cx = Math.cos(a) * r.rx, cz = Math.sin(a) * r.rz;
        pos.array[k++] = r.c[0] + r.right[0] * cx + r.fwd[0] * cz;
        pos.array[k++] = r.c[1] + r.right[1] * cx + r.fwd[1] * cz;
        pos.array[k++] = r.c[2] + r.right[2] * cx + r.fwd[2] * cz;
      }
    }
    pos.needsUpdate = true;
    loft.visible = true;
  }
  const ringAt = (J, k, rx, rz, lift = 0) => {
    // k = 0 at the hips, 1 at the shoulders. The cross-section turns from the hip line to the shoulder line.
    const c = [0, 1, 2].map((d) => J.hipC[d] + (J.chest[d] - J.hipC[d]) * k + J.spine[d] * lift);
    X.set(J.hipDir[0] + (J.shDir[0] - J.hipDir[0]) * k, J.hipDir[1] + (J.shDir[1] - J.hipDir[1]) * k, J.hipDir[2] + (J.shDir[2] - J.hipDir[2]) * k);
    Y.set(J.spine[0], J.spine[1], J.spine[2]);
    X.addScaledVector(Y, -X.dot(Y));
    if (X.lengthSq() < 1e-8) X.set(1, 0, 0);
    X.normalize();
    Z.crossVectors(X, Y).normalize();
    return { c, right: [X.x, X.y, X.z], fwd: [Z.x, Z.y, Z.z], rx, rz };
  };

  function hideAll() { for (const m of all) m.visible = false; parts.head.visible = false; parts.club.visible = false; }

  function applyPose(J) {
    if (!J) return;                       // torso not seen: keep the last good pose on screen
    const sw = Math.hypot(J.shL[0] - J.shR[0], J.shL[1] - J.shR[1], J.shL[2] - J.shR[2]) / 2;
    const hw = Math.hypot(J.hipL[0] - J.hipR[0], J.hipL[1] - J.hipR[1], J.hipL[2] - J.hipR[2]) / 2;
    writeLoft(parts.pelvis, [ringAt(J, 0, hw + 0.05, 0.1, -0.1), ringAt(J, 0, hw + 0.075, 0.115), ringAt(J, 0.3, hw + 0.05, 0.105)]);
    writeLoft(parts.chest, [ringAt(J, 0.27, hw + 0.045, 0.1), ringAt(J, 0.7, sw + 0.005, 0.115), ringAt(J, 0.98, sw + 0.02, 0.095), ringAt(J, 1, 0.05, 0.05, 0.05)]);
    placeJoint(parts.shL, J.shL); placeJoint(parts.shR, J.shR);

    const limb = (on, up, lo, j1, j2, a, b, c) => {
      for (const m of [up, lo, j1, j2]) if (m) m.visible = on;
      if (!on) return;
      placeBone(up, a, b); placeBone(lo, b, c); placeJoint(j1, b); if (j2) placeJoint(j2, c);
    };
    limb(J.armL, parts.upperL, parts.foreL, parts.elL, parts.handL, J.shL, J.elL, J.wrL);
    limb(J.armR, parts.upperR, parts.foreR, parts.elR, parts.handR, J.shR, J.elR, J.wrR);
    limb(J.legL, parts.thighL, parts.shinL, parts.knL, null, J.hipL, J.knL, J.anL);
    limb(J.legR, parts.thighR, parts.shinR, parts.knR, null, J.hipR, J.knR, J.anR);

    const foot = (on, m, heel, toe) => {
      m.visible = on;
      if (!on) return;
      v3(heel, A); v3(toe, B); Z.subVectors(B, A);
      const l = Math.max(0.2, Z.length() + 0.04);
      Z.y *= 0.3; Z.normalize();                    // keep the shoe close to flat
      X.crossVectors(UP, Z).normalize(); Y.crossVectors(Z, X);
      M.makeBasis(X, Y, Z); m.quaternion.setFromRotationMatrix(M);
      m.position.copy(A).add(B).multiplyScalar(0.5); m.position.y = Math.max(0.035, m.position.y);
      m.scale.set(0.095, 0.07, l);
    };
    foot(J.legL, parts.footL, J.heelL, J.toeL);
    foot(J.legR, parts.footR, J.heelR, J.toeR);

    parts.head.visible = parts.neck.visible = J.headOk;
    if (J.headOk) {
      placeBone(parts.neck, J.chest, J.head);
      parts.head.position.set(J.head[0], J.head[1], J.head[2]);
      Z.set(J.face[0], J.face[1], J.face[2]);
      X.crossVectors(UP, Z);
      if (X.lengthSq() < 1e-6) X.set(1, 0, 0);
      X.normalize(); Y.crossVectors(Z, X).normalize();
      M.makeBasis(X, Y, Z); parts.head.quaternion.setFromRotationMatrix(M);
    }

    parts.club.visible = !!J.club;
    if (J.club) {
      setClubLength(J.club.len);
      parts.club.position.set(J.club.grip[0], J.club.grip[1], J.club.grip[2]);
      // +Y along the shaft. The head's long side (+Z) stays as level as it can.
      Y.set(J.club.dir[0], J.club.dir[1], J.club.dir[2]).normalize();
      Z.set(0, 0, 1).addScaledVector(Y, -Y.z);
      if (Z.lengthSq() < 1e-4) Z.set(1, 0, 0).addScaledVector(Y, -Y.x);
      Z.normalize(); X.crossVectors(Y, Z);
      M.makeBasis(X, Y, Z); parts.club.quaternion.setFromRotationMatrix(M);
    }
  }

  // ---- replay clock ----
  let replay = null, clock = 0, speed = 1, loop = false, onDone = null, playing = false;
  let handed = 'R', canned = false, visible = true;

  const figure = {
    group,
    get playing() { return playing; },
    get progress() { return replay && replay.durationMs > 0 ? Math.min(1, Math.max(0, clock / replay.durationMs)) : 0; },
    // Extras to the spec:
    get handed() { return handed; },
    get canned() { return canned; },          // true when the replay is the canned swing, not the player
    get clubSource() { return replay ? replay.clubSource : null; },   // 'phone' | 'arms'
    get speed() { return speed; },

    setPose(frame) {
      if (playing) return;
      applyPose(solveLive(frame, { handed }));
    },

    // opts.club: optional track from clubTrackFromSamples, so the club follows the phone.
    // opts.handed: overrides the handedness set by placeAtBall.
    // A recording with no usable body in it (no camera, permission denied) plays the canned swing.
    play(recording, { speed: sp = 1, loop: lp = false, onDone: done = null, club = null, handed: h = null } = {}) {
      if (h === 'L' || h === 'R') handed = h;
      canned = !usableRecording(recording);
      const rec = canned ? { frames: syntheticSwingFrames({ handed, addressMs: 300, blur: false }), source: 'synthetic' } : recording;
      replay = prepareReplay(rec, { handed, club: canned ? null : club });
      if (!replay.ok) { replay = null; playing = false; return false; }
      clock = 0; speed = sp > 0 ? sp : 1; loop = !!lp; onDone = done; playing = true;
      applyPose(replay.sample(replay.t0));
      return true;
    },
    // Slow motion: 1 = real time, 0.25 = quarter speed. Can change while playing.
    setSpeed(sp) { if (sp > 0) speed = sp; },
    // Jump to a point in the replay, 0..1. For scrubbing or a paused key frame.
    seek(fraction) {
      if (!replay) return;
      clock = Math.min(1, Math.max(0, fraction)) * replay.durationMs;
      applyPose(replay.sample(replay.t0 + clock));
    },
    stop() { playing = false; },
    update(dtSec) {
      if (!playing || !replay) return;
      clock += Math.max(0, dtSec) * 1000 * speed;
      const end = replay.durationMs;
      if (clock >= end + (loop ? END_HOLD_MS * speed : 0)) {
        if (loop) clock = 0;
        else {
          clock = end; playing = false;
          applyPose(replay.sample(replay.t1));
          const cb = onDone; onDone = null;
          if (cb) cb();
          return;
        }
      }
      applyPose(replay.sample(replay.t0 + Math.min(clock, end)));
    },

    // Stand the figure at address beside the ball. The figure faces across the target line with
    // its target side toward aimDeg. terrain may be null (flat ground at the ball's height).
    placeAtBall(ballPos, aimDeg, h, terrain) {
      handed = h === 'L' ? 'L' : 'R';
      const hs = handed === 'L' ? -1 : 1;
      const b = (aimDeg * Math.PI) / 180;
      const psi = Math.atan2(hs * Math.cos(b), hs * Math.sin(b));
      const bx = BALL_LOCAL[0] * hs, bz = BALL_LOCAL[2];
      const x = ballPos[0] - (bx * Math.cos(psi) + bz * Math.sin(psi));
      const z = ballPos[2] - (-bx * Math.sin(psi) + bz * Math.cos(psi));
      let y = ballPos[1];
      if (terrain && typeof terrain.heightAt === 'function') {
        const h0 = terrain.heightAt(x, z);
        if (Number.isFinite(h0)) y = h0;
      }
      group.position.set(x, y, z);
      group.rotation.set(0, psi, 0);
      group.updateMatrixWorld(true);
    },

    // Camera spot for the replay, in world coordinates. view: 'face' (face-on) or 'line' (down the line,
    // from behind the player looking at the target). → { position: Vector3, target: Vector3 }
    cameraFor(view = 'face') {
      const hs = handed === 'L' ? -1 : 1;
      group.updateMatrixWorld(true);
      const position = view === 'line' ? new THREE.Vector3(-hs * 4.6, 1.35, 0.42) : new THREE.Vector3(0.3 * hs, 1.15, 4.6);
      const target = view === 'line' ? new THREE.Vector3(0, 0.95, 0.38) : new THREE.Vector3(0, 0.98, 0);
      return { position: group.localToWorld(position), target: group.localToWorld(target) };
    },

    setVisible(on) { visible = !!on; group.visible = visible; },
    dispose() {
      playing = false; replay = null;
      if (group.parent) group.parent.remove(group);
      for (const g of Object.values(geos)) g.dispose();
      parts.pelvis.geometry.dispose(); parts.chest.geometry.dispose();
      for (const m of Object.values(mats)) m.dispose();
    },
  };

  // Start in a neutral address pose so the figure is never an empty group.
  hideAll();
  applyPose(solveLive(syntheticAddressFrame({ handed: 'R' }), { handed: 'R' }));
  return figure;
}
