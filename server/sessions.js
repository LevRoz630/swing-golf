// Owner: server-phone. Sessions, seats and identity. Pure logic, no sockets.
// See SPEC.md section 4.2. The rule that matters most: a seat belongs to a
// playerId until the host frees it. A disconnect never frees a seat.

import { randomInt as cryptoRandomInt } from 'node:crypto';
import { MAX_SEATS } from '../public/js/shared/constants.js';
import { ERROR, TIMING } from '../public/js/shared/protocol.js';

export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 4;
const NAME_MAX = 16;

function emptySeat(n) {
  return { seat: n, playerId: null, name: '', connected: false, calibration: null, sensor: null, state: null };
}

export function cleanCode(code) {
  if (typeof code !== 'string') return null;
  const c = code.trim().toUpperCase();
  if (c.length !== CODE_LENGTH) return null;
  for (const ch of c) if (!CODE_ALPHABET.includes(ch)) return null;
  return c;
}

export function cleanName(name, fallback = '') {
  if (typeof name !== 'string') return fallback;
  // Drop control characters, collapse spaces, keep it short.
  const n = name.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(n).slice(0, NAME_MAX).join('') || fallback;
}

export function cleanPlayerId(id) {
  if (typeof id !== 'string') return null;
  return /^[A-Za-z0-9_.:-]{4,80}$/.test(id) ? id : null;
}

export function cleanCalibration(c) {
  if (!c || typeof c !== 'object' || c.v !== 1) return null;
  const s = Number(c.speedScale);
  if (!Number.isFinite(s) || s < 0.2 || s > 5) return null;
  return {
    v: 1,
    speedScale: s,
    handed: c.handed === 'R' || c.handed === 'L' ? c.handed : null,
    swings: Number.isFinite(Number(c.swings)) ? Math.max(0, Math.round(Number(c.swings))) : 0,
    updatedAt: typeof c.updatedAt === 'string' ? c.updatedAt.slice(0, 40) : null,
  };
}

export function cleanSensor(m) {
  if (!m || typeof m !== 'object') return null;
  const motion = ['granted', 'denied', 'unsupported', 'pending'].includes(m.motion) ? m.motion : 'pending';
  const rate = Number(m.rateHz);
  return { motion, hasGyro: m.hasGyro === true, rateHz: Number.isFinite(rate) ? Math.max(0, Math.min(1000, Math.round(rate))) : 0, wakeLock: m.wakeLock === true };
}

// The Seat object of SPEC 4.3 (what the host sees).
export function publicSeat(s) {
  return { seat: s.seat, playerId: s.playerId, name: s.name, connected: s.connected, calibration: s.calibration, sensor: s.sensor, local: false };
}

export function seatSummary(session) {
  return session.seats.map((s) => ({ seat: s.seat, name: s.name, connected: s.connected, held: s.playerId !== null }));
}

function newer(a, b) {
  // true when calibration a is at least as new as b
  if (!b) return true;
  if (!a) return false;
  const ta = Date.parse(a.updatedAt || '') || 0;
  const tb = Date.parse(b.updatedAt || '') || 0;
  return ta >= tb;
}

