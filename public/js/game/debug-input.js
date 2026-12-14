// Owner: game-ui. Keyboard input. See SPEC.md section 10.6.
// Everything enters at the host link (link.injectLocal), so the game above it runs the same code as with a real phone.
// Always active keys: Left, Right, Up, Down, Esc, Tab, and Enter on scorecards. The rest needs ?debug=1.

import { hashSeed } from '../shared/rng.js';
import { BUTTON } from '../shared/protocol.js';

const POWER_MAX = 1.1;
const POWER_RISE_S = 1.5;
const BATCH = 3;

export function createDebugInput({ link, game, capture = null, generateSwing = null, debug = false, target = null,
  now = () => performance.now(), fetchJson = null, onStatus = () => {}, download = null } = {}) {
  const counters = { 1: 0, 2: 0 };
  const streams = [];
  let holdStart = null;
  let faceDeg = 0;
  let pathDeg = 0;
  let swingCount = 0;
  let fixtures = null;
  let fixtureIndex = 0;
  let note = '';

  function power() {
    if (holdStart == null) return 0;
    return Math.min(POWER_MAX, ((now() - holdStart) / 1000 / POWER_RISE_S) * POWER_MAX);
  }

  function status() {
    if (!debug) return;
    const ctx = game.context();
    onStatus({ seat: ctx.seat, clubId: ctx.clubId, phase: ctx.phase, power: power(), holding: holdStart != null, faceDeg, pathDeg, note });
  }

  function press(seat, id, value = null) {
    const s = link.seats[seat - 1];
    counters[seat] += 1;
    link.injectLocal({ type: 'button', seat, playerId: s ? s.playerId : null, id, value, n: counters[seat] });
  }

  // Queue samples (host time stamps) for real time delivery in batches of 3.
  function stream(seat, samples, rateHz) {
    const s = link.seats[seat - 1];
    streams.push({ seat, playerId: s ? s.playerId : null, samples, i: 0, seq: 0, rateHz });
  }

  function pump(all = false) {
    const t = now();
    for (const st of streams) {
      for (;;) {
        let ready = 0;
        while (st.i + ready < st.samples.length && (all || st.samples[st.i + ready][0] <= t)) ready++;
        const left = st.samples.length - st.i;
        if (ready === 0 || (ready < BATCH && ready < left)) break;
        const n = Math.min(BATCH, ready);
        const batch = st.samples.slice(st.i, st.i + n);
        st.i += n;
        link.injectLocal({ type: 'samples', seat: st.seat, playerId: st.playerId, seq: st.seq++, tSend: all ? batch[n - 1][0] : t,
          rateHz: st.rateHz, s: batch, gap: false });
      }
    }
    for (let k = streams.length - 1; k >= 0; k--) if (streams[k].i >= streams[k].samples.length) streams.splice(k, 1);
  }

  function playBody(handed, startT, backswingMs, downswingMs) {
    if (!capture || capture.source !== 'synthetic') return;
    try { capture.playSynthetic({ handed, startT, backswingMs, downswingMs }); } catch (e) { /* body module not ready */ }
  }

  function swing(pow) {
    if (!generateSwing) return;
    const ctx = game.context();
    if (ctx.phase !== 'armed') { note = 'Press Enter first. Then hold Space.'; status(); return; }
    const t0 = now();
    const isPutt = ctx.clubId === 'PT';
    const p = { clubId: ctx.clubId, rawHeadSpeed: Math.max(0.05, pow) * (isPutt ? 4 : 40), faceDeg, pathDeg, t0,
      seed: hashSeed(`debug:${ctx.seat}:${++swingCount}`) };
    let samples;
    try { samples = generateSwing(p); } catch (e) { note = 'The swing generator is not ready.'; status(); return; }
    stream(ctx.seat, samples, 60);
    playBody(ctx.handed, t0 + 1000, 750, 250);
    note = `Swing sent at ${Math.round(pow * 100)} percent.`;
    status();
  }

  async function playFixture() {
    if (!fetchJson) return;
    const ctx = game.context();
    if (ctx.phase !== 'armed') { note = 'Press Enter first. Then press F.'; status(); return; }
    try {
      if (!fixtures) fixtures = (await fetchJson('/fixtures/swings/index.json')).fixtures || [];
      if (fixtures.length === 0) { note = 'No fixtures found.'; status(); return; }
      const file = fixtures[fixtureIndex++ % fixtures.length];
      const fx = await fetchJson(`/fixtures/swings/${file}`);
      const t0 = now();
      const base = fx.samples.length ? fx.samples[0][0] : 0;
      const samples = fx.samples.map((s) => [s[0] - base + t0, s[1], s[2], s[3], s[4], s[5], s[6]]);
      stream(ctx.seat, samples, fx.rateHz || 60);
      const q = fx.params || {};
      const back = q.backswingMs || 750;
      playBody(q.handed || 'R', t0 + (q.addressMs || 1000), back, back / (q.tempoRatio || 3));
      note = `Fixture ${fx.name || file}.`;
    } catch (e) {
      note = 'Fixture could not be loaded.';
    }
    status();
  }

  // Saves the last swing as a fixture file (SPEC 5.6).
  function record() {
    const last = game.context().lastSwing;
    if (!last || !last.samples || last.samples.length === 0) { note = 'No swing to save yet.'; status(); return null; }
    const base = last.samples[0][0];
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fixture = { format: 'swing-fixture/1', name: `recorded-${stamp}`, description: 'Recorded from the host page.',
      source: 'recorded', clubId: last.clubId, rateHz: Math.round((last.result && last.result.quality && last.result.quality.sampleRateHz) || 60),
      params: null, samples: last.samples.map((s) => [Math.round((s[0] - base) * 100) / 100, s[1], s[2], s[3], s[4], s[5], s[6]]), expect: {} };
    if (download) download(`${fixture.name}.json`, JSON.stringify(fixture));
    note = 'Swing saved as a fixture file.';
    status();
    return fixture;
  }

  function keydown(e) {
    const k = e.key;
    const ctx = game.context();
    const stop = () => { if (e.preventDefault) e.preventDefault(); };
    if (k === 'Tab') { stop(); if (!e.repeat) game.toggleDetail(); return; }
    if (ctx.view === 'lobby') {
      if (debug && (k === '1' || k === '2')) { game.selectSeat(Number(k)); status(); }
      return;
    }
    switch (k) {
      case 'ArrowLeft': stop(); press(ctx.seat, BUTTON.AIM, -1); break;
      case 'ArrowRight': stop(); press(ctx.seat, BUTTON.AIM, 1); break;
      case 'ArrowUp': stop(); press(ctx.seat, BUTTON.CLUB, -1); break;
      case 'ArrowDown': stop(); press(ctx.seat, BUTTON.CLUB, 1); break;
      case 'Escape': stop(); streams.length = 0; holdStart = null; game.disarm(); break;
      case 'Enter':
        stop();
        if (e.repeat) break;
        if (ctx.wantsOk) press(ctx.seat, BUTTON.OK, null);
        else if (debug) press(ctx.seat, BUTTON.READY, null);
        break;
      default:
        if (debug) debugKey(e, k, stop);
    }
    status();
  }

  function debugKey(e, k, stop) {
    if (k === ' ') { stop(); if (!e.repeat && holdStart == null) { holdStart = now(); note = ''; } return; }
    if (e.repeat && !'[];\''.includes(k)) return;
    if (k === '1' || k === '2') game.selectSeat(Number(k));
    else if (k === '[') faceDeg = Math.max(-20, faceDeg - 1);
    else if (k === ']') faceDeg = Math.min(20, faceDeg + 1);
    else if (k === ';') pathDeg = Math.max(-20, pathDeg - 1);
    else if (k === "'") { stop(); pathDeg = Math.min(20, pathDeg + 1); }
    else if (k === 'f' || k === 'F') playFixture();
    else if (k === 'r' || k === 'R') record();
  }

  function keyup(e) {
    if (!debug || e.key !== ' ' || holdStart == null) return;
    if (e.preventDefault) e.preventDefault();
    const pow = power();
    holdStart = null;
    swing(pow);
  }

  // Empty seats become local seats.
  function fillSeats() {
    if (!debug) return;
    for (const i of [1, 2]) {
      const s = link.seats[i - 1];
      if (!s || !s.playerId) link.addLocalSeat(i, `Debug ${i}`);
    }
  }

  if (target && target.addEventListener) {
    target.addEventListener('keydown', keydown);
    target.addEventListener('keyup', keyup);
  }

  return {
    keydown, keyup, fillSeats, record, pumpAll: () => pump(true),
    // Call every frame: delivers queued samples and refreshes the power meter.
    update() { pump(false); if (holdStart != null) status(); },
    get pending() { return streams.length; },
    get faceDeg() { return faceDeg; },
    get pathDeg() { return pathDeg; },
    status,
    dispose() {
      if (target && target.removeEventListener) {
        target.removeEventListener('keydown', keydown);
        target.removeEventListener('keyup', keyup);
      }
    },
  };
}
