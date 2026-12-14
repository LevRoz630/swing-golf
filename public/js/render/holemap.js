// Owner: courses-render. Private helper of render/. No three.js, only a 2D canvas context.
// One painter draws a hole from above. world.js uses it for the ground texture.
// drawHoleMap uses it for the small overhead map in the HUD.

import { bearingToDir } from '../shared/geom.js';
import { createRng, hashSeed } from '../shared/rng.js';

function trace(ctx, poly) {
  ctx.beginPath();
  ctx.moveTo(poly[0][0], poly[0][1]);
  for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i][0], poly[i][1]);
  ctx.closePath();
}
function fillPoly(ctx, poly, color) {
  if (!poly || poly.length < 3) return;
  trace(ctx, poly);
  ctx.fillStyle = color;
  ctx.fill();
}
function disc(ctx, x, z, r, color) {
  ctx.beginPath();
  ctx.arc(x, z, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

// Paints the hole in world metres. The caller sets the transform so that (x, z) lands on the canvas.
// mode 'texture': ground texture for the 3D mesh (water areas get their bed colour, extra speckle).
// mode 'map': flat map for the HUD (water is blue, trees and rocks are drawn as dots).
export function paintHole(ctx, course, hole, { mode = 'map' } = {}) {
  const c = course.theme.colors;
  const b = hole.bounds;
  const tex = mode === 'texture';
  const rng = createRng(hashSeed(`paint:${course.id}:${hole.number}`));
  const W = b.maxX - b.minX, Hh = b.maxZ - b.minZ;

  ctx.fillStyle = c.rough;
  ctx.fillRect(b.minX, b.minZ, W, Hh);
  if (tex) {
    const n = Math.min(1600, Math.round((W * Hh) / 55));
    ctx.globalAlpha = 0.28;
    for (let i = 0; i < n; i++) disc(ctx, b.minX + rng.next() * W, b.minZ + rng.next() * Hh, 1.5 + rng.next() * 5.5, c.roughAlt);
    ctx.globalAlpha = 1;
  }

  for (const p of hole.ob) {
    ctx.globalAlpha = tex ? 0.55 : 0.85;
    fillPoly(ctx, p, c.ob);
    ctx.globalAlpha = 1;
    if (!tex) { trace(ctx, p); ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 0.8; ctx.stroke(); }
  }

  for (const p of hole.waste) fillPoly(ctx, p, c.waste);
  if (tex && hole.waste.length) {
    // darker flecks so waste sand does not look like a bunker
    ctx.globalAlpha = 0.18;
    for (const p of hole.waste) {
      ctx.save(); trace(ctx, p); ctx.clip();
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const q of p) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); z0 = Math.min(z0, q[1]); z1 = Math.max(z1, q[1]); }
      const k = Math.min(260, Math.round(((x1 - x0) * (z1 - z0)) / 18));
      for (let i = 0; i < k; i++) disc(ctx, x0 + rng.next() * (x1 - x0), z0 + rng.next() * (z1 - z0), 0.5 + rng.next() * 1.4, c.bunkerEdge);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }

  // fairway with mowing stripes
  for (const p of hole.fairway) {
    fillPoly(ctx, p, c.fairway);
    ctx.save(); trace(ctx, p); ctx.clip();
    ctx.fillStyle = c.fairwayAlt;
    const band = 7;
    for (let z = Math.floor(b.minZ / (band * 2)) * band * 2; z < b.maxZ; z += band * 2) ctx.fillRect(b.minX, z, W, band);
    ctx.restore();
  }

  // range: distance arcs on the ground
  if (hole.targets) {
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.lineWidth = 0.7;
    const t = hole.tees[0].pos;
    for (let d = 50; d <= 250; d += 50) {
      ctx.beginPath();
      ctx.arc(t[0], t[1], d, Math.PI * 1.5 - 0.36, Math.PI * 1.5 + 0.36);
      ctx.stroke();
    }
  }

  // greens with a fringe collar
  const greens = [hole.green.polygon];
  for (const t of hole.targets || []) greens.push(Array.from({ length: 28 }, (_, i) => [t.pos[0] + t.radiusM * Math.cos((i / 28) * 6.2832), t.pos[1] + t.radiusM * Math.sin((i / 28) * 6.2832)]));
  ctx.lineJoin = 'round';
  for (const gp of greens) {
    trace(ctx, gp);
    ctx.strokeStyle = c.fringe; ctx.lineWidth = 3; ctx.stroke();
    fillPoly(ctx, gp, c.green);
  }

  fillPoly(ctx, hole.teeBox, c.tee);

  for (const k of hole.bunkers) {
    fillPoly(ctx, k.polygon, c.bunker);
    trace(ctx, k.polygon);
    ctx.strokeStyle = c.bunkerEdge; ctx.lineWidth = tex ? 0.7 : 0.5; ctx.stroke();
  }

  for (const w of hole.water) {
    fillPoly(ctx, w.polygon, w.dry ? c.water : tex ? c.waterBed : c.water);
    if (w.dry) {
      trace(ctx, w.polygon);
      ctx.strokeStyle = c.bunkerEdge; ctx.lineWidth = 1; ctx.stroke();
      if (tex) {
        ctx.save(); trace(ctx, w.polygon); ctx.clip();
        ctx.globalAlpha = 0.35;
        let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
        for (const q of w.polygon) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); z0 = Math.min(z0, q[1]); z1 = Math.max(z1, q[1]); }
        const k = Math.min(500, Math.round(((x1 - x0) * (z1 - z0)) / 10));
        for (let i = 0; i < k; i++) disc(ctx, x0 + rng.next() * (x1 - x0), z0 + rng.next() * (z1 - z0), 0.3 + rng.next() * 0.7, i % 3 ? '#8d7458' : '#efe2c8');
        ctx.globalAlpha = 1;
        ctx.restore();
      }
    }
  }

  if (!tex) {
    for (const o of hole.obstacles) {
      if (o.kind === 'tree') disc(ctx, o.pos[0], o.pos[1], Math.max(1.2, o.canopyRadius), o.style === 'cactus' ? '#4d7a45' : 'rgba(28,74,34,0.8)');
      else if (o.kind === 'rock') disc(ctx, o.pos[0], o.pos[1], o.radius, 'rgba(110,70,52,0.9)');
      else disc(ctx, o.pos[0], o.pos[1], o.radius, 'rgba(60,96,48,0.75)');
    }
  }
}

