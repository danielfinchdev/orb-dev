// The voice of the home greeting: Piper's Spanish voice, run by a separate local program (sherpa-onnx). Orb only looks
// for that kit in fixed folders; it never downloads or installs it. If the voice cannot speak, Orb stays silent: there
// is no other voice to fall back to.
//   <kit>/bin/sherpa-onnx-offline-tts(.exe) and its libraries, <kit>/voice/model.onnx, tokens.txt, espeak-ng-data/
// Those folders are the person's own, where any program may write, an agent included: so the program is never started
// just because it is there. The person turns the voice on in Ajustes for one exact kit (the id below is kept in the
// settings, which agents cannot write), and the kit is read from disk and checked against it again right before every
// run. The program is started directly, never through a shell, and the phrase is its last, positional argument.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { spokenText } from '../../shared/voice.mjs';
import { kitDirs } from '../../shared/voice-kit.mjs';
import { speechWav, MAX_SPEECH_BYTES } from '../../shared/wav.mjs';

const kind = (file, fn) => { try { return fs.lstatSync(file)[fn](); } catch { return false; } };
const isFile = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } };
const isDir = (file) => { try { return fs.statSync(file).isDirectory(); } catch { return false; } };

export const RUNNER = 'sherpa-onnx-offline-tts';
export const VOICE_LANGS = ['es'];

export { kitDirs };

const noKit = () => ({ found: false, dir: null, bin: null, exe: null, model: null, tokens: null, data: null });

// → { found, dir, bin, exe, model, tokens, data }. Only «the files are there»: nothing is run.
export function detectVoice(opts = {}) {
  const platform = opts.platform ?? process.platform;
  for (const dir of kitDirs(opts)) {
    const bin = path.join(dir, 'bin');
    const exe = path.join(bin, RUNNER + (platform === 'win32' ? '.exe' : ''));
    const model = path.join(dir, 'voice', 'model.onnx');
    const tokens = path.join(dir, 'voice', 'tokens.txt');
    const data = path.join(dir, 'voice', 'espeak-ng-data');
    if (isFile(exe) && isFile(model) && isFile(tokens) && isDir(data)) return { found: true, dir, bin, exe, model, tokens, data };
  }
  return noKit();
}

// What a kit may hold: the real one has about 250 files in 40 folders and weighs 95 MB.
const MAX_ENTRIES = 2000;
const MAX_BYTES = 300 * 1024 * 1024;

// Every file the kit is made of: everything under bin and under voice (the dictionary included), recursively, sorted by
// name, with its size and date. null when something cannot be trusted at all: a link or a junction anywhere (the kit's
// folder, bin and voice themselves too: it could point outside), an odd entry, too many entries or too many bytes.
// Asynchronous, so a big kit does not hold up the engine.
export async function kitFiles(kit) {
  if (!kit?.found) return null;
  const { lstat, readdir } = fs.promises;
  const out = [];
  let entries = 0;
  let bytes = 0;
  const walk = async (dir, rel) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      const name = `${rel}/${e.name}`;
      const st = await lstat(abs);
      if (st.isSymbolicLink() || ++entries > MAX_ENTRIES) return false;
      if (st.isDirectory()) { if (!await walk(abs, name)) return false; } else if (st.isFile()) {
        bytes += st.size;
        if (bytes > MAX_BYTES) return false;
        out.push({ rel: name, abs, size: st.size, mtimeMs: st.mtimeMs });
      } else return false;
    }
    return true;
  };
  try {
    for (const dir of [kit.dir, kit.bin, path.join(kit.dir, 'voice')]) if (!(await lstat(dir)).isDirectory() || (await lstat(dir)).isSymbolicLink()) return null;
    if (!await walk(kit.bin, 'bin') || !await walk(path.join(kit.dir, 'voice'), 'voice')) return null;
  } catch { return null; }
  // the files the run is told about must be among them
  for (const must of [kit.exe, kit.model, kit.tokens]) if (!out.some((f) => f.abs === must)) return null;
  if (!out.some((f) => f.abs.startsWith(kit.data + path.sep))) return null;
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

// The kit as it is on disk now, quickly: its files by name, size and date. Enough to know whether it changed.
const kitKey = (files) => files.map((f) => `${f.rel}|${f.size}|${f.mtimeMs}`).join('\n');

