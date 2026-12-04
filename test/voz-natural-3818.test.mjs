// The natural voice of the home greeting: the kit is only looked for and only run once the person turned it on for
// that exact program, each greeting is made once in the background and kept, the window plays the clip of an earlier
// visit, and the home prefers a greeting that already has one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { detectVoice, kitDirs, createVoice, runSpeak, fileId, RUNNER, MAX_TEXT, MAX_CLIPS, MAX_PER_RUN, MAX_NEXT } from '../src/engine/host/voice.mjs';
import { encodeWav, speechWav, MAX_SPEECH_SECONDS, MAX_SPEECH_BYTES } from '../src/shared/wav.mjs';
import { loudness, mergeReady, LEVEL_FPS } from '../src/shared/voice.mjs';
import { appMethods } from '../src/engine/api/app.mjs';
import { METHODS, REMOTE_METHODS, principalOf, allowed } from '../src/domain/security/permissions.mjs';
import { DEFAULT_CONFIG } from '../src/platform/config-file.mjs';
import { preferReady, greetingTitle } from '../src/ui/lib/greeting.js';
import es from '../src/shared/locales/es.mjs';
import en from '../src/shared/locales/en.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-voz-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const touch = (file, data = '') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); return file; };
const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
// One second of a 220 Hz tone at 24 kHz: what the kit writes, in small.
const tone = (seconds = 1, rate = 24000) => Buffer.from(encodeWav(Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => 0.4 * Math.sin((i / rate) * 2 * Math.PI * 220)), rate));

const PROGRAM = 'the runner the person turned on';
function kit(name, { model = 'chatterbox-q8_0.gguf', voices = ['default'] } = {}) {
  const dir = path.join(root, name);
  touch(path.join(dir, `${RUNNER}.exe`), PROGRAM);
  if (model) touch(path.join(dir, model));
  for (const v of voices) touch(path.join(dir, 'voices', `${v}.safetensors`));
  return dir;
}
const found = (dir) => detectVoice({ platform: 'win32', env: { ORB_VOICE_DIR: dir, LOCALAPPDATA: path.join(root, 'no-local') }, home: path.join(root, 'no-home') });

