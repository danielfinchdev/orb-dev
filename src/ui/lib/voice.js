// Reads a short phrase aloud with a voice of this device, in the language of the interface (shared/voice.mjs picks it).
// Used for the home greeting, once per opening of Orb. Never throws: a device without a fitting voice, or one that
// refuses to speak before the person has touched the page, simply stays silent.
import { pickVoice, spokenText, voiceChoice, dayStamp, readToday, wordBeats, phraseBeats } from '../../shared/voice.mjs';

const synth = () => (typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : null);

// Chromium fills the list a moment after the first call.
function deviceVoices(wait = 1500) {
  const s = synth();
  if (!s) return Promise.resolve([]);
  const now = s.getVoices();
  if (now.length) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); s.removeEventListener('voiceschanged', done); resolve(s.getVoices()); };
    const timer = setTimeout(done, wait);
    s.addEventListener('voiceschanged', done);
  });
}

export const canSpeak = () => Boolean(synth());

// The beat of the voice, one per syllable (strength 0..1): what the home ball moves to, so it seems to be the one
// speaking. Anyone may listen; nothing is kept between phrases.
const listeners = new Set();
export function onVoiceBeat(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const beat = (strength) => { for (const fn of listeners) fn(strength); };

// A voice that reports its words within this long is followed word by word; a silent one is mimed from the text.
const WORDS_WITHIN = 450;

// Resolves true when the phrase started to sound. onStart / onEnd follow the voice.
export async function speak(text, { locale, gender, volume = 1, onStart, onEnd } = {}) {
  const s = synth();
  const say = spokenText(text);
  if (!s || !say) return false;
  const voice = pickVoice(await deviceVoices(), { locale, gender: voiceChoice(gender) });
  if (!voice) return false;
  return new Promise((resolve) => {
    const u = new window.SpeechSynthesisUtterance(say);
    let started = false;
    let words = false;
    let timers = [];
    const clear = () => { timers.forEach(clearTimeout); timers = []; };
    const plan = (beats) => { clear(); timers = beats.map((b) => setTimeout(() => beat(b.strength), b.at)); };
    const end = () => { clear(); onEnd?.(); resolve(started); };
    u.voice = voice; u.lang = voice.lang; u.volume = Math.max(0, Math.min(1, volume));
    u.onstart = () => {
      started = true; onStart?.();
      timers.push(setTimeout(() => { if (!words) plan(phraseBeats(say)); }, WORDS_WITHIN));
    };
    u.onboundary = (e) => {
      if (e.name !== 'word') return;
      words = true;
      const rest = say.slice(e.charIndex);
      plan(wordBeats(e.charLength > 0 ? rest.slice(0, e.charLength) : rest.split(' ')[0]));
    };
    u.onend = end;
    u.onerror = end;
    s.cancel();
    s.speak(u);
  });
}

export function hush() { synth()?.cancel(); }

// Once per opening of Orb: kept for the life of the window (a reload at the start does not greet twice), and remembered
// only when the voice really started, so a refused attempt tries again. An Orb left open greets again on a new day.
const KEY = 'orb.voice.greeted';
export function greeted(now = new Date()) { try { return readToday(sessionStorage.getItem(KEY), now); } catch { return true; } }
export function markGreeted(now = new Date()) { try { sessionStorage.setItem(KEY, dayStamp(now)); } catch { /* storage unavailable */ } }
