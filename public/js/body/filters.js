// Owner: body-capture. Private helper. Pure.
// One-euro filter for live landmark smoothing. Low lag when the body moves, steady when it is still.

function alpha(cutoffHz, dtS) {
  const tau = 1 / (2 * Math.PI * cutoffHz);
  return 1 / (1 + tau / dtS);
}

// Scalar one-euro filter. Call f(value, tMs).
export function createOneEuro({ minCutoff = 3, beta = 1.5, dCutoff = 2 } = {}) {
  let x = null, dx = 0, tPrev = 0;
  const f = (value, tMs) => {
    if (x === null || !(tMs > tPrev)) {
      if (x === null) x = value;
      tPrev = tMs;
      return x;
    }
    const dt = Math.min(0.2, (tMs - tPrev) / 1000);
    tPrev = tMs;
    const rawD = (value - x) / dt;
    dx += alpha(dCutoff, dt) * (rawD - dx);
    const cutoff = minCutoff + beta * Math.abs(dx);
    x += alpha(cutoff, dt) * (value - x);
    return x;
  };
  f.reset = () => { x = null; dx = 0; tPrev = 0; };
  return f;
}

// Smoother for a whole pose: 33 landmarks, each with `dims` filtered numbers.
// Units matter for beta: metres for world landmarks, image fractions for image landmarks.
export function createPoseSmoother({ count = 33, dims = 3, minCutoff = 3, beta = 1.5, dCutoff = 2 } = {}) {
  const filters = Array.from({ length: count * dims }, () => createOneEuro({ minCutoff, beta, dCutoff }));
  let lastT = -Infinity;
  return {
    // points: array of arrays. Returns new arrays with the first `dims` numbers filtered, the rest copied.
    apply(points, tMs) {
      if (tMs - lastT > 500) for (const f of filters) f.reset();   // after a pause start fresh
      lastT = tMs;
      return points.map((p, i) => {
        const out = p.slice();
        for (let d = 0; d < dims; d++) out[d] = filters[i * dims + d](p[d], tMs);
        return out;
      });
    },
    reset() { for (const f of filters) f.reset(); lastT = -Infinity; },
  };
}
