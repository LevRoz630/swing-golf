// Seeded random numbers. Owner: architect. Frozen. Pure.
// All randomness in physics and synthetic data must come from here so results repeat.

export function createRng(seed = 1) {
  let a = (seed >>> 0) || 1;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,                                         // uniform [0, 1)
    range: (lo, hi) => lo + (hi - lo) * next(),   // uniform [lo, hi)
    int: (lo, hi) => Math.floor(lo + (hi - lo + 1) * next()), // integer lo..hi inclusive
    normal: (mean = 0, sd = 1) => {               // Box-Muller
      const u = Math.max(next(), 1e-12);
      const v = next();
      return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    },
  };
}

// Stable 32 bit hash of a string, for building seeds like hashSeed(`${course}:${hole}:${stroke}`).
export function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}
