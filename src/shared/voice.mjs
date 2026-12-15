// The home greeting read aloud each time Orb is opened (Settings › Appearance › Sound). Pure helpers, shared with the
// tests: what is said, when it counts as said, and how loud a clip is, for the ball that moves with the voice.

// What is said: the title as written, without the marks a voice would read out or trip over.
export const spokenText = (text) => String(text ?? '').replace(/[«»“”"]/g, '').replace(/\s+/g, ' ').trim();

const dayOf = (d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
// The greeting is read once per opening of Orb, and again when an Orb left open sees a new day: `last` is the day it
// was last read in this run (as dayStamp gives it).
export const dayStamp = (now = new Date()) => dayOf(now);
export const readToday = (last, now = new Date()) => last === dayOf(now);

// How loud a recorded clip is, LEVEL_FPS times a second, as 0..1 against its own loud passages: what the home ball
// moves to while the voice speaks. The pauses between words stay at 0, so the ball rests in them.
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
