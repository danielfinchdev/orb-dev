// Reads a short phrase aloud with a voice of this device, in the language of the interface (shared/voice.mjs picks it).
// Used for the home greeting, once a day. Never throws: a device without a fitting voice, or one that refuses to speak
// before the person has touched the page, simply stays silent.
import { pickVoice, spokenText, voiceChoice, dayStamp, readToday } from '../../shared/voice.mjs';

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

// Resolves true when the phrase started to sound. onStart / onEnd follow the voice (the home ball moves with it).
export async function speak(text, { locale, gender, volume = 1, onStart, onEnd } = {}) {
  const s = synth();
  const say = spokenText(text);
  if (!s || !say) return false;
  const voice = pickVoice(await deviceVoices(), { locale, gender: voiceChoice(gender) });
  if (!voice) return false;
  return new Promise((resolve) => {
    const u = new window.SpeechSynthesisUtterance(say);
    let started = false;
    const end = () => { onEnd?.(); resolve(started); };
    u.voice = voice; u.lang = voice.lang; u.volume = Math.max(0, Math.min(1, volume));
    u.onstart = () => { started = true; onStart?.(); };
    u.onend = end;
    u.onerror = end;
    s.cancel();
    s.speak(u);
  });
}

export function hush() { synth()?.cancel(); }

// Once a day on this device: remembered when the voice really started, so a refused attempt tries again later.
const KEY = 'orb.voice.day';
export function greetedToday(now = new Date()) { try { return readToday(localStorage.getItem(KEY), now); } catch { return true; } }
export function markGreeted(now = new Date()) { try { localStorage.setItem(KEY, dayStamp(now)); } catch { /* storage unavailable */ } }
