// WebSocket protocol constants. Owner: architect. Frozen. Pure.
// Field-level definitions are in SPEC.md section 4.

export const PROTOCOL_VERSION = 1;
export const WS_PATH = '/ws';

export const MSG = Object.freeze({
  // phone -> server
  HELLO: 'hello',
  CLAIM: 'claim',
  BUTTON: 'button',            // also server -> host
  SAMPLES: 'samples',          // also server -> host
  SENSOR_STATUS: 'sensor_status',
  // server -> phone
  WELCOME: 'welcome',
  HOST_STATUS: 'host_status',
  KICKED: 'kicked',
  STATE: 'state',              // host -> phone, relayed and cached by the server
  HAPTIC: 'haptic',            // host -> phone, relayed
  CALIBRATION: 'calibration',  // host -> phone, relayed and cached
  // host -> server
  HOST_HELLO: 'host_hello',
  TO_PHONE: 'to_phone',
  KICK: 'kick',
  NEW_SESSION: 'new_session',
  // server -> host
  SESSION: 'session',
  SEAT: 'seat',
  // both directions
  PING: 'ping',
  PONG: 'pong',
  ERROR: 'error',
});

export const BUTTON = Object.freeze({
  READY: 'ready',   // player is about to take the grip. Host arms the phone.
  AIM: 'aim',       // value: -1 (left) or +1 (right), one step each
  CLUB: 'club',     // value: -1 (longer club) or +1 (shorter club)
  OK: 'ok',         // generic confirm: next hole, start calibration, continue
});

export const SCREEN = Object.freeze({
  LOBBY: 'lobby',         // seated, waiting for the game to start
  WAITING: 'waiting',     // other player's turn
  TURN: 'turn',           // this player's turn: aim, club, ready
  ARMED: 'armed',         // streaming samples, touch input ignored
  RESULT: 'result',       // shot numbers
  CALIBRATE: 'calibrate', // practice swings
});

export const HAPTIC = Object.freeze({
  ADDRESS: 'address',   // address detected, swing when ready
  IMPACT: 'impact',
  ERROR: 'error',
  TURN: 'turn',         // your turn
});

export const ERROR = Object.freeze({
  NO_SESSION: 'no_session',
  SESSION_FULL: 'session_full',
  SEAT_TAKEN: 'seat_taken',
  BAD_MESSAGE: 'bad_message',
  VERSION: 'version',
});

export const CLOSE = Object.freeze({
  REPLACED: 4001,   // same playerId connected again on a new socket
  KICKED: 4002,
  TIMEOUT: 4003,
});

export const TIMING = Object.freeze({
  PING_MS: 2000,            // phone and host send ping this often
  SEAT_OFFLINE_MS: 6000,    // no message for this long: seat shows as disconnected
  SOCKET_DEAD_MS: 12000,    // no message for this long: server closes the socket
  RECONNECT_MIN_MS: 250,
  RECONNECT_MAX_MS: 2000,
  SAMPLE_BATCH_MS: 50,      // phone flushes its sample buffer this often while armed
  ARM_TIMEOUT_MS: 45000,    // host disarms the phone if no swing arrives
  SESSION_TTL_MS: 12 * 3600 * 1000,
});

// Indices into one sensor sample array. See SPEC.md section 5.
export const S = Object.freeze({ T: 0, AX: 1, AY: 2, AZ: 3, WX: 4, WY: 5, WZ: 6 });