// What a kit is known by: one SHA-256 over the names and the contents of all its files, or null if it cannot be read
// or cannot be trusted (see kitFiles). Reads everything: a run never relies on an earlier answer.
export async function kitId(kit) {
  const files = await kitFiles(kit);
  if (!files) return null;
  const hash = crypto.createHash('sha256');
  let total = 0;
  for (const f of files) {
    hash.update(`${f.rel}\0`);
    let bytes = 0;
    const ok = await new Promise((resolve) => {
      fs.createReadStream(f.abs).on('data', (d) => { bytes += d.length; total += d.length; hash.update(d); if (total > MAX_BYTES) resolve(false); }).on('error', () => resolve(false)).on('end', () => resolve(true));
    });
    if (!ok) return null;
    hash.update(`\0${bytes}\0`);
  }
  return hash.digest('hex');
}

const failure = (code, detail = '') => Object.assign(new Error(detail ? `${code}: ${String(detail).slice(0, 300)}` : code), { code });

// --- what the program is told

// What may be said: Latin letters, digits and the usual punctuation of a Spanish phrase. Anything else (emoji, other
// scripts, control or look-alike marks) is dropped rather than risk it being read as garbage. Never starts with a dash
// or a space, so the text can never be taken as an option.
const KEEP = /[^\p{Script=Latin}0-9 .,;:!?¡¿'()-]/gu;
export function safeText(text) {
  return spokenText(String(text ?? '').replace(/\p{Cc}+/gu, ' ').normalize('NFC').replace(KEEP, ' ')).replace(/^[\s-]+/, '').replace(/\s+/g, ' ').replace(/ ([,.;:!?])/g, '$1').trim();
}

// Windows converts the arguments of a program with a plain `main` to the ANSI code page, but sherpa expects UTF-8. The
// text is turned into the characters that code page 1252 converts back to exactly the UTF-8 bytes: each byte is
// written as the character that has it. The five bytes 1252 leaves undefined keep their own code point, which
// converts back to the same byte (they are what Á and Í end in).
const CP1252_HIGH = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008DŽ\u008F\u0090‘’“”•–—˜™š›œ\u009DžŸ';
const carrier = (byte) => (byte < 0x80 || byte >= 0xa0 ? String.fromCharCode(byte) : CP1252_HIGH[byte - 0x80]);
// Where the code page is not 1252 (or not known) nothing can be carried safely: the text is simplified to plain ASCII.
const plain = (text) => text.normalize('NFD').replace(/\p{M}+/gu, '').replace(/[¡¿]/g, '').replace(/[^\x20-\x7e]/g, ' ').replace(/\s+/g, ' ').replace(/ ([,.;:!?])/g, '$1').replace(/^[\s-]+/, '').trim();
// → the argument to give the program for `text`, or '' when nothing is left to say.
const carried = (text) => [...Buffer.from(text, 'utf8')].map(carrier).join('');
export function argvText(text, { platform = process.platform, codePage = null } = {}) {
  const clean = safeText(text);
  if (platform !== 'win32' || !/[^\x20-\x7e]/.test(clean)) return clean;
  if (codePage !== 1252) return plain(clean);
  return carried(clean);
}

// A file name for the program. The kit's files are given relative to its folder (it starts in bin), so an accent in the
// name of the user's profile never reaches it: sherpa does not open such paths. The clip's path is given as it is when
// plain, relative to bin when that is plain, and otherwise as the same carrier the text uses; null if it cannot be
// carried at all (another code page).
const isPlain = (p) => !/[^\x20-\x7e]/.test(p);
export function pathArg(file, { cwd, platform = process.platform, codePage = null } = {}) {
  if (platform !== 'win32') return file;
  if (isPlain(file)) return file;
  const rel = cwd ? path.relative(cwd, file) : '';
  if (rel && isPlain(rel)) return rel;
  return codePage === 1252 ? carried(file) : null;
}

// → the arguments of one run, or null when the clip's path cannot be given. The kit's files are named relative to bin, the
// text comes last, as the only positional one.
export function speakArgs(kit, text, out, opts = {}) {
  const rel = (file) => path.relative(kit.bin, file);
  const target = pathArg(out, { ...opts, cwd: kit.bin });
  if (target === null) return null;
  return [`--vits-model=${rel(kit.model)}`, `--vits-tokens=${rel(kit.tokens)}`, `--vits-data-dir=${rel(kit.data)}`, '--num-threads=2', '--sid=1', '--vits-noise-scale=0.5', '--vits-noise-scale-w=0.333', `--output-filename=${target}`, argvText(text, opts)];
}

// What the program is given: none of Orb's own variables (tokens, keys). Node's process start adds a few of its own on
// Windows (PATH, USERPROFILE...), so this is not a clean slate, but nothing of Orb's reaches the program.
export function speakEnv({ platform = process.platform, env = process.env, bin } = {}) {
  if (platform === 'win32') return Object.fromEntries(['SystemRoot', 'windir', 'TEMP', 'TMP'].filter((k) => env[k]).map((k) => [k, env[k]]));
  return { PATH: '/usr/bin:/bin', LD_LIBRARY_PATH: bin ?? '' };
}

// The ANSI code page of Windows, asked once. null when it cannot be told.
let pageAsked = null;
export function windowsCodePage() {
  if (process.platform !== 'win32') return Promise.resolve(null);
  pageAsked ??= new Promise((resolve) => {
    const reg = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
    execFile(reg, ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'ACP'], { windowsHide: true, timeout: 5000 }, (error, stdout) => resolve(error ? null : Number(/ACP\s+REG_SZ\s+(\d+)/.exec(stdout)?.[1]) || null));
  });
  return pageAsked;
}

