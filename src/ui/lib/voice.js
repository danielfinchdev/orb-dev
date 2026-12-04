// Reads a short phrase aloud, in the language of the interface. Used for the home greeting, once per opening of Orb.
// Two voices: the natural one, when this PC has its kit and the engine already made the clip of this very phrase on an
// earlier visit (src/engine/host/voice.mjs), and otherwise a voice of the device (shared/voice.mjs picks it). Never
// throws: a device without a fitting voice, or one that refuses to sound before the person has touched the page,
// simply stays silent.
import { pickVoice, spokenText, voiceChoice, dayStamp, readToday, wordBeats, phraseBeats, loudness, LEVEL_FPS, mergeReady } from '../../shared/voice.mjs';
import { bridge } from './store.js';
import { quietAudioContext } from './audio-context.js';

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

// The beat of the voice (strength 0..1): what the home ball moves to, so it seems to be the one speaking. One per
// syllable from a voice of the device; the loudness of the clip, frame by frame, from the natural one. Anyone may
// listen; nothing is kept between phrases.
const listeners = new Set();
export function onVoiceBeat(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const beat = (strength) => { for (const fn of listeners) fn(strength); };

// A voice that reports its words within this long is followed word by word; a silent one is mimed from the text.
const WORDS_WITHIN = 450;
// Every phrase asked for takes the turn; one that was still getting ready when another came, or when the home was
// left (hush), never starts.
let turn = 0;
const wait = (ms, value) => new Promise((resolve) => { setTimeout(() => resolve(value), ms); });

// --- the natural voice

// Which greetings the engine has a clip for, per language and voice: known before asking, so the home can pick a
// greeting it will be able to say (lib/greeting.js › preferReady). Only what the engine answered; it is asked again
// every time.
const READY_KEY = 'orb.voice.ready';
const READY_MAX = 80;
const langOf = (locale) => String(locale ?? '').slice(0, 2).toLowerCase();
const allReady = () => { try { return JSON.parse(localStorage.getItem(READY_KEY) || '{}') ?? {}; } catch { return {}; } };
export function readyTexts(locale, gender) { const list = allReady()[`${langOf(locale)}|${voiceChoice(gender)}`]; return Array.isArray(list) ? list : []; }
function remember(lang, gender, asked, ready) {
  try { const all = allReady(); const key = `${lang}|${gender}`; all[key] = mergeReady(all[key], asked, ready, READY_MAX); localStorage.setItem(READY_KEY, JSON.stringify(all)); } catch { /* storage unavailable */ }
}

// The engine answers at once (it only looks for a file); a busy one is not waited for.
const CLIP_WAIT = 1200;
async function clipOf(text, { lang, gender, next, make }) {
  if (!bridge?.voiceGreeting || gender === 'no') return null;
  const answer = await Promise.race([Promise.resolve().then(() => bridge.voiceGreeting({ text, lang, gender, next, make })).catch(() => null), wait(CLIP_WAIT, null)]);
  if (!answer) return null;
  remember(lang, gender, [text, ...next], answer.engine ? answer.ready ?? [] : []);
  return typeof answer.wav === 'string' && answer.wav ? answer.wav : null;
}

let audio = null; // { ctx, ready }: made at the first clip, without making the window wait (lib/audio-context.js)
let playing = null; // the clip that sounds
const DEVICE_WAIT = 1500;
async function playClip(wav, mine, { volume, onStart, onEnd }) {
  audio ??= quietAudioContext();
  if (!audio) return false;
  const { ctx, ready } = audio;
  let buffer;
  try {
    const bytes = Uint8Array.from(atob(wav), (c) => c.charCodeAt(0));
    buffer = await ctx.decodeAudioData(bytes.buffer);
    for (let waited = 0; !ready() && waited < DEVICE_WAIT; waited += 30) await wait(30);
    if (ctx.state === 'suspended') await Promise.race([ctx.resume(), wait(400)]);
  } catch { return false; }
  if (!ready() || ctx.state !== 'running' || mine !== turn) return false;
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

// --- a voice of the device

function speakDevice(say, mine, { locale, gender, volume, onStart, onEnd }) {
  const s = synth();
  if (!s) return Promise.resolve(false);
  return deviceVoices().then((voices) => {
    const voice = pickVoice(voices, { locale, gender });
    if (!voice) return false;
    if (mine !== turn) return false;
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
  });
}

// Resolves true when the phrase started to sound. onStart / onEnd follow the voice. next: the phrases that may be
// asked for on a later visit, so the engine can have one of them ready by then. make: false only plays what is ready,
// without leaving anything to be made.
export async function speak(text, { locale, gender, volume = 1, next = [], make = true, onStart, onEnd } = {}) {
  const say = spokenText(text);
  if (!say) return false;
  const mine = ++turn;
  playing?.stop(); synth()?.cancel();
  const choice = voiceChoice(gender);
  const wav = await clipOf(text, { lang: langOf(locale), gender: choice, next: next.filter((n) => typeof n === 'string' && n !== text).slice(0, 12), make });
  if (mine !== turn) return false;
  if (wav && await playClip(wav, mine, { volume, onStart, onEnd })) return true;
  if (mine !== turn) return false;
  return speakDevice(say, mine, { locale, gender: choice, volume, onStart, onEnd });
}

export function hush() { turn += 1; playing?.stop(); synth()?.cancel(); }

// Once per opening of Orb: kept for the life of the window (a reload at the start does not greet twice), and remembered
// only when the voice really started, so a refused attempt tries again. An Orb left open greets again on a new day.
const KEY = 'orb.voice.greeted';
export function greeted(now = new Date()) { try { return readToday(sessionStorage.getItem(KEY), now); } catch { return true; } }
export function markGreeted(now = new Date()) { try { sessionStorage.setItem(KEY, dayStamp(now)); } catch { /* storage unavailable */ } }
