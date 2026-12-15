// What a NEW master password must be, in one place for the window and the engine. Only creating or changing a password
// asks for it: unlocking never does, so a password made before the rule keeps opening.
export const MIN_LENGTH = 10;
export const MAX_LENGTH = 256;
const MIN_DISTINCT = 4;

// A run of consecutive characters ("1234567890", "abcdefghij" or backwards); digits go on from 9 to 0.
function isRun(chars) {
  const step = (a, b, d) => b.codePointAt(0) - a.codePointAt(0) === d || (/\d/.test(a) && /\d/.test(b) && (Number(a) + d + 10) % 10 === Number(b));
  return [1, -1].some((d) => chars.every((c, i) => i === 0 || step(chars[i - 1], c, d)));
}

// Long enough and still guessed at once: only spaces, hardly any different character, or one run.
export function trivialPassword(password) {
  const chars = [...String(password ?? '').normalize('NFC').toLowerCase()].filter((c) => !/\s/u.test(c));
  return new Set(chars).size < MIN_DISTINCT || isRun(chars);
}
