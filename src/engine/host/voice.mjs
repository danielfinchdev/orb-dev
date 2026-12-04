// The natural voice of the home greeting. The window reads the greeting with a voice of the device (src/ui/lib/voice.js);
// when a local speech kit is already on this PC and the person turned it on, Orb also prepares each greeting with it in
// the background, one at a time and at idle priority, and keeps the clip. A neural voice takes about a minute per
// phrase on a laptop, far too long to wait for at the door, so what the window plays is the clip made on an earlier
// visit.
// The kit (the runner, its model and its voices) is only looked for, in fixed folders. Orb does not download or install
// it. Those folders are the person's own, where any program may write, an agent included: so the runner is never
// started just because it is there. The person turns the natural voice on in Ajustes for one exact runner (its SHA-256
// is kept in the settings, which agents cannot write), and the file is checked against it again before every run.
// The runner is started directly, never through a shell, and all it is told travels as one line of JSON on its
// standard input.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { spokenText, VOICE_CHOICES } from '../../shared/voice.mjs';
import { speechWav, MAX_SPEECH_BYTES } from '../../shared/wav.mjs';

const exists = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } };

export const RUNNER = 'orb-tts-chatterbox';
export const VOICE_LANGS = ['es', 'en'];
// The model files, best first: the one that sounds best at a size a laptop carries, then the lighter one.
const MODELS = ['chatterbox-q8_0.gguf', 'chatterbox-q4_k.gguf'];
// The voice files each choice of Ajustes may use, best first. «default» is the runner's own voice, a man's. A voice is
// one file per language (female-es) or one for all of them (default).
const VOICE_NAMES = { femenina: ['femenina', 'female'], masculina: ['masculina', 'male', 'default'] };
const voiceFor = (dir, names, lang) => names.flatMap((n) => [`${n}-${lang}`, n]).find((n) => exists(path.join(dir, `${n}.safetensors`))) ?? null;
const voicesIn = (dir) => Object.fromEntries(Object.entries(VOICE_NAMES).map(([choice, names]) => [choice, Object.fromEntries(VOICE_LANGS.map((lang) => [lang, dir ? voiceFor(dir, names, lang) : null]))]));

export function kitDirs({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const local = platform === 'win32' ? env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local') : path.join(home, '.local', 'share');
  return [env.ORB_VOICE_DIR, path.join(local, 'orb-voz')].filter((d) => d && path.isAbsolute(d));
}

const noKit = () => ({ found: false, file: null, model: null, voicesDir: null, voices: voicesIn(null) });

// → { found, file, model, voicesDir, voices: { femenina: { es, en }, masculina: { es, en } } } (the voice names, or
// null). The runner sits in the folder or in its «bin». Only «the file is there»: nothing is run.
export function detectVoice(opts = {}) {
  const platform = opts.platform ?? process.platform;
  for (const dir of kitDirs(opts)) {
    const name = RUNNER + (platform === 'win32' ? '.exe' : '');
    const file = [path.join(dir, name), path.join(dir, 'bin', name)].find(exists);
    const model = MODELS.map((m) => path.join(dir, m)).find(exists);
    if (!file || !model) continue;
    const voicesDir = path.join(dir, 'voices');
    return { found: true, file, model, voicesDir, voices: voicesIn(voicesDir) };
  }
  return noKit();
}

// What a runner is known by: the SHA-256 of the file as it is now, or null if it cannot be read.
export function fileId(file) {
  return new Promise((resolve) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => hash.update(d)).on('error', () => resolve(null)).on('end', () => resolve(hash.digest('hex')));
  });
}

const failure = (code, detail = '') => Object.assign(new Error(detail ? `${code}: ${String(detail).slice(0, 300)}` : code), { code });

// A phrase on a busy laptop: several minutes at idle priority before it is given up.
export const RENDER_TIMEOUT_MS = 10 * 60_000;
// The runner takes every core it is given. Two give the same audio a quarter slower (64 s instead of 50 s on a
// six-core laptop) and leave the rest of the PC to the person.
const RUNNER_THREADS = '2';