// View that fits the hole (not the whole bounds) into a canvas, north up, same scale both ways.
export function holeView(hole, width, height, { pad = 8, margin = 26 } = {}) {
  const b = hole.bounds;
  const core = (hole.elevation && hole.elevation.coreBox) || b;
  const minX = Math.max(b.minX, core.minX - margin), maxX = Math.min(b.maxX, core.maxX + margin);
  const minZ = Math.max(b.minZ, core.minZ - margin), maxZ = Math.min(b.maxZ, core.maxZ + margin);
  const scale = Math.min((width - 2 * pad) / (maxX - minX), (height - 2 * pad) / (maxZ - minZ));
  const ox = (width - (maxX - minX) * scale) / 2 - minX * scale;
  const oz = (height - (maxZ - minZ) * scale) / 2 - minZ * scale;
  return { scale, ox, oz, toPx: (x, z) => [x * scale + ox, z * scale + oz], toWorld: (px, py) => [(px - ox) / scale, (py - oz) / scale] };
}

// Overhead map of one hole for the HUD.
// opts: { balls: [{ pos: [x, y, z] | [x, z], color }], aim: { from, aimDeg, lengthM }, showWind = true, showScale = true, background }
// Returns the view so the caller can place its own markers.
export function drawHoleMap(canvas, course, hole, opts = {}) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  const view = holeView(hole, w, h, opts);
  const k = Math.max(1, w / 220);                 // marker size follows the canvas size
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  ctx.setTransform(view.scale, 0, 0, view.scale, view.ox, view.oz);
  paintHole(ctx, course, hole, { mode: 'map' });
  ctx.restore();
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  const zOf = (p) => (p.length === 3 ? p[2] : p[1]);

  // tee
  const [tx, ty] = view.toPx(hole.tees[0].pos[0], hole.tees[0].pos[1]);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(tx - 2.5 * k, ty - 1 * k, 5 * k, 2 * k);

  // pins: a small flag on each
  const pins = hole.targets ? hole.targets.map((t) => t.pos) : [hole.pin];
  for (const p of pins) {
    const [px, py] = view.toPx(p[0], p[1]);
    ctx.strokeStyle = '#1b1b1b'; ctx.lineWidth = 1.2 * k;
    ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px, py - 9 * k); ctx.stroke();
    ctx.fillStyle = '#e23b2e';
    ctx.beginPath(); ctx.moveTo(px, py - 9 * k); ctx.lineTo(px + 6 * k, py - 7 * k); ctx.lineTo(px, py - 5 * k); ctx.closePath(); ctx.fill();
  }

  if (opts.aim && opts.aim.from) {
    const f = opts.aim.from;
    const d = bearingToDir(opts.aim.aimDeg);
    const [ax, ay] = view.toPx(f[0], zOf(f));
    const [bx, by] = view.toPx(f[0] + d[0] * opts.aim.lengthM, zOf(f) + d[1] * opts.aim.lengthM);
    ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 1.4 * k;
    ctx.setLineDash([4 * k, 3 * k]);
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
    ctx.setLineDash([]);
  }

  for (const ball of opts.balls || []) {
    if (!ball || !ball.pos) continue;
    const [bx, by] = view.toPx(ball.pos[0], zOf(ball.pos));
    ctx.beginPath(); ctx.arc(bx, by, 3.2 * k, 0, Math.PI * 2);
    ctx.fillStyle = ball.color || '#ffffff'; ctx.fill();
    ctx.strokeStyle = '#111111'; ctx.lineWidth = 1 * k; ctx.stroke();
  }

  if (opts.showWind !== false && hole.wind && hole.wind.speed > 0) {
    const d = bearingToDir(hole.wind.dirDeg);
    const cx = w - 16 * k, cy = 16 * k, r = 9 * k;
    ctx.beginPath(); ctx.arc(cx, cy, r + 3 * k, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fill();
    ctx.strokeStyle = '#ffffff'; ctx.fillStyle = '#ffffff'; ctx.lineWidth = 1.6 * k;
    const hx = cx + d[0] * r, hy = cy + d[1] * r, sx = cx - d[0] * r, sy = cy - d[1] * r;
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(hx, hy); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(hx, hy);
    ctx.lineTo(hx - d[0] * 5 * k - d[1] * 3.5 * k, hy - d[1] * 5 * k + d[0] * 3.5 * k);
    ctx.lineTo(hx - d[0] * 5 * k + d[1] * 3.5 * k, hy - d[1] * 5 * k - d[0] * 3.5 * k);
    ctx.closePath(); ctx.fill();
  }

  if (opts.showScale !== false) {
    const len = 50 * view.scale;
    const x0 = 8 * k, y0 = h - 8 * k;
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.6 * k;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x0 + len, y0); ctx.moveTo(x0, y0 - 3 * k); ctx.lineTo(x0, y0 + 3 * k); ctx.moveTo(x0 + len, y0 - 3 * k); ctx.lineTo(x0 + len, y0 + 3 * k); ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = `${Math.round(9 * k)}px sans-serif`;
    ctx.fillText('50 m', x0 + len + 4 * k, y0 + 3 * k);
  }
  return view;
}

// Ground texture for the 3D mesh: the whole bounds stretched over a canvas of at most 1024 px.
export function paintGroundTexture(canvas, course, hole) {
  const b = hole.bounds;
  const ctx = canvas.getContext('2d');
  const sx = canvas.width / (b.maxX - b.minX), sz = canvas.height / (b.maxZ - b.minZ);
  ctx.setTransform(sx, 0, 0, sz, -b.minX * sx, -b.minZ * sz);
  paintHole(ctx, course, hole, { mode: 'texture' });
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return canvas;
}