test('the kit is looked for in fixed folders only, and it takes the runner, a model and a voice', () => {
  assert.deepEqual(kitDirs({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local', ORB_VOICE_DIR: 'relative\\folder' }, home: 'C:\\Users\\a' }), [path.join('C:\\Users\\a\\AppData\\Local', 'orb-voz')], 'a relative folder is not a place to look');
  assert.equal(found(path.join(root, 'nothing')).found, false);
  assert.equal(found(kit('no-model', { model: null })).found, false, 'a runner without its model is no kit');
  const one = found(kit('one'));
  assert.equal(one.found, true);
  assert.deepEqual(one.voices, { femenina: { es: null, en: null }, masculina: { es: 'default', en: 'default' } }, 'the runner\'s own voice is a man\'s, in every language');
  assert.equal(path.basename(one.model), 'chatterbox-q8_0.gguf');
  const both = kit('both', { voices: ['default', 'femenina', 'masculina'] });
  touch(path.join(both, 'chatterbox-q4_k.gguf'));
  assert.deepEqual(found(both).voices, { femenina: { es: 'femenina', en: 'femenina' }, masculina: { es: 'masculina', en: 'masculina' } });
  // a voice may be one file per language, and the runner may sit in «bin»
  const perLang = path.join(root, 'per-lang');
  touch(path.join(perLang, 'bin', `${RUNNER}.exe`)); touch(path.join(perLang, 'chatterbox-q8_0.gguf'));
  for (const v of ['default', 'female-es', 'female-en', 'male-en']) touch(path.join(perLang, 'voices', `${v}.safetensors`));
  assert.equal(found(perLang).file, path.join(perLang, 'bin', `${RUNNER}.exe`));
  assert.deepEqual(found(perLang).voices, { femenina: { es: 'female-es', en: 'female-en' }, masculina: { es: 'default', en: 'male-en' } });
  assert.equal(path.basename(found(both).model), 'chatterbox-q8_0.gguf', 'the better model first');
  assert.equal(path.basename(found(kit('light', { model: 'chatterbox-q4_k.gguf' })).model), 'chatterbox-q4_k.gguf');
  assert.equal(found(kit('other-model', { model: 'something-else.gguf' })).found, false);
  const src = read('src/engine/host/voice.mjs');
  assert.match(src, /spawn\(kit\.file, \['speak', '--model', kit\.model, '--voices', kit\.voicesDir, '--out', out\], \{ windowsHide: true, stdio:/, 'started directly, with fixed arguments');
  assert.match(src, /env: \{ \.\.\.process\.env, RAYON_NUM_THREADS: RUNNER_THREADS \}/, 'on two cores, so the PC stays the person\'s');
  assert.doesNotMatch(src, /shell:|exec\(|execSync|ctx\.config|fetch\(|https?:/, 'no shell, no path from the settings, no network');
  assert.match(src, /child\.stdin\.end\(`\$\{JSON\.stringify\(\{ text, lang, voice \}\)\}\\n`\)/, 'the phrase travels as data on stdin');
  assert.match(src, /os\.setPriority\(child\.pid, os\.constants\.priority\.PRIORITY_LOW\)/);
});

test('a runner that cannot start or ends badly is a failure, never a hang or a throw', async () => {
  const k = found(kit('real-spawn'));
  const out = path.join(root, 'real-spawn', 'x.part.wav');
  // a file that is no program
  await assert.rejects(runSpeak(k, { text: 'Hola', lang: 'es', voice: 'default', out }, { timeoutMs: 20000 }), (e) => e.code === 'failed');
  // a real program that does not know «speak» and ends with an error (node itself)
  const seen = [];
  await assert.rejects(runSpeak({ ...k, file: process.execPath }, { text: 'Hola', lang: 'es', voice: 'default', out }, { timeoutMs: 20000, onChild: (c) => seen.push(c) }), (e) => e.code === 'failed');
  assert.ok(seen[0]?.pid > 0 && seen.at(-1) === null, 'whoever asked is handed the process, and told when it is gone');
  assert.ok(!fs.existsSync(out));
});

test('a clip is PCM, mono, 16 bit, whole and as long as a phrase', () => {
  assert.deepEqual(speechWav(tone(1)), { rate: 24000, seconds: 1 });
  assert.ok(speechWav(tone(1, 16000)));
  const stereo = tone(1); stereo.writeUInt16LE(2, 22);
  assert.equal(speechWav(stereo), null);
  const float = tone(1); float.writeUInt16LE(3, 20);
  assert.equal(speechWav(float), null);
  assert.equal(speechWav(tone(1).subarray(0, 20000)), null, 'cut short');
  assert.equal(speechWav(tone(0.1)), null, 'too short to be a phrase');
  assert.equal(speechWav(tone(MAX_SPEECH_SECONDS + 1)), null);
  assert.equal(speechWav(Buffer.from('not audio at all, just some text that is long enough to pass the size')), null);
  assert.equal(speechWav(null), null);
  // another chunk before the data is walked over
  const plain = tone(1);
  const chunk = (tag, body) => { const head = Buffer.alloc(8); head.write(tag, 0, 'latin1'); head.writeUInt32LE(body.length, 4); return Buffer.concat([head, body]); };
  assert.deepEqual(speechWav(Buffer.concat([plain.subarray(0, 36), chunk('LIST', Buffer.from('INFO')), plain.subarray(36)])), { rate: 24000, seconds: 1 });
  // hostile shapes: a chunk that says it is huge, one of size 0, the format after the data, a format too short to hold one
  const huge = Buffer.from(plain); huge.writeUInt32LE(0xffffffff, 40);
  assert.equal(speechWav(huge), null);
  const lying = Buffer.concat([plain.subarray(0, 36), chunk('LIST', Buffer.alloc(0)), plain.subarray(36)]); lying.writeUInt32LE(0xfffffff0, 40);
  assert.equal(speechWav(lying), null);
  assert.deepEqual(speechWav(Buffer.concat([plain.subarray(0, 36), chunk('junk', Buffer.alloc(0)), chunk('odd ', Buffer.alloc(3)), Buffer.alloc(1), plain.subarray(36)])), { rate: 24000, seconds: 1 }, 'empty and odd-sized chunks are stepped over');
  assert.equal(speechWav(Buffer.concat([plain.subarray(0, 12), plain.subarray(36), plain.subarray(12, 36)])), null, 'data before its format');
  const short = Buffer.concat([plain.subarray(0, 12), chunk('fmt ', Buffer.alloc(8)), plain.subarray(36)]);
  assert.equal(speechWav(short), null);
  assert.equal(speechWav(Buffer.concat([plain.subarray(0, 12), Buffer.alloc(4096)])), null, 'nothing but zeros after the header');
});

// A kit that writes a tone instead of thinking for a minute, and remembers what it was asked.
function fakeVoice(name, { fail = () => false, audio = () => tone(1), voices = ['default'], trusted = () => sha(PROGRAM), slow = null } = {}) {
  const dir = path.join(root, `clips-${name}`);
  const kitDir = kit(`kit-${name}`, { voices });
  const asked = [];
  const run = async (k, job) => { asked.push({ ...job, model: path.basename(k.model) }); if (slow) await slow(job); if (fail(job)) throw Object.assign(new Error('failed'), { code: 'failed' }); fs.writeFileSync(job.out, audio(job)); };
  return { dir, kitDir, asked, voice: createVoice({ dir, trusted, detect: () => found(kitDir), run, delayMs: 0 }) };
}
const clips = (dir) => { try { return fs.readdirSync(dir).filter((n) => /^[0-9a-f]{32}\.wav$/.test(n)); } catch { return []; } };
const NONE = { engine: false, wav: null, ready: [] };
const HELLO = { text: 'Hola, Dani', lang: 'es', gender: 'masculina' };

test('the runner is never started just because it is there: only the exact program the person turned on', async () => {
  let want = null;
  const { kitDir, asked, voice } = fakeVoice('trust', { trusted: () => want });
  const exe = path.join(kitDir, `${RUNNER}.exe`);
  assert.equal(await fileId(exe), sha(PROGRAM));
  assert.equal(await fileId(path.join(kitDir, 'missing.exe')), null);
  assert.deepEqual(await voice.status(), { found: true, file: exe, id: sha(PROGRAM), on: false, voices: { femenina: false, masculina: true } });
  assert.deepEqual(await voice.greeting(HELLO), NONE, 'found but not turned on: the engine has nothing and makes nothing');
  for (const bad of ['', 'yes', true, sha('another program'), sha(PROGRAM).toUpperCase(), `${sha(PROGRAM)} `]) { want = bad; assert.deepEqual(await voice.greeting(HELLO), NONE, String(bad)); }
  await voice.idle();
  assert.equal(asked.length, 0);
  want = sha(PROGRAM);
  assert.equal((await voice.status()).on, true);
  assert.equal((await voice.greeting(HELLO)).engine, true);
  await voice.idle();
  assert.equal(asked.length, 1);
  // the program is swapped for another: off again, for the window and for what was already waiting to be made
  fs.writeFileSync(exe, 'another program, a little longer');
  assert.deepEqual(await voice.greeting({ ...HELLO, text: 'Buenos días, Dani' }), NONE);
  assert.equal((await voice.status()).on, false);
  assert.equal((await voice.status()).id, sha('another program, a little longer'));
  fs.writeFileSync(exe, PROGRAM);
  assert.equal((await voice.greeting({ ...HELLO, text: 'Buenas tardes, Dani' })).engine, true);
  fs.writeFileSync(exe, 'swapped while the greeting waited for its turn');
  await voice.idle();
  assert.equal(asked.length, 1, 'checked again right before it would run');
  assert.equal(DEFAULT_CONFIG.ui.voiceKit, null, 'off until the person turns it on');
  assert.match(read('src/engine/api/app.mjs'), /trusted: \(\) => ctx\.config\?\.ui\?\.voiceKit \?\? null/);
  const settings = read('src/ui/views/settings/general.jsx');
  assert.match(settings, /const naturalOn = Boolean\(natural\) && ui\.voiceKit === natural\.id;/);
  assert.match(settings, /set\(\{ voiceKit: on \? natural\.id : null \}/);
});

test('a greeting is made once in the background, and the next time its clip is what the window gets', async () => {
  const { dir, asked, voice } = fakeVoice('once');
  const ask = { text: 'Seguimos con «Web de la tienda»', lang: 'es', gender: 'masculina' };
  assert.deepEqual(await voice.greeting(ask), { engine: true, wav: null, ready: [] }, 'not ready: the window uses a voice of the device');
  assert.equal(asked.length, 0, 'nothing is made while the window waits for its answer');
  await voice.idle();
  assert.equal(asked.length, 1);
  assert.deepEqual({ text: asked[0].text, lang: asked[0].lang, voice: asked[0].voice }, { text: 'Seguimos con Web de la tienda', lang: 'es', voice: 'default' }, 'what is said, without the quote marks');
  assert.equal(path.dirname(asked[0].out), dir);
  assert.match(path.basename(asked[0].out), /^[0-9a-f]{32}\.part\.wav$/, 'the kit never writes to the name the window reads');
  assert.equal(clips(dir).length, 1);
  const again = await voice.greeting(ask);
  assert.deepEqual(again.ready, [ask.text]);
  assert.ok(Buffer.from(again.wav, 'base64').equals(tone(1)));
  await voice.idle();
  assert.equal(asked.length, 1, 'never made twice');
  // another language or another voice is another clip
  assert.equal((await voice.greeting({ ...ask, lang: 'en' })).wav, null);
  await voice.idle();
  assert.equal(clips(dir).length, 2);
});

test('of the greetings that may come next, the ready ones are told and only the first missing is made', async () => {
  const { asked, voice } = fakeVoice('next');
  const next = ['Feliz martes, Dani', 'De vuelta al lío, Dani', 'Hola, Dani'];
  assert.deepEqual((await voice.greeting({ text: 'Buenos días, Dani', lang: 'es', gender: 'masculina', next })).ready, []);
  await voice.idle();
  assert.deepEqual(asked.map((a) => a.text), ['Buenos días, Dani', 'Feliz martes, Dani']);
  const second = await voice.greeting({ text: 'Feliz martes, Dani', lang: 'es', gender: 'masculina', next: ['Buenos días, Dani', 'Hola, Dani', 7, null] });
  assert.ok(second.wav);
  assert.deepEqual(second.ready, ['Feliz martes, Dani', 'Buenos días, Dani']);
  await voice.idle();
  assert.deepEqual(asked.map((a) => a.text).slice(2), ['Hola, Dani']);
  // only asking (the sample of Ajustes): what is ready is given, nothing is left to be made
  const only = await voice.greeting({ text: 'Qué tal la tarde, Dani', lang: 'es', gender: 'masculina', next: ['Buenas noches, Dani', 'Hola, Dani'], make: false });
  assert.deepEqual(only, { engine: true, wav: null, ready: ['Hola, Dani'] });
  await voice.idle();
  assert.equal(asked.length, 3);
  // the home asks about a dozen; whatever comes after that is not looked at
  const many = Array.from({ length: MAX_NEXT }, (_, i) => `Saludo de relleno ${i}`);
  const capped = await voice.greeting({ text: 'Buenos días, Dani', lang: 'es', gender: 'masculina', next: [...many, 'Hola, Dani'], make: false });
  assert.deepEqual(capped.ready, ['Buenos días, Dani']);
  assert.deepEqual((await voice.greeting({ text: 'Buenos días, Dani', lang: 'es', gender: 'masculina', next: [...many.slice(1), 'Hola, Dani'], make: false })).ready, ['Buenos días, Dani', 'Hola, Dani']);
  assert.match(read('src/ui/views/chat.jsx'), /const DRAWS = 12;/);
  assert.equal(MAX_NEXT, 12);
});

test('no kit, no voice for the choice, or something that is not a greeting: the engine has nothing and makes nothing', async () => {
  const { asked, voice } = fakeVoice('refuse');
  assert.deepEqual(await voice.greeting({ ...HELLO, gender: 'femenina' }), NONE, 'the kit has no woman\'s voice: the device\'s is used');
  assert.deepEqual(await voice.greeting({ ...HELLO, gender: 'no' }), NONE);
  assert.deepEqual(await voice.greeting({ ...HELLO, gender: '../default' }), NONE);
  assert.deepEqual(await voice.greeting({ ...HELLO, lang: 'fr' }), NONE);
  assert.deepEqual(await voice.greeting({ ...HELLO, lang: '__proto__' }), NONE);
  assert.deepEqual(await voice.greeting({ ...HELLO, text: 'x'.repeat(MAX_TEXT + 1) }), NONE);
  assert.deepEqual(await voice.greeting({ ...HELLO, text: '   ' }), NONE);
  assert.deepEqual(await voice.greeting({ ...HELLO, text: { toString: () => 'Hola' } }), NONE);
  assert.deepEqual(await voice.greeting(), NONE);
  assert.deepEqual(await createVoice({ dir: path.join(root, 'none'), trusted: () => sha(PROGRAM), detect: () => found(path.join(root, 'nothing')), delayMs: 0 }).greeting(HELLO), NONE);
  await voice.idle();
  assert.equal(asked.length, 0);
  assert.equal((await voice.greeting({ ...HELLO, text: 'Hola,\u0000\nDani\u0007' })).engine, true);
  await voice.idle();
  assert.equal(asked[0].text, 'Hola, Dani', 'control characters never reach the kit');
  assert.deepEqual((await voice.status()).voices, { femenina: false, masculina: true });
  // a woman's voice for Spanish only: English is left to the device
  const half = fakeVoice('half', { voices: ['default', 'female-es'] });
  assert.equal((await half.voice.greeting({ text: 'Hola, Dani', lang: 'es', gender: 'femenina' })).engine, true);
  assert.deepEqual(await half.voice.greeting({ text: 'Hello, Dani', lang: 'en', gender: 'femenina' }), NONE);
  await half.voice.idle();
  assert.deepEqual(half.asked.map((a) => a.voice), ['female-es']);
  assert.deepEqual((await half.voice.status()).voices, { femenina: true, masculina: true });
});

test('what the kit wrote is checked before it is kept, and a failure is not tried again in the same run', async () => {
  const bad = fakeVoice('bad', { audio: () => Buffer.from('<html>not a clip</html>'.repeat(4)) });
  await bad.voice.greeting(HELLO); await bad.voice.idle();
  assert.deepEqual(fs.readdirSync(bad.dir), [], 'nothing kept, nothing left half written');
  await bad.voice.greeting(HELLO); await bad.voice.idle();
  assert.equal(bad.asked.length, 1);
  // something far too big to be a clip is not even read
  const big = fakeVoice('big', { audio: () => Buffer.alloc(MAX_SPEECH_BYTES + 1) });
  await big.voice.greeting(HELLO); await big.voice.idle();
  assert.deepEqual(fs.readdirSync(big.dir), []);
  assert.match(read('src/engine/host/voice.mjs'), /fs\.statSync\(file\)\.size <= MAX_SPEECH_BYTES \? fs\.readFileSync\(file\) : null/);
  const broken = fakeVoice('broken', { fail: () => true });
  await broken.voice.greeting(HELLO); await broken.voice.idle();
  await broken.voice.greeting(HELLO); await broken.voice.idle();
  assert.equal(broken.asked.length, 1);
  assert.equal((await broken.voice.greeting(HELLO)).wav, null);
  // a clip damaged on disk is dropped instead of handed to the window
  const { dir, voice, asked } = fakeVoice('damaged');
  await voice.greeting(HELLO); await voice.idle();
  fs.writeFileSync(path.join(dir, clips(dir)[0]), 'damaged');
  assert.equal((await voice.greeting(HELLO)).wav, null);
  await voice.idle();
  assert.equal(asked.length, 2, 'and made again');
  assert.ok((await voice.greeting(HELLO)).wav);
});

test('a phrase asked for again while it is being made is not queued twice, even when the making fails', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const busy = fakeVoice('busy', { slow: () => gate, fail: () => true });
  await busy.voice.greeting(HELLO);
  await new Promise((r) => setTimeout(r, 60)); // the worker is inside the kit now
  assert.equal(busy.asked.length, 1);
  await busy.voice.greeting(HELLO);
  await busy.voice.greeting({ ...HELLO, text: 'Buenos días, Dani', next: ['Hola, Dani'] });
  release();
  await busy.voice.idle();
  assert.deepEqual(busy.asked.map((a) => a.text), ['Hola, Dani', 'Buenos días, Dani']);
});

test('a run of Orb makes a few phrases at most, keeps a bounded number of clips and stops when told', async () => {
  const { dir, asked, voice } = fakeVoice('bounds');
  for (let i = 0; i < MAX_PER_RUN + 3; i++) await voice.greeting({ text: `Saludo ${i}`, lang: 'es', gender: 'masculina' });
  await voice.idle();
  assert.equal(asked.length, MAX_PER_RUN);
  // older clips beyond the limit go when a new one is made; what a cut run left half written goes at the first greeting
  const old = fakeVoice('old');
  for (let i = 0; i < MAX_CLIPS + 2; i++) { const f = touch(path.join(old.dir, `${String(i).padStart(32, '0')}.wav`), tone(0.3)); const at = new Date(2026, 0, 1, 0, i); fs.utimesSync(f, at, at); }
  touch(path.join(old.dir, `${'f'.repeat(32)}.part.wav`), 'half');
  touch(path.join(old.dir, 'notes.txt'), 'not ours');
  touch(path.join(old.dir, 'someone-else.part.wav'), 'not ours either');
  await old.voice.greeting({ ...HELLO, make: false });
  assert.ok(!fs.existsSync(path.join(old.dir, `${'f'.repeat(32)}.part.wav`)), 'swept without waiting for something new to be made');
  await old.voice.greeting(HELLO);
  await old.voice.idle();
  assert.equal(clips(old.dir).length, MAX_CLIPS);
  assert.ok(!fs.existsSync(path.join(old.dir, `${'0'.repeat(32)}.wav`)), 'the one not heard for longest went first');
  assert.ok(fs.existsSync(path.join(old.dir, 'notes.txt')) && fs.existsSync(path.join(old.dir, 'someone-else.part.wav')), 'only its own files are touched');
  const stopped = fakeVoice('stopped');
  await stopped.voice.greeting(HELLO);
  stopped.voice.stop();
  await stopped.voice.idle();
  assert.equal(stopped.asked.length, 0);
  assert.equal(clips(dir).length, MAX_PER_RUN);
  // told to stop in the middle of a phrase: the process is killed and nothing half written stays
  const killed = [];
  const mid = createVoice({
    dir: path.join(root, 'clips-mid'), trusted: () => sha(PROGRAM), detect: () => found(kit('kit-mid')), delayMs: 0,
    run: (k, job, { onChild }) => new Promise((resolve, reject) => { fs.writeFileSync(job.out, 'half'); onChild({ kill: () => { killed.push(job.text); onChild(null); reject(Object.assign(new Error('failed'), { code: 'failed' })); } }); })
  });
  await mid.greeting(HELLO);
  await new Promise((r) => setTimeout(r, 60));
  mid.stop();
  await mid.idle();
  assert.deepEqual(killed, ['Hola, Dani']);
  assert.deepEqual(fs.readdirSync(path.join(root, 'clips-mid')), []);
});

test('both methods are for this PC\'s window only', () => {
  const api = appMethods({ home: root, version: '0.0.0' });
  const phone = principalOf({ device: { id: 'm1', kind: 'phone' } });
  const browser = principalOf({ device: { id: 'b1', kind: 'browser' } });
  for (const m of ['app.voiceEngine', 'voice.greeting']) {
    assert.equal(typeof api[m], 'function', m);
    assert.equal(METHODS[m], 'pc', m);
    assert.ok(!REMOTE_METHODS.has(m), m);
    assert.equal(allowed(phone, m), false, `a phone: ${m}`);
    assert.equal(allowed(browser, m), false, `a browser: ${m}`);
  }
  const bridge = read('src/ui/lib/tauri-bridge.js');
  assert.match(bridge, /voiceGreeting: \(ask\) => engine\('voice\.greeting', ask \?\? \{\}\)/);
  assert.match(read('src/engine/api/app.mjs'), /path\.join\(ctx\.userData \?\? os\.tmpdir\(\), ctx\.userData \? 'voz' : 'orb-voz'\)/, 'the clips live with the app\'s data, outside the workspace');
});

test('the ball follows the loudness of the clip: still in the pauses, full in the loud passages', () => {
  const rate = 24000;
  const samples = new Float32Array(rate); // a word, a pause, a softer word
  for (let i = 0; i < rate; i++) samples[i] = i < 8000 ? 0.5 * Math.sin(i / 8) : i < 16000 ? 0 : 0.25 * Math.sin(i / 8);
  const levels = loudness(samples, rate);
  assert.equal(levels.length, LEVEL_FPS);
  assert.ok(levels[5] > 0.9, String(levels[5]));
  assert.equal(levels[30], 0);
  assert.ok(levels[50] > 0.35 && levels[50] < 0.75, String(levels[50]));
  for (const v of levels) assert.ok(v >= 0 && v <= 1);
  assert.ok(loudness(new Float32Array(rate), rate).every((v) => v === 0), 'silence moves nothing');
  assert.equal(loudness(new Float32Array(0), rate).length, 0);
});

test('the window keeps which greetings have a clip, from what the engine last answered', () => {
  assert.deepEqual(mergeReady(['a', 'b', 'c'], ['b', 'd'], ['d']), ['a', 'c', 'd'], 'asked and not ready: forgotten; ready: remembered');
  assert.deepEqual(mergeReady(['a'], ['a'], ['a']), ['a']);
  assert.deepEqual(mergeReady(null, ['a'], ['a', 'a', 3]), ['a']);
  assert.deepEqual(mergeReady(['a', 'b', 'c'], [], ['d'], 2), ['c', 'd']);
  const voice = read('src/ui/lib/voice.js');
  assert.match(voice, /remember\(lang, gender, \[text, \.\.\.next\], answer\.engine \? answer\.ready \?\? \[\] : \[\]\)/, 'without the kit the list empties as it is asked');
  assert.match(voice, /if \(wav && await playClip\(wav, mine, \{ volume, onStart, onEnd \}\)\) return true;\n  if \(mine !== turn\) return false;\n  return speakDevice\(/, 'the natural voice first, a voice of the device otherwise');
  assert.match(voice, /const mine = \+\+turn;\n  playing\?\.stop\(\); synth\(\)\?\.cancel\(\);/, 'a new phrase silences the one before, whichever voice had it');
  assert.match(voice, /export function hush\(\) \{ turn \+= 1; playing\?\.stop\(\); synth\(\)\?\.cancel\(\); \}/);
  assert.match(voice, /if \(level > 0\) beat\(level\);/);
  assert.match(read('src/ui/views/settings/general.jsx'), /volume: Math\.min\(1, volume \+ 0\.3\), make: false \}\)/, 'trying a voice in Ajustes leaves nothing to be made');
});

test('the home keeps the first greeting drawn that the natural voice can say, never in place of what must be said', () => {
  const pick = (key, title) => ({ key, title });
  const drawn = [pick('greet.morning', 'Buenos días, Dani'), pick('greet.weekday', 'Feliz martes, Dani'), pick('greet.hello', 'Hola, Dani')];
  assert.equal(preferReady(drawn, []).key, 'greet.morning', 'no clips: chance decides');
  assert.equal(preferReady(drawn, ['Hola, Dani', 'Feliz martes, Dani']).key, 'greet.weekday');
  assert.equal(preferReady(drawn, ['Otra cosa']).key, 'greet.morning');
  assert.equal(preferReady([pick('greet.approvals.one', 'Una tarea espera tu aprobación'), ...drawn], ['Hola, Dani']).key, 'greet.approvals.one');
  assert.equal(preferReady([pick('greet.first2', 'Encantado, Dani. Soy Orbe'), ...drawn], ['Hola, Dani']).key, 'greet.first2');
  assert.equal(preferReady([], ['Hola, Dani']), null);
  const t = (texts) => (key, vars = {}) => texts[key].replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
  assert.equal(greetingTitle({ key: 'greet.weekday', weekday: 2 }, { t: t(es), locale: 'es-ES', userName: 'Dani', name: 'Orbe' }), 'Feliz martes, Dani');
  assert.equal(greetingTitle({ key: 'greet.weekday', weekday: 2 }, { t: t(en), locale: 'en-US', userName: 'Dani', name: 'Orbe' }), 'Happy Tuesday, Dani');
  assert.equal(greetingTitle({ key: 'greet.morning' }, { t: t(es), locale: 'es-ES', userName: '', name: 'Orbe' }), t(es)('chat.hello', { name: 'Orbe' }).replace(/\.$/, ''));
  const chat = read('src/ui/views/chat.jsx');
  assert.match(chat, /const \{ title, \.\.\.pick \} = preferReady\(drawn, voice === 'no' \? \[\] : readyTexts\(who\.locale, voice\)\)/);
  assert.match(chat, /const voice = fullPc\(\) && textsReady\(\) && app\.config\.ui\?\.sounds !== false \? voiceChoice\(app\.config\.ui\?\.voice\) : 'no'/, 'only where the greeting is read aloud, and in the language on screen');
  assert.match(chat, /useGreetingVoice\(title, home && !embedded && fullPc\(\), greeting\.others\)/);
  for (const texts of [es, en]) { assert.match(texts['settings.voiceNaturalHint'], /\{voices\}/); for (const k of ['settings.voiceNatural', 'settings.voiceNaturalChanged', 'settings.voiceNaturalOn', 'settings.voiceNaturalOff']) assert.ok(texts[k], k); }
});
