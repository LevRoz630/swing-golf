// Owner: game-ui. A host link with no network, same interface as net/host-link.js (SPEC 4.6).
// Used by tests, and by the host page when the real link cannot be created, so debug play still works.

export function createLocalLink() {
  const listeners = new Map();
  const empty = (seat) => ({ seat, playerId: null, name: '', connected: false, calibration: null, sensor: null, local: false });
  const seats = [empty(1), empty(2)];
  const session = { type: 'session', code: 'LOCAL', primaryUrl: '', urls: [], seats };
  const sent = [];
  let rev = 0;

  function emit(event, payload) {
    for (const cb of [...(listeners.get(event) || [])]) cb(payload);
  }

  const link = {
    offline: true,
    sent,
    session: null,
    seats,
    connect() {
      link.session = session;
      emit('status', { connected: false });
      emit('session', session);
      return Promise.resolve(session);
    },
    on(event, cb) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(cb);
      return () => listeners.get(event).delete(cb);
    },
    sendState(seat, state) { sent.push({ seat, msg: { ...state, type: 'state', rev: ++rev } }); if (sent.length > 400) sent.shift(); },
    haptic(seat, kind) { sent.push({ seat, msg: { type: 'haptic', kind } }); if (sent.length > 400) sent.shift(); },
    setCalibration(seat, calibration) { seats[seat - 1].calibration = calibration; emit('seat', seats[seat - 1]); },
    kick(seat) { seats[seat - 1] = empty(seat); emit('seat', seats[seat - 1]); },
    newSession() { seats[0] = empty(1); seats[1] = empty(2); emit('session', session); },
    toHostTime(_seat, t) { return t; },
    addLocalSeat(seat, name) {
      seats[seat - 1] = { seat, playerId: `debug-${seat}`, name, connected: true, calibration: null, sensor: null, local: true };
      emit('seat', seats[seat - 1]);
    },
    injectLocal(msg) { emit(msg.type, msg); },
  };
  return link;
}
