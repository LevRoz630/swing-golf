// Club list. Owner: architect. Frozen. Pure.
// loftDeg: static loft. lengthM: club length.
// refHeadSpeed: head speed in m/s of the reference player (driver 40 m/s) with this club.
// typicalCarryM / typicalTotalM: what the reference player gets from a fairway lie, calm, flat.
// Ball physics must land within 8 percent of typicalCarryM for a square reference swing.
// The numbers are what the flight model gives (tools/physics-check.mjs, section 3), so the
// distance shown to the player and the club the game suggests match what a square swing does.

export const CLUBS = Object.freeze([
  { id: 'DR', name: 'Driver',         loftDeg: 10.5, lengthM: 1.15,  refHeadSpeed: 40.0, typicalCarryM: 187, typicalTotalM: 203 },
  { id: '3W', name: '3 wood',         loftDeg: 15,   lengthM: 1.09,  refHeadSpeed: 38.5, typicalCarryM: 173, typicalTotalM: 189 },
  { id: '5W', name: '5 wood',         loftDeg: 18,   lengthM: 1.07,  refHeadSpeed: 37.5, typicalCarryM: 164, typicalTotalM: 177 },
  { id: '4H', name: '4 hybrid',       loftDeg: 22,   lengthM: 1.02,  refHeadSpeed: 36.5, typicalCarryM: 155, typicalTotalM: 166 },
  { id: '5I', name: '5 iron',         loftDeg: 25,   lengthM: 0.97,  refHeadSpeed: 35.5, typicalCarryM: 141, typicalTotalM: 152 },
  { id: '6I', name: '6 iron',         loftDeg: 28,   lengthM: 0.955, refHeadSpeed: 35.0, typicalCarryM: 136, typicalTotalM: 144 },
  { id: '7I', name: '7 iron',         loftDeg: 32,   lengthM: 0.94,  refHeadSpeed: 34.3, typicalCarryM: 128, typicalTotalM: 133 },
  { id: '8I', name: '8 iron',         loftDeg: 36,   lengthM: 0.93,  refHeadSpeed: 33.5, typicalCarryM: 118, typicalTotalM: 122 },
  { id: '9I', name: '9 iron',         loftDeg: 40,   lengthM: 0.915, refHeadSpeed: 32.7, typicalCarryM: 108, typicalTotalM: 111 },
  { id: 'PW', name: 'Pitching wedge', loftDeg: 45,   lengthM: 0.90,  refHeadSpeed: 32.0, typicalCarryM: 98,  typicalTotalM: 99 },
  { id: 'GW', name: 'Gap wedge',      loftDeg: 50,   lengthM: 0.90,  refHeadSpeed: 31.5, typicalCarryM: 87,  typicalTotalM: 88 },
  { id: 'SW', name: 'Sand wedge',     loftDeg: 56,   lengthM: 0.895, refHeadSpeed: 31.0, typicalCarryM: 74,  typicalTotalM: 74 },
  { id: 'LW', name: 'Lob wedge',      loftDeg: 60,   lengthM: 0.89,  refHeadSpeed: 30.5, typicalCarryM: 61,  typicalTotalM: 61 },
  { id: 'PT', name: 'Putter',         loftDeg: 3,    lengthM: 0.86,  refHeadSpeed: 0,    typicalCarryM: 0,   typicalTotalM: 0 },
].map(Object.freeze));

export const CLUB_IDS = Object.freeze(CLUBS.map((c) => c.id));

export function getClub(id) {
  const c = CLUBS.find((k) => k.id === id);
  if (!c) throw new Error(`unknown club ${id}`);
  return c;
}

// Next club in the bag. delta +1 = shorter club (toward PT), -1 = longer (toward DR). Clamps at the ends.
export function stepClub(id, delta) {
  const i = CLUB_IDS.indexOf(id);
  const j = Math.max(0, Math.min(CLUB_IDS.length - 1, i + Math.sign(delta)));
  return CLUB_IDS[j];
}

// Club the game suggests: putter on the green, else the shortest club whose
// typical carry (scaled for the lie by the caller if wanted) reaches distanceM, else driver.
export function suggestClub(distanceM, surface) {
  if (surface === 'green') return 'PT';
  const reach = CLUBS.filter((c) => c.id !== 'PT' && c.typicalCarryM >= distanceM);
  if (reach.length === 0) return surface === 'tee' ? 'DR' : '3W';
  let best = reach[reach.length - 1];
  if (best.id === 'DR' && surface !== 'tee') best = getClub('3W');
  return best.id;
}