// Runs the kit over one phrase and resolves when the clip is written at `out`. onChild gets the process while it lives
// (and null when it ends), so whoever asked can stop it.
export function runSpeak(kit, { text, lang, voice, out }, { timeoutMs = RENDER_TIMEOUT_MS, onChild } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(kit.file, ['speak', '--model', kit.model, '--voices', kit.voicesDir, '--out', out], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'], env: { ...process.env, RAYON_NUM_THREADS: RUNNER_THREADS } }); } catch (error) { reject(failure('failed', error.message)); return; }
    // The greeting can wait: whatever the person is doing goes first.
    try { os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW); } catch { /* not started, or not allowed: as it is */ }
    let said = '';
    let done = false;
    const finish = (error) => {
      if (done) return;
      done = true; clearTimeout(timer); onChild?.(null);
      if (error) reject(error); else resolve();
    };
    const timer = setTimeout(() => { child.kill(); finish(failure('timeout')); }, timeoutMs);
    child.stderr.on('data', (d) => { if (said.length < 2000) said += d; });
    child.on('error', (error) => finish(failure('failed', error.message)));
    child.on('close', (code) => finish(code === 0 ? null : failure('failed', said)));
    child.stdin.on('error', () => { /* it closed before reading: 'close' tells */ });
    child.stdin.end(`${JSON.stringify({ text, lang, voice })}\n`);
    onChild?.(child);
  });
}

// A greeting is one short line (TITLE_MAX in src/ui/lib/greeting.js); anything much longer is not a greeting.
export const MAX_TEXT = 120;
// How many clips are kept (about 150 KB each); the ones not heard for longest go first.
export const MAX_CLIPS = 60;
// Each call may ask about the greeting on screen and the ones that may come next (the home draws a dozen); only the
// first missing of those is made.
export const MAX_NEXT = 12;
// Phrases made per run of Orb, so a day of opening and closing the home never keeps the fan on.
export const MAX_PER_RUN = 4;
// Orb has just opened when the first greeting is asked for: the kit waits until that is over.
const START_DELAY_MS = 20_000;

const CLIP = /^[0-9a-f]{32}\.wav$/;
// A file of the size a clip may have, read whole; anything else is not read at all.
const readSmall = (file) => { try { return fs.statSync(file).size <= MAX_SPEECH_BYTES ? fs.readFileSync(file) : null; } catch { return null; } };

