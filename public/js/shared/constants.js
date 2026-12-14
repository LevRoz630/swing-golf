// Shared constants. Owner: architect. Frozen. Pure (runs in Node and the browser).

export const PORT = 8443;

// Physics. SI units everywhere.
export const G = 9.81;                 // m/s^2
export const BALL_MASS = 0.04593;      // kg
export const BALL_RADIUS = 0.02135;    // m
export const HOLE_RADIUS = 0.054;      // m
export const AIR_DENSITY = 1.225;      // kg/m^3

// Surface ids returned by terrain.surfaceAt(x, z).
export const SURFACE = Object.freeze({
  TEE: 'tee',
  FAIRWAY: 'fairway',
  FRINGE: 'fringe',
  GREEN: 'green',
  ROUGH: 'rough',
  BUNKER: 'bunker',
  WASTE: 'waste',     // hardpan or desert sand, playable
  WATER: 'water',     // penalty
  OB: 'ob',           // out of bounds, penalty
});
export const SURFACES = Object.freeze(Object.values(SURFACE));

// Swing speed model (see SPEC section 5).
export const REF_RADIUS_M = 1.35;        // rad/s at impact times this = driver-equivalent raw head speed
export const REF_DRIVER_SPEED = 40;      // m/s. Calibration maps a player's normal full swing to this.
export const PUTT_RADIUS_M = 1.0;        // rad/s at impact times this = putter head speed

// Game rules.
export const MAX_SEATS = 2;
export const MAX_STROKES_PER_HOLE = 10;  // ball is picked up at 10
export const AIM_STEP_DEG = 1;

// Browser storage keys.
export const STORAGE = Object.freeze({
  PLAYER_ID: 'swinggolf.playerId',       // phone localStorage
  PLAYER_NAME: 'swinggolf.name',         // phone localStorage
  CALIBRATION: 'swinggolf.calibration',  // phone localStorage, JSON Calibration
  LAST_CODE: 'swinggolf.lastCode',       // phone localStorage
  HOST_ID: 'swinggolf.hostId',           // host localStorage
  HOST_CODE: 'swinggolf.hostCode',       // host localStorage, session code to resume
  HOST_CALIBRATIONS: 'swinggolf.hostCalibrations', // host localStorage, { [playerId]: Calibration }
});