// A phrase takes one to three seconds; a run that takes longer is stuck.
export const RUN_TIMEOUT_MS = 15_000;

// Runs the kit over one phrase and resolves when the clip is written at `out`. onChild gets the process while it lives
// (and null when it ends), so whoever asked can stop it.
export function runSpeak(kit, { text, out, codePage = null }, { timeoutMs = RUN_TIMEOUT_MS, onChild, spawnFn = spawn, platform = process.platform } = {}) {
  return new Promise((resolve, reject) => {
    const args = speakArgs(kit, text, out, { platform, codePage });
    if (!args) { reject(failure('path')); return; }
    if (!args.at(-1)) { reject(failure('empty')); return; }
    let child;
    try { child = spawnFn(kit.exe, args, { cwd: kit.bin, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: speakEnv({ platform, bin: kit.bin }) }); } catch (error) { reject(failure('failed', error.message)); return; }
    // The greeting can wait: whatever the person is doing goes first.
    try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* not started, or not allowed: as it is */ }
    let said = '';
    let done = false;
    const finish = (error) => {
      if (done) return;
      done = true; clearTimeout(timer); onChild?.(null);
      if (error) reject(error); else resolve();
    };
    const timer = setTimeout(() => { try { child.kill(); } catch { /* already gone */ } finish(failure('timeout')); }, timeoutMs);
    child.stderr?.on('data', (d) => { if (said.length < 2000) said += d; });
    child.on('error', (error) => finish(failure('failed', error.message)));
    child.on('close', (code) => finish(code === 0 ? null : failure('failed', said)));
    onChild?.(child);
  });
}

// A greeting is one short line (TITLE_MAX in src/ui/lib/greeting.js); anything much longer is not a greeting.
export const MAX_TEXT = 120;
// How many clips are kept (about 100 KB each); the ones not heard for longest go first.
export const MAX_CLIPS = 60;
// Phrases made per run of Orb, so a day of opening and closing the home never keeps the fan on.
export const MAX_PER_RUN = 40;

const CLIP = /^[0-9a-f]{32}\.wav$/;
// A file of the size a clip may have, read whole; anything else is not read at all.
const readSmall = (file) => { try { return fs.statSync(file).size <= MAX_SPEECH_BYTES ? fs.readFileSync(file) : null; } catch { return null; } };

