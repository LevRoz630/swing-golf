// Owner: game-ui. Stroke play rules. Pure: no DOM, no three. See SPEC.md section 10.4.

import { MAX_STROKES_PER_HOLE } from '../shared/constants.js';
import { groundDist } from '../shared/geom.js';

// players: [{ seat, playerId, name }]
export function createRound(course, players) {
  const seats = players.map((p) => p.seat).sort((a, b) => a - b);
  const scores = {};
  for (const s of seats) scores[s] = [];
  return {
    course,
    players: players.map((p) => ({ seat: p.seat, playerId: p.playerId ?? null, name: p.name || `Player ${p.seat}` })),
    holeIndex: -1,
    order: seats.slice(),   // tee order for the current hole
    scores,                 // seat -> score per finished hole
    balls: {},              // seat -> ball on the current hole
    finished: false,
  };
}

// Sets balls on the tee and the order. terrain is optional and only used for the tee height.
export function startHole(state, holeIndex, terrain = null) {
  const hole = state.course.holes[holeIndex];
  if (!hole) throw new Error(`no hole at index ${holeIndex}`);
  const prevOrder = state.order.slice();
  if (holeIndex > 0) {
    const prev = holeIndex - 1;
    const sc = (s) => (Number.isFinite(state.scores[s][prev]) ? state.scores[s][prev] : Infinity);
    state.order = prevOrder.slice().sort((a, b) => {
      const d = sc(a) - sc(b);
      return d !== 0 && Number.isFinite(d) ? d : prevOrder.indexOf(a) - prevOrder.indexOf(b);
    });
  } else {
    state.order = prevOrder.slice().sort((a, b) => a - b);
  }
  const tee = hole.tees[0].pos;
  const y = terrain && typeof terrain.heightAt === 'function' ? terrain.heightAt(tee[0], tee[1]) : 0;
  state.holeIndex = holeIndex;
  state.balls = {};
  for (const s of state.order) {
    state.balls[s] = { pos: [tee[0], y, tee[1]], strokes: 0, penalties: 0, teedOff: false, holed: false, pickedUp: false, score: null };
  }
  return state;
}

const done = (ball) => ball.holed || ball.pickedUp;

export function holeFinished(state) {
  const balls = Object.values(state.balls);
  return balls.length > 0 && balls.every(done);
}

// Seat that plays next, or null when the hole is finished (or not started).
export function nextToPlay(state) {
  const live = state.order.filter((s) => state.balls[s] && !done(state.balls[s]));
  if (live.length === 0) return null;
  const waiting = live.filter((s) => !state.balls[s].teedOff);
  if (waiting.length > 0) return waiting[0];
  const pin = state.course.holes[state.holeIndex].pin;
  let best = live[0];
  let bestD = groundDist(state.balls[best].pos, pin);
  for (const s of live.slice(1)) {
    const d = groundDist(state.balls[s].pos, pin);
    if (d > bestD + 1e-6) { best = s; bestD = d; }   // a tie keeps the tee order
  }
  return best;
}

// Applies one finished shot. → { strokes, penalty, holed, pickedUp, nextPos }
export function applyShot(state, seat, shot) {
  const ball = state.balls[seat];
  if (!ball) throw new Error(`no ball for seat ${seat}`);
  if (done(ball)) return { strokes: ball.strokes, penalty: 0, holed: ball.holed, pickedUp: ball.pickedUp, nextPos: null };
  const holed = shot.holed === true || shot.outcome === 'holed';
  const penal = shot.outcome === 'water' || shot.outcome === 'ob';
  const penalty = holed ? 0 : Math.max(shot.penaltyStrokes || 0, penal ? 1 : 0);
  ball.teedOff = true;
  ball.strokes += 1 + penalty;
  ball.penalties += penalty;
  let nextPos = null;
  if (holed) {
    ball.holed = true;
    ball.score = Math.min(ball.strokes, MAX_STROKES_PER_HOLE);
  } else {
    if (shot.outcome === 'ob') nextPos = (shot.next && shot.next.pos) || shot.start.pos;   // replay from the same place
    else nextPos = (shot.next && shot.next.pos) || shot.final.pos;
    ball.pos = nextPos.slice();
    if (ball.strokes >= MAX_STROKES_PER_HOLE) {
      ball.pickedUp = true;
      ball.strokes = MAX_STROKES_PER_HOLE;
      ball.score = MAX_STROKES_PER_HOLE;
      nextPos = null;
    }
  }
  if (done(ball)) state.scores[seat][state.holeIndex] = ball.score;
  if (holeFinished(state) && state.holeIndex === state.course.holes.length - 1) state.finished = true;
  return { strokes: ball.strokes, penalty, holed: ball.holed, pickedUp: ball.pickedUp, nextPos };
}

// → { players: [{ seat, name, holes, total, toPar }], pars, leader }
// holes lists the finished holes of each player. leader compares the holes both have finished.
export function scorecard(state) {
  const pars = state.course.holes.map((h) => h.par);
  const players = state.players.map((p) => {
    const holes = [];
    const raw = state.scores[p.seat] || [];
    for (let i = 0; i < pars.length; i++) {
      if (!Number.isFinite(raw[i])) break;
      holes.push(raw[i]);
    }
    const total = holes.reduce((a, b) => a + b, 0);
    const par = pars.slice(0, holes.length).reduce((a, b) => a + b, 0);
    return { seat: p.seat, name: p.name, holes, total, toPar: total - par };
  });
  let leader = null;
  const n = players.length ? Math.min(...players.map((p) => p.holes.length)) : 0;
  if (n > 0 && players.length > 1) {
    const sums = players.map((p) => ({ seat: p.seat, sum: p.holes.slice(0, n).reduce((a, b) => a + b, 0) }));
    sums.sort((a, b) => a.sum - b.sum);
    if (sums[0].sum < sums[1].sum) leader = sums[0].seat;
  }
  return { players, pars, leader };
}

// Seat of the winner when the round is over, null for a tie or an unfinished round.
export function winner(state) {
  if (!state.finished) return null;
  return scorecard(state).leader;
}

// Name of a hole score against par, for the HUD.
export function scoreName(strokes, par) {
  if (strokes === 1) return 'Hole in one';
  const d = strokes - par;
  if (d <= -3) return 'Albatross';
  if (d === -2) return 'Eagle';
  if (d === -1) return 'Birdie';
  if (d === 0) return 'Par';
  if (d === 1) return 'Bogey';
  if (d === 2) return 'Double bogey';
  return `${d} over par`;
}
