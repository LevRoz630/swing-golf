// Owner: courses-render. Pure. See SPEC.md section 7.

import links from './courses/links.js';
import parkland from './courses/parkland.js';
import canyon from './courses/canyon.js';
import range, { hole as rangeHole } from './courses/range.js';

const COURSES = { links, parkland, canyon };

export function listCourses() {
  return Object.values(COURSES).map((c) => ({
    id: c.id, name: c.name, setting: c.setting, description: c.description, par: c.par, lengthM: c.lengthM, holes: c.holes.length,
  }));
}

export function getCourse(id) {
  const c = COURSES[id];
  if (!c) throw new Error(`unknown course ${id}`);
  return c;
}

export function getRange() {
  return { course: range, hole: rangeHole };
}