// dir: the folder of the clips, or a function that gives it. trusted: () => the id (kitId) of the kit the person turned
// on in Ajustes, or null. detect / run / codePage: the kit and the program (tests give their own).
// → { status, greeting, stop }
export function createVoice({ dir, trusted = () => null, detect = detectVoice, run = runSpeak, codePage = windowsCodePage } = {}) {
  const folder = () => (typeof dir === 'function' ? dir() : dir);
  const failed = new Set();
  const making = new Map(); // clip file → the promise of its answer, so a phrase asked twice is made once
  let tail = Promise.resolve(); // one run at a time
  let child = null;
  let made = 0;
  let swept = false;
  let stopped = false;
  let known = null; // { key, id }: the kit as it was last read, for the answers that do not run anything

  const clean = (s) => { const say = typeof s === 'string' ? safeText(s) : ''; return say.length <= MAX_TEXT ? say : ''; };
  const clipFile = (id, lang, say) => path.join(folder(), `${crypto.createHash('sha256').update(JSON.stringify([id, lang, say])).digest('hex').slice(0, 32)}.wav`);
  const drop = (file) => { try { fs.rmSync(file, { force: true }); } catch { /* in use: the next sweep takes it */ } };

  // The id of the kit, read again only when a file changed (name, size or date). Never used before a run.
  async function idOf(kit) {
    const files = await kitFiles(kit);
    if (!files) return null;
    const key = kitKey(files);
    if (known?.key !== key) known = { key, id: await kitId(kit) };
    return known.id;
  }
  const wanted = () => { const want = trusted(); return typeof want === 'string' && /^[0-9a-f]{64}$/.test(want) ? want : null; };
  const isTrusted = (id) => Boolean(id) && id === wanted();

  // What a run that was cut short left half written, and the clips beyond the limit (the least recently heard first).
  function sweep(keep) {
    let names = [];
    try { names = fs.readdirSync(folder()); } catch { return; }
    for (const n of names) if (/^[0-9a-f]{32}\.part\.wav$/.test(n) && path.join(folder(), n) !== keep) drop(path.join(folder(), n));
    const clips = names.filter((n) => CLIP.test(n)).map((n) => { const file = path.join(folder(), n); try { return { file, at: fs.statSync(file).mtimeMs }; } catch { return null; } }).filter(Boolean);
    for (const c of clips.sort((a, b) => b.at - a.at).slice(MAX_CLIPS)) drop(c.file);
  }

  const heard = (file) => {
    const buf = readSmall(file);
    if (!speechWav(buf)) { if (buf) drop(file); return null; }
    const now = new Date(); try { fs.utimesSync(file, now, now); } catch { /* read-only folder: it only ages sooner */ }
    return buf.toString('base64');
  };

  // One run, when its turn comes. The kit is read from disk again here, not taken from an earlier answer.
  async function make({ kit, lang, say, file }) {
    const part = file.replace(/\.wav$/, '.part.wav');
    made += 1;
    try {
      if (stopped) throw failure('stopped');
      fs.mkdirSync(folder(), { recursive: true });
      sweep(part);
      // Everything that has to wait comes first; from the check of the kit to the start of the program nothing is awaited.
      const page = await codePage();
      const id = await kitId(kit);
      if (stopped || !isTrusted(id)) throw failure(stopped ? 'stopped' : 'notTrusted');
      await run(kit, { text: say, lang, out: part, codePage: page }, { onChild: (c) => { child = c; } });
      // The kit is another program: what it wrote is checked before the window may be handed it.
      if (!speechWav(readSmall(part))) throw failure('badAudio');
      fs.renameSync(part, file);
      sweep();
      return heard(file);
    } catch {
      // not tried again in this run: the greeting stays silent
      failed.add(file); drop(part);
      return null;
    }
  }

  // The clip of `text` (base64), made now when it is not kept yet. { engine, wav }: engine says whether the voice is
  // on at all; wav is null when this phrase cannot be said.
  async function greeting({ text, lang } = {}) {
    const none = { engine: false, wav: null };
    const say = clean(text);
    // Not turned on: nothing is read, let alone hashed.
    if (stopped || !say || !VOICE_LANGS.includes(lang) || !wanted()) return none;
    const kit = detect();
    if (!kit.found) return none;
    const id = await idOf(kit);
    if (!id || !isTrusted(id)) return none;
    if (!swept) { swept = true; sweep(); }
    const file = clipFile(id, lang, say);
    const kept = heard(file);
    if (kept) return { engine: true, wav: kept };
    if (failed.has(file) || made >= MAX_PER_RUN) return { engine: true, wav: null };
    if (!making.has(file)) {
      const job = tail.then(() => (failed.has(file) ? null : make({ kit, lang, say, file }))).finally(() => { making.delete(file); });
      making.set(file, job);
      tail = job.catch(() => null);
    }
    return { engine: true, wav: await making.get(file) };
  }

  // For Ajustes, which needs the id to turn the voice on: whether the kit is here, its id and whether that is the one the
  // person turned on. The id is read again only when a file changed, and without holding the engine up.
  async function status() {
    const kit = detect();
    const id = kit.found ? await idOf(kit) : null;
    return { found: kit.found && Boolean(id), id, on: Boolean(id) && isTrusted(id), langs: [...VOICE_LANGS] };
  }

  // Orb is closing: nothing more is made, and the phrase in the making is cut (its half-written file is swept later).
  function stop() {
    stopped = true;
    try { child?.kill(); } catch { /* already gone */ }
  }

  return { status, greeting, stop };
}