// dir: the folder of the clips, or a function that gives it. trusted: () => the id (fileId) of the runner the person
// turned on in Ajustes, or null. detect / run: the kit (tests give their own).
// → { status, greeting, stop, idle }
export function createVoice({ dir, trusted = () => null, detect = detectVoice, run = runSpeak, delayMs = START_DELAY_MS } = {}) {
  const folder = () => (typeof dir === 'function' ? dir() : dir);
  const queue = [];
  const failed = new Set();
  let current = null;
  let working = null;
  let timer = null;
  let wake = null;
  let child = null;
  let made = 0;
  let swept = false;
  let known = null; // { key, id }: the runner as it was last read, so a greeting does not read it whole every time

  const clean = (s) => { const say = typeof s === 'string' ? spokenText(s.replace(/\p{Cc}+/gu, ' ')) : ''; return say.length <= MAX_TEXT ? say : ''; };
  const clipFile = (kit, voice, lang, say) => path.join(folder(), `${crypto.createHash('sha256').update(JSON.stringify([path.basename(kit.model), voice, lang, say])).digest('hex').slice(0, 32)}.wav`);
  const drop = (file) => { try { fs.rmSync(file, { force: true }); } catch { /* in use: the next sweep takes it */ } };

  // The id of the runner, read again when the file changed (its size or date). Enough to answer the window; before the
  // runner is started it is always read anew (work).
  async function idOf(kit) {
    let key = null;
    try { const st = fs.statSync(kit.file); key = `${kit.file}|${st.size}|${st.mtimeMs}`; } catch { return null; }
    if (known?.key !== key) known = { key, id: await fileId(kit.file) };
    return known.id;
  }
  const isTrusted = (id) => { const want = trusted(); return typeof want === 'string' && /^[0-9a-f]{64}$/.test(want) && id === want; };

  // What a run that was cut short left half written, and the clips beyond the limit (the least recently heard first).
  function sweep() {
    let names = [];
    try { names = fs.readdirSync(folder()); } catch { return; }
    for (const n of names) if (/^[0-9a-f]{32}\.part\.wav$/.test(n) && path.join(folder(), n) !== current?.part) drop(path.join(folder(), n));
    const clips = names.filter((n) => CLIP.test(n)).map((n) => { const file = path.join(folder(), n); try { return { file, at: fs.statSync(file).mtimeMs }; } catch { return null; } }).filter(Boolean);
    for (const c of clips.sort((a, b) => b.at - a.at).slice(MAX_CLIPS)) drop(c.file);
  }

  async function work() {
    while (queue.length) {
      const job = queue.shift();
      if (exists(job.file) || failed.has(job.file)) continue;
      const part = job.file.replace(/\.wav$/, '.part.wav');
      current = { file: job.file, part };
      made += 1;
      try {
        fs.mkdirSync(folder(), { recursive: true });
        // the file that is about to run, not the one that was there when the greeting was asked for
        if (!isTrusted(await fileId(job.kit.file))) throw failure('notTrusted');
        await run(job.kit, { text: job.say, lang: job.lang, voice: job.voice, out: part }, { onChild: (c) => { child = c; } });
        // The kit is another program: what it wrote is checked before the window may be handed it.
        if (!speechWav(readSmall(part))) throw failure('badAudio');
        fs.renameSync(part, job.file);
        sweep();
      } catch {
        // not tried again in this run: the greeting is read by a voice of the device meanwhile
        failed.add(job.file); drop(part);
      }
      current = null;
    }
  }

  function prepare(job) {
    if (failed.has(job.file) || current?.file === job.file || queue.some((q) => q.file === job.file) || made + queue.length >= MAX_PER_RUN) return false;
    queue.push(job);
    working ??= new Promise((resolve) => { wake = resolve; timer = setTimeout(resolve, delayMs); timer.unref?.(); }).then(work).finally(() => { working = null; });
    return true;
  }

  // The clip of `text` if it is ready (base64), and which of `text` and `next` are ready, as they were written. The
  // missing ones are left to be made: `text` and the first of `next` (none with make: false, which only asks).
  async function greeting({ text, lang, gender, next, make = true } = {}) {
    const none = { engine: false, wav: null, ready: [] };
    const say = clean(text);
    if (!say || !VOICE_LANGS.includes(lang) || gender === 'no' || !VOICE_CHOICES.includes(gender)) return none;
    const kit = detect();
    const voice = kit.found ? kit.voices[gender]?.[lang] : null;
    if (!voice || !isTrusted(await idOf(kit))) return none;
    if (!swept) { swept = true; sweep(); }
    const ready = [];
    let wav = null;
    const file = clipFile(kit, voice, lang, say);
    if (exists(file)) {
      const buf = readSmall(file);
      if (speechWav(buf)) {
        wav = buf.toString('base64'); ready.push(text);
        const now = new Date(); try { fs.utimesSync(file, now, now); } catch { /* read-only folder: it only ages sooner */ }
      } else drop(file);
    }
    if (!wav && make !== false) prepare({ kit, voice, lang, say, file });
    let extra = make === false;
    for (const other of (Array.isArray(next) ? next : []).slice(0, MAX_NEXT)) {
      const s = clean(other);
      if (!s || s === say) continue;
      const f = clipFile(kit, voice, lang, s);
      if (exists(f)) ready.push(other);
      else if (!extra) extra = prepare({ kit, voice, lang, say: s, file: f });
    }
    return { engine: true, wav, ready };
  }

  // For Ajustes: whether the kit is here, which choices it has a voice for, the id of its runner and whether that is
  // the one the person turned on.
  async function status() {
    const kit = detect();
    const has = (choice) => Object.values(kit.voices[choice]).some(Boolean);
    const id = kit.found ? await idOf(kit) : null;
    return { found: kit.found && Boolean(id), file: kit.file, id, on: Boolean(id) && isTrusted(id), voices: { femenina: has('femenina'), masculina: has('masculina') } };
  }

  // Orb is closing: nothing more is made, and the phrase in the making is left (its half-written file is swept later).
  function stop() {
    queue.length = 0; clearTimeout(timer); wake?.();
    try { child?.kill(); } catch { /* already gone */ }
  }

  // idle: resolves when nothing is being made (for the tests).
  return { status, greeting, stop, idle: () => working ?? Promise.resolve() };
}
