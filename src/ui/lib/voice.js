// Reads a short phrase aloud, in Spanish: the home greeting, once per opening of Orb. The engine makes the clip with
// Piper's voice (src/engine/host/voice.mjs) and this plays it through the quiet audio context. There is no other voice:
// when the engine has none, refuses, or takes too long, the greeting stays silent. Never throws.
import { spokenText, dayStamp, readToday, loudness, LEVEL_FPS } from '../../shared/voice.mjs';
import { bridge } from './store.js';
import { quietAudioContext } from './audio-context.js';

// The beat of the voice (strength 0..1): what the home ball moves to, so it seems to be the one speaking: the loudness
// of the clip, frame by frame. Anyone may listen; nothing is kept between phrases.
const listeners = new Set();
export function onVoiceBeat(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const beat = (strength) => { for (const fn of listeners) fn(strength); };

// Every phrase asked for takes the turn; one that was still getting ready when another came, or when the home was
// left (hush), never starts.
let turn = 0;
const wait = (ms, value) => new Promise((resolve) => { setTimeout(() => resolve(value), ms); });
const langOf = (locale) => String(locale ?? '').slice(0, 2).toLowerCase();

// The engine may have to make the clip (one to three seconds); a slower one is not waited for.
const CLIP_WAIT = 12000;
async function clipOf(text, lang) {
  if (!bridge?.voiceGreeting) return null;
  const answer = await Promise.race([Promise.resolve().then(() => bridge.voiceGreeting({ text, lang })).catch(() => null), wait(CLIP_WAIT, null)]);
  return typeof answer?.wav === 'string' && answer.wav ? answer.wav : null;
}

let audio = null; // { ctx, ready }: made at the first clip, without making the window wait (lib/audio-context.js)
let playing = null; // the clip that sounds
const READY_WAIT = 1500;
async function playClip(wav, mine, { volume, current, onStart, onEnd }) {
  audio ??= quietAudioContext();
  if (!audio) return false;
  const { ctx, ready } = audio;
  let buffer;
  try {
    const bytes = Uint8Array.from(atob(wav), (c) => c.charCodeAt(0));
    buffer = await ctx.decodeAudioData(bytes.buffer);
    for (let waited = 0; !ready() && waited < READY_WAIT; waited += 30) await wait(30);
    if (ctx.state === 'suspended') await Promise.race([ctx.resume(), wait(400)]);
  } catch { return false; }
  if (!ready() || ctx.state !== 'running' || mine !== turn || !current()) return false;
  const levels = loudness(buffer.getChannelData(0), buffer.sampleRate);
  return new Promise((resolve) => {
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    source.buffer = buffer; gain.gain.value = Math.max(0, Math.min(1, volume));
    source.connect(gain); gain.connect(ctx.destination);
    const from = ctx.currentTime + 0.03;
    let frame = 0;
    let over = false;
    const follow = () => {
      const level = levels[Math.floor((ctx.currentTime - from) * LEVEL_FPS)];
      if (level > 0) beat(level);
      frame = requestAnimationFrame(follow);
    };
    const end = () => {
      if (over) return;
      over = true; cancelAnimationFrame(frame);
      if (playing === me) playing = null;
      try { source.disconnect(); gain.disconnect(); } catch { /* already apart */ }
      onEnd?.(); resolve(true);
    };
    const me = { stop: () => { try { source.stop(); } catch { /* not started */ } end(); } };
    source.onended = end;
    playing = me;
    source.start(from);
    onStart?.();
    frame = requestAnimationFrame(follow);
  });
}

// Resolves true when the phrase started to sound. onStart / onEnd follow the voice. current: () => whether the phrase is
// still the one on screen; a clip that arrives after the home was left or the title changed never sounds.
export async function speak(text, { locale, volume = 1, current = () => true, onStart, onEnd } = {}) {
  const say = spokenText(text);
  if (!say || langOf(locale) !== 'es') return false;
  const mine = ++turn;
  playing?.stop();
  const wav = await clipOf(say, 'es');
  if (!wav || mine !== turn || !current()) return false;
  return playClip(wav, mine, { volume, current, onStart, onEnd });
}

export function hush() { turn += 1; playing?.stop(); }

// Once per opening of Orb: kept for the life of the window (a reload at the start does not greet twice), and remembered
// only when the voice really started, so a refused attempt tries again. An Orb left open greets again on a new day.
const KEY = 'orb.voice.greeted';
export function greeted(now = new Date()) { try { return readToday(sessionStorage.getItem(KEY), now); } catch { return true; } }
export function markGreeted(now = new Date()) { try { sessionStorage.setItem(KEY, dayStamp(now)); } catch { /* storage unavailable */ } }