export function createSessionStore({ now = Date.now, ttlMs = TIMING.SESSION_TTL_MS, onChange = () => {}, randomInt = cryptoRandomInt } = {}) {
  const sessions = new Map();   // code -> session

  function changed() { onChange(); }

  function makeCode() {
    for (;;) {
      let c = '';
      for (let i = 0; i < CODE_LENGTH; i++) c += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
      if (!sessions.has(c)) return c;
    }
  }

  function createSession(hostId) {
    const t = now();
    const session = { code: makeCode(), hostId: hostId || null, createdAt: t, touchedAt: t, hostSeenAt: t,
      seats: Array.from({ length: MAX_SEATS }, (_, i) => emptySeat(i + 1)) };
    sessions.set(session.code, session);
    changed();
    return session;
  }

  function get(code) {
    const c = cleanCode(code);
    return c ? sessions.get(c) || null : null;
  }

  function seatOf(session, seatNo) {
    return session.seats.find((s) => s.seat === seatNo) || null;
  }

  function touch(session) { session.touchedAt = now(); }

  // Host joins. A known code gives the same session with the same seats.
  // Null or unknown code creates a session.
  function hostHello({ hostId, code }) {
    let session = get(code);
    const created = !session;
    if (!session) session = createSession(hostId);
    session.hostId = hostId || session.hostId;
    session.hostSeenAt = now();
    touch(session);
    changed();
    return { session, created };
  }

  function fail(error, session) {
    return { ok: false, error, seats: session ? seatSummary(session).map(({ seat, name, connected }) => ({ seat, name, connected })) : [] };
  }

  // Phone joins or comes back. A playerId that holds a seat always gets that seat.
  function hello({ code, playerId, name, calibration }) {
    const session = get(code);
    if (!session) return fail(ERROR.NO_SESSION, null);
    const cal = cleanCalibration(calibration);
    let seat = session.seats.find((s) => s.playerId === playerId);
    let resumed = true;
    if (!seat) {
      resumed = false;
      seat = session.seats.find((s) => s.playerId === null);
      if (!seat) return fail(ERROR.SESSION_FULL, session);
      Object.assign(seat, emptySeat(seat.seat));
      seat.playerId = playerId;
    }
    seat.name = cleanName(name, seat.name || `Player ${seat.seat}`);
    if (cal && newer(cal, seat.calibration)) seat.calibration = cal;
    touch(session);
    changed();
    return { ok: true, session, seat, resumed };
  }

  // Takeover of a disconnected seat by a phone with a new playerId
  // (cleared storage, or a new laptop IP which is a new origin).
  function claim({ code, playerId, name, seat: seatNo }) {
    const session = get(code);
    if (!session) return fail(ERROR.NO_SESSION, null);
    const own = session.seats.find((s) => s.playerId === playerId);
    if (own) { touch(session); return { ok: true, session, seat: own, resumed: true }; }
    const seat = seatOf(session, Number(seatNo));
    if (!seat) return fail(ERROR.BAD_MESSAGE, session);
    if (seat.playerId !== null && seat.connected) return fail(ERROR.SEAT_TAKEN, session);
    const wasHeld = seat.playerId !== null;
    seat.playerId = playerId;
    // A held seat keeps its name, calibration and cached state.
    if (!wasHeld) seat.name = cleanName(name, `Player ${seat.seat}`);
    else if (!seat.name) seat.name = cleanName(name, `Player ${seat.seat}`);
    touch(session);
    changed();
    return { ok: true, session, seat, resumed: wasHeld };
  }

  // Host frees one seat. Returns the playerId that held it.
  function kick(code, seatNo) {
    const session = get(code);
    const seat = session && seatOf(session, Number(seatNo));
    if (!seat) return { ok: false, playerId: null, seat: null };
    const playerId = seat.playerId;
    Object.assign(seat, emptySeat(seat.seat));
    touch(session);
    changed();
    return { ok: true, playerId, seat };
  }

  // Host starts over: the old code is gone, all seats are free, a new code is made.
  function newSession(code) {
    const old = get(code);
    const hostId = old ? old.hostId : null;
    if (old) sessions.delete(old.code);
    const session = createSession(hostId);
    return { session, old };
  }

  function setConnected(code, seatNo, connected) {
    const session = get(code);
    const seat = session && seatOf(session, seatNo);
    if (!seat || seat.connected === connected) return false;
    seat.connected = connected;
    if (!connected && seat.sensor) seat.sensor = { ...seat.sensor, wakeLock: false };
    return true;   // runtime only, not worth a save
  }

  function setSensor(code, seatNo, sensor) {
    const session = get(code);
    const seat = session && seatOf(session, seatNo);
    if (!seat) return false;
    seat.sensor = cleanSensor(sensor);
    return true;
  }

  function setCalibration(code, seatNo, calibration) {
    const session = get(code);
    const seat = session && seatOf(session, seatNo);
    const cal = cleanCalibration(calibration);
    if (!seat || !cal) return false;
    seat.calibration = cal;
    changed();
    return true;
  }

  function setState(code, seatNo, state) {
    const session = get(code);
    const seat = session && seatOf(session, seatNo);
    if (!seat) return false;
    seat.state = state;
    changed();
    return true;
  }

  function markHostSeen(code) {
    const session = get(code);
    if (session) { session.hostSeenAt = now(); touch(session); }
  }

  // The session a phone with no code should try: the one a host used last.
  function newestCode() {
    let best = null;
    for (const s of sessions.values()) {
      if (!best || s.hostSeenAt > best.hostSeenAt || (s.hostSeenAt === best.hostSeenAt && s.createdAt > best.createdAt)) best = s;
    }
    return best ? best.code : null;
  }

  function prune(keep = () => false) {
    const t = now();
    let n = 0;
    for (const s of [...sessions.values()]) {
      if (t - s.touchedAt > ttlMs && !keep(s.code)) { sessions.delete(s.code); n++; }
    }
    if (n) changed();
    return n;
  }

  function toJSON() {
    return { v: 1, savedAt: now(), sessions: [...sessions.values()].map((s) => ({
      code: s.code, hostId: s.hostId, createdAt: s.createdAt, touchedAt: s.touchedAt, hostSeenAt: s.hostSeenAt,
      seats: s.seats.map((x) => ({ seat: x.seat, playerId: x.playerId, name: x.name, calibration: x.calibration, state: x.state })),
    })) };
  }

  // Load saved sessions. Nobody is connected after a restart, but every seat is still held.
  function load(data) {
    if (!data || data.v !== 1 || !Array.isArray(data.sessions)) return 0;
    const t = now();
    let n = 0;
    for (const raw of data.sessions) {
      const code = cleanCode(raw && raw.code);
      if (!code || sessions.has(code)) continue;
      const touchedAt = Number(raw.touchedAt) || 0;
      if (t - touchedAt > ttlMs) continue;
      const seats = Array.from({ length: MAX_SEATS }, (_, i) => {
        const seat = emptySeat(i + 1);
        const r = Array.isArray(raw.seats) ? raw.seats.find((x) => x && x.seat === i + 1) : null;
        if (r && cleanPlayerId(r.playerId)) {
          seat.playerId = r.playerId;
          seat.name = cleanName(r.name, `Player ${i + 1}`);
          seat.calibration = cleanCalibration(r.calibration);
          seat.state = r.state && typeof r.state === 'object' ? r.state : null;
        }
        return seat;
      });
      sessions.set(code, { code, hostId: typeof raw.hostId === 'string' ? raw.hostId : null,
        createdAt: Number(raw.createdAt) || touchedAt, touchedAt, hostSeenAt: Number(raw.hostSeenAt) || touchedAt, seats });
      n++;
    }
    return n;
  }

  return { get, hostHello, hello, claim, kick, newSession, setConnected, setSensor, setCalibration, setState,
    markHostSeen, newestCode, prune, toJSON, load, get size() { return sessions.size; } };
}
