// Which of Orb's four «working» marks a turn shows, and what the mark says it is doing. The choice is a pure function of the
// turn (a re-render, a remount or two windows never change it) and a turn never gets the mark the previous turn had.

export const MARKS = ['orbit', 'ink', 'breath', 'quill'];
export const STATES = ['thinking', 'writing', 'tool'];

// FNV-1a: small, fast and the same everywhere, so the same turn id gives the same mark.
function hash(text) {
  let h = 2166136261;
  for (const ch of String(text)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export function pickMark(seed, previous = null) {
  const first = hash(seed) % MARKS.length;
  if (MARKS[first] !== previous) return MARKS[first];
  // a step of 1 to 3 places can never land back on the same mark
  return MARKS[(first + 1 + (hash(`${seed}:again`) % (MARKS.length - 1))) % MARKS.length];
}

// What was picked for each turn is remembered while the window lives, so a turn keeps its mark however often it is drawn.
const chosen = new Map();
let latest = null;
export function markFor(seed) {
  const key = String(seed ?? '');
  const known = chosen.get(key);
  if (known) return known;
  const mark = pickMark(key, latest);
  chosen.set(key, mark); latest = mark;
  if (chosen.size > 300) chosen.delete(chosen.keys().next().value);
  return mark;
}
export function forgetMarks() { chosen.clear(); latest = null; }

// The step the agent is on: a tool in use, text coming in, or nothing to show yet.
export function workState({ tools, partial } = {}) {
  const steps = Array.isArray(tools) ? tools.filter((s) => s && typeof s === 'object') : [];
  if (steps.length) return 'tool';
  return partial ? 'writing' : 'thinking';
}

// A moving mark stands still when the system asks for less motion or Orb's own «Movimiento: mínimo» is on.
export const markIsStill = (motion, prefersReduced) => motion === 'minima' || Boolean(prefersReduced);
