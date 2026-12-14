// Owner: ball-physics. Private helper. Pure.
// A simple analytic Terrain (SPEC section 7 interface) for physics tests and the check script.
// A plane with optional slope, rectangles of other surfaces, and obstacles.

import { SURFACE } from '../shared/constants.js';

// slopeX, slopeZ: rise in metres per metre toward +X and +Z.
// surface: default surface id.
// patches: [{ minX, maxX, minZ, maxZ, surface, level? }]  later patches win. level = water surface y.
// obstacles: SPEC Obstacle objects (base is added here).
export function makeTestTerrain({
  slopeX = 0, slopeZ = 0, baseY = 0, surface = SURFACE.FAIRWAY, patches = [], obstacles = [],
  bounds = { minX: -200, maxX: 200, minZ: -450, maxZ: 50 },
} = {}) {
  const cx = (v) => Math.max(bounds.minX, Math.min(bounds.maxX, v));
  const cz = (v) => Math.max(bounds.minZ, Math.min(bounds.maxZ, v));
  const heightAt = (x, z) => baseY + slopeX * cx(x) + slopeZ * cz(z);
  const len = Math.hypot(slopeX, 1, slopeZ);
  const normal = [-slopeX / len, 1 / len, -slopeZ / len];
  const patchAt = (x, z) => {
    for (let i = patches.length - 1; i >= 0; i--) {
      const p = patches[i];
      if (x >= p.minX && x <= p.maxX && z >= p.minZ && z <= p.maxZ) return p;
    }
    return null;
  };
  return {
    course: null,
    hole: null,
    bounds,
    heightAt,
    normalAt: () => normal,
    surfaceAt(x, z) {
      if (x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ) return SURFACE.OB;
      const p = patchAt(x, z);
      return p ? p.surface : surface;
    },
    obstacles: obstacles.map((o) => ({ ...o, base: heightAt(o.pos[0], o.pos[1]) })),
    waterLevelAt(x, z) {
      const p = patchAt(x, z);
      if (!p || p.surface !== SURFACE.WATER) return null;
      return p.level !== undefined ? p.level : heightAt(x, z);
    },
  };
}
