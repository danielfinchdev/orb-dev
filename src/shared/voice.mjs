// The voice that reads the home greeting aloud each time Orb is opened (Settings › Appearance › Sound). Pure choices
// only, shared with the tests: which setting is valid, which of the voices a device offers fits best, and the rhythm
// the home ball moves to while the voice speaks.

export const VOICE_CHOICES = Object.freeze(['femenina', 'masculina', 'no']);
export const voiceChoice = (value) => (VOICE_CHOICES.includes(value) ? value : VOICE_CHOICES[0]);

// A device names its voices after people («Microsoft Helena - Spanish (Spain)», «Google UK English Male»): the only hint
// of whether a voice is a woman's or a man's.
const WOMEN = ['helena', 'laura', 'elvira', 'sabina', 'dalia', 'paloma', 'monica', 'mónica', 'paulina', 'marisol', 'abril', 'ximena', 'zira', 'aria', 'jenny', 'michelle', 'ana', 'ava', 'emma', 'sonia', 'libby', 'hazel', 'susan', 'catherine', 'samantha', 'karen', 'moira', 'tessa', 'allison', 'heera', 'female'];
const MEN = ['pablo', 'alvaro', 'álvaro', 'jorge', 'raul', 'raúl', 'diego', 'david', 'mark', 'guy', 'ryan', 'george', 'thomas', 'andrew', 'brian', 'christopher', 'eric', 'roger', 'steffan', 'davis', 'tony', 'james', 'daniel', 'alex', 'fred', 'male'];
const words = (name) => String(name ?? '').toLowerCase().split(/[^\p{L}]+/u);
export function voiceGender(name) {
  const w = words(name);
  if (w.some((x) => WOMEN.includes(x))) return 'femenina';
  if (w.some((x) => MEN.includes(x))) return 'masculina';
  return null;
}

// The accent a language is read in when the device has several: Spain first, then any Spanish; American, then British.
const REGIONS = { es: ['es-es'], en: ['en-us', 'en-gb'] };
const tag = (lang) => String(lang ?? '').toLowerCase().replace('_', '-');

// voices: [{ name, lang }] as speechSynthesis.getVoices() gives them. Returns the best one for the language of the
// interface, or null when the device has none in that language: a greeting is never read with a foreign accent.
// A natural (neural) voice always wins over a classic one; the wanted gender comes next, and a voice of the other
// gender is still better than silence.
export function pickVoice(voices, { locale = 'es', gender = 'femenina' } = {}) {
  const base = tag(locale).split('-')[0];
  const regions = REGIONS[base] ?? [];
  let best = null;
  let top = -1;
  for (const v of voices ?? []) {
    const lang = tag(v.lang);
    if (lang.split('-')[0] !== base) continue;
    const g = voiceGender(v.name);
    const at = regions.indexOf(lang);
    const score = (/natural|neural/i.test(v.name) ? 100 : 0) + (g === gender ? 40 : g == null ? 15 : 0) + (at < 0 ? 0 : 20 - at * 5);
    if (score > top) { top = score; best = v; }
  }
  return best;
}

// What is said: the title as written, without the marks a voice would read out or trip over.
export const spokenText = (text) => String(text ?? '').replace(/[«»“”"]/g, '').replace(/\s+/g, ' ').trim();

// The rhythm of speech, for the ball that moves with the voice. A voice tells when each word starts but not how loud
// it is, so the ball beats once per syllable: the first of each word strongest, the rest softer and never twice alike.
export const SYLLABLE_MS = 165;
export const syllables = (word) => Math.max(1, (String(word ?? '').match(/[aeiouyáéíóúüàèìòùâêîôû]+/giu) ?? []).length);
// [{ at (ms from the start of the word), strength (0..1) }]
export function wordBeats(word) {
  const n = syllables(word);
  const len = String(word ?? '').length;
  return Array.from({ length: n }, (_, i) => ({ at: i * SYLLABLE_MS, strength: i === 0 ? 1 : 0.55 + 0.15 * ((i * 7 + len) % 3) }));
}
// A voice that reports no words is mimed from the text alone: every word at the usual pace, a breath after a comma or
// a full stop. [{ at (ms from the start of the phrase), strength }]
const CHAR_MS = 72;
export function phraseBeats(text) {
  const out = [];
  let at = 0;
  for (const piece of spokenText(text).split(' ').filter(Boolean)) {
    for (const b of wordBeats(piece.replace(/[^\p{L}\p{N}]/gu, ''))) out.push({ at: at + b.at, strength: b.strength });
    at += Math.max(piece.length * CHAR_MS, syllables(piece) * SYLLABLE_MS) + (/[,.;:!?]$/.test(piece) ? 300 : 60);
  }
  return out;
}

const dayOf = (d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
// The greeting is read once per opening of Orb, and again when an Orb left open sees a new day: `last` is the day it
// was last read in this run (as dayStamp gives it).
export const dayStamp = (now = new Date()) => dayOf(now);
export const readToday = (last, now = new Date()) => last === dayOf(now);

// How loud a recorded clip is, LEVEL_FPS times a second, as 0..1 against its own loud passages: what the home ball
// moves to when the natural voice speaks. The pauses between words stay at 0, so the ball rests in them.
// samples: Float32Array, -1..1.
export const LEVEL_FPS = 60;
export function loudness(samples, rate, fps = LEVEL_FPS) {
  const step = Math.max(1, Math.round(rate / fps));
  const out = new Float32Array(Math.ceil(samples.length / step));
  for (let i = 0; i < out.length; i++) {
    const end = Math.min(samples.length, (i + 1) * step);
    let sum = 0;
    for (let j = i * step; j < end; j++) sum += samples[j] * samples[j];
    out[i] = Math.sqrt(sum / (end - i * step));
  }
  // against the loud passages, not the single loudest frame (one plosive would flatten the rest)
  const top = Float32Array.from(out).sort()[Math.floor(out.length * 0.9)] || 0;
  if (top < 1e-4) return out.fill(0);
  for (let i = 0; i < out.length; i++) { const v = Math.min(1, out[i] / top); out[i] = v < 0.08 ? 0 : v; }
  return out;
}

// The greetings known to have a clip, after an answer of the engine: the ones asked about leave the list unless the
// answer names them, and the list keeps its newest `max`.
export function mergeReady(list, asked, ready, max = 80) {
  const gone = new Set([...asked, ...ready]);
  const kept = (Array.isArray(list) ? list : []).filter((x) => typeof x === 'string' && !gone.has(x));
  return [...kept, ...new Set(ready.filter((x) => typeof x === 'string'))].slice(-max);
}
