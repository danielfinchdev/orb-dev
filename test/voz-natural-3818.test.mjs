// The voice of the home greeting: Piper's Spanish voice, run by a separate local program. The kit is only looked for;
// it is run only for the exact kit the person turned on (every file of it, checked again before each phrase); a phrase
// is made on demand, once, one at a time; and when the voice cannot speak there is silence, never another voice.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectVoice, kitDirs, kitFiles, kitId, createVoice, runSpeak, speakArgs, speakEnv, safeText, argvText, pathArg,
  RUNNER, MAX_TEXT, MAX_CLIPS, MAX_PER_RUN, RUN_TIMEOUT_MS
} from '../src/engine/host/voice.mjs';
import { encodeWav, speechWav, MAX_SPEECH_BYTES } from '../src/shared/wav.mjs';
import { appMethods } from '../src/engine/api/app.mjs';
import { METHODS, REMOTE_METHODS, principalOf, allowed } from '../src/domain/security/permissions.mjs';
import { DEFAULT_CONFIG } from '../src/platform/config-file.mjs';
// Orb's guard reads Windows paths; Linux is not supported yet.
const WIN_ONLY = { skip: process.platform !== 'win32' && "Orb's guard reads Windows paths; Linux is not supported yet" };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-voz-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const touch = (file, data = '') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); return file; };
const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
// One second of a 220 Hz tone at 22.05 kHz: what the program writes, in small.
const tone = (seconds = 1, rate = 22050) => Buffer.from(encodeWav(Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => 0.4 * Math.sin((i / rate) * 2 * Math.PI * 220)), rate));
const tick = () => new Promise((resolve) => { setImmediate(resolve); });

let n = 0;
function kitDir({ dll = true } = {}) {
  const dir = path.join(root, `kit${++n}`);
  touch(path.join(dir, 'bin', `${RUNNER}.exe`), 'the program');
  if (dll) touch(path.join(dir, 'bin', 'onnxruntime.dll'), 'the library');
  touch(path.join(dir, 'voice', 'model.onnx'), 'the model');
  touch(path.join(dir, 'voice', 'tokens.txt'), 'the tokens');
  touch(path.join(dir, 'voice', 'espeak-ng-data', 'es_dict'), 'the dictionary');
  return dir;
}
const found = (dir) => detectVoice({ platform: 'win32', env: { ORB_VOICE_DIR: dir, LOCALAPPDATA: path.join(root, 'no-local') }, home: path.join(root, 'no-home') });

// A voice over a fake kit and a fake program: `ran` has every call. By default the program writes a good clip.
function fakeVoice({ trusted, run, dir = kitDir() } = {}) {
  const kit = found(dir);
  const ran = [];
  const clips = path.join(root, `clips${++n}`);
  let want = trusted;
  const voice = createVoice({
    dir: clips,
    trusted: () => want,
    detect: () => found(dir),
    codePage: async () => 1252,
    run: run ?? (async (k, ask, hooks) => { ran.push({ kit: k, ...ask }); hooks?.onChild?.(null); fs.writeFileSync(ask.out, tone()); })
  });
  return { dir, kit, voice, ran, clips, trust: (id) => { want = id; } };
}
const HELLO = { text: 'Buenos días, Dani', lang: 'es' };
const NONE = { engine: false, wav: null };

test('the kit is looked for in fixed folders only, and it takes the program, the model, the tokens and the dictionary', WIN_ONLY, () => {
  assert.deepEqual(kitDirs({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local', ORB_VOICE_DIR: 'relative\\folder' }, home: 'C:\\Users\\a' }), [path.join('C:\\Users\\a\\AppData\\Local', 'orb-voz')], 'a relative folder is not a place to look');
  assert.equal(found(path.join(root, 'nothing')).found, false);
  const dir = kitDir();
  const kit = found(dir);
  assert.equal(kit.found, true);
  assert.equal(kit.exe, path.join(dir, 'bin', `${RUNNER}.exe`));
  assert.equal(kit.model, path.join(dir, 'voice', 'model.onnx'));
  for (const gone of [path.join('bin', `${RUNNER}.exe`), path.join('voice', 'model.onnx'), path.join('voice', 'tokens.txt'), path.join('voice', 'espeak-ng-data')]) {
    const broken = kitDir();
    fs.rmSync(path.join(broken, gone), { recursive: true });
    assert.equal(found(broken).found, false, `without ${gone}`);
  }
  assert.equal(detectVoice({ platform: 'linux', env: { ORB_VOICE_DIR: dir }, home: path.join(root, 'no-home') }).found, false, 'the program has no .exe off Windows');
  assert.equal(DEFAULT_CONFIG.ui.voiceKit, null, 'off until the person turns it on');
});

test('the kit id covers every file of bin, the model and the tokens: one SHA-256', async () => {
  const dir = kitDir();
  const id = await kitId(found(dir));
  assert.match(id, /^[0-9a-f]{64}$/);
  assert.equal(await kitId(found(dir)), id, 'the same kit, the same id');
  assert.deepEqual((await kitFiles(found(dir))).map((f) => f.rel), ['bin/onnxruntime.dll', `bin/${RUNNER}.exe`, 'voice/espeak-ng-data/es_dict', 'voice/model.onnx', 'voice/tokens.txt']);
  const changes = {
    'the program': () => fs.writeFileSync(path.join(dir, 'bin', `${RUNNER}.exe`), 'another program'),
    'a library': () => fs.writeFileSync(path.join(dir, 'bin', 'onnxruntime.dll'), 'another library'),
    'a library planted in bin': () => touch(path.join(dir, 'bin', 'version.dll'), 'planted'),
    'a file planted deep in bin': () => touch(path.join(dir, 'bin', 'x', 'y', 'z.dll'), 'planted'),
    'the model': () => fs.writeFileSync(path.join(dir, 'voice', 'model.onnx'), 'another model'),
    'the dictionary': () => fs.writeFileSync(path.join(dir, 'voice', 'espeak-ng-data', 'es_dict'), 'another dictionary'),
    'a file planted in the dictionary folder': () => touch(path.join(dir, 'voice', 'espeak-ng-data', 'sub', 'extra'), 'planted'),
    'the tokens': () => fs.writeFileSync(path.join(dir, 'voice', 'tokens.txt'), 'another tokens')
  };
  const seen = new Set([id]);
  for (const [what, change] of Object.entries(changes)) {
    change();
    const now = await kitId(found(dir));
    assert.ok(now && !seen.has(now), `${what} changes the id`);
    seen.add(now);
  }
  // the same bytes under another name are another kit
  const renamed = kitDir();
  fs.renameSync(path.join(renamed, 'bin', 'onnxruntime.dll'), path.join(renamed, 'bin', 'other.dll'));
  assert.notEqual(await kitId(found(renamed)), id);
  assert.equal(await kitId({ found: false }), null);
});

test('a link or a junction inside bin is refused: the kit has no id', async () => {
  const dir = kitDir();
  const outside = touch(path.join(root, 'outside', 'evil.dll'), 'evil');
  const link = path.join(dir, 'bin', 'evil.dll');
  try { fs.symlinkSync(outside, link, 'file'); } catch { /* no right to make links here: the junction below still checks */ }
  if (fs.existsSync(link)) assert.equal(await kitId(found(dir)), null, 'a symbolic link');
  const dir2 = kitDir();
  fs.symlinkSync(path.dirname(outside), path.join(dir2, 'bin', 'folder'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(await kitId(found(dir2)), null, 'a junction or a linked folder');
  const dir3 = kitDir();
  fs.rmSync(path.join(dir3, 'voice', 'tokens.txt'));
  fs.symlinkSync(touch(path.join(root, 'outside', 'tokens.txt'), 'tokens'), path.join(dir3, 'voice', 'tokens.txt'), 'file');
  assert.equal(await kitId(found(dir3)), null, 'a linked tokens file');
  // the folders themselves and anything inside the dictionary
  const dir4 = kitDir();
  fs.symlinkSync(path.dirname(outside), path.join(dir4, 'voice', 'espeak-ng-data', 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(await kitId(found(dir4)), null, 'a junction inside the dictionary');
  const dir5 = kitDir();
  const real = path.join(root, 'moved-bin'); fs.renameSync(path.join(dir5, 'bin'), real);
  fs.symlinkSync(real, path.join(dir5, 'bin'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(await kitId(found(dir5)), null, 'bin itself is a junction');
  const dir6 = kitDir();
  const realVoice = path.join(root, 'moved-voice'); fs.renameSync(path.join(dir6, 'voice'), realVoice);
  fs.symlinkSync(realVoice, path.join(dir6, 'voice'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(await kitId(found(dir6)), null, 'voice itself is a junction');
  const realKit = kitDir();
  const linkKit = path.join(root, `linked-kit${++n}`);
  fs.symlinkSync(realKit, linkKit, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(await kitId(found(linkKit)), null, 'the kit folder itself is a junction');
});

test('a kit has caps on entries and bytes, and the real kit is within them', async () => {
  const many = kitDir();
  for (let i = 0; i < 2001; i++) fs.writeFileSync(path.join(many, 'voice', 'espeak-ng-data', `f${i}`), '');
  assert.equal(await kitId(found(many)), null, 'too many entries');
  const big = kitDir();
  fs.truncateSync(path.join(big, 'voice', 'model.onnx'), 301 * 1024 * 1024);
  assert.equal(await kitId(found(big)), null, 'too heavy');
  const real = process.env.ORB_VOICE_TEST_KIT ?? ''; // a real kit, only where someone has one at hand
  if (process.platform === 'win32' && fs.existsSync(real)) assert.match(await kitId(found(real)) ?? '', /^[0-9a-f]{64}$/, 'the real kit');
});

test('the program is never started unless the person turned on this exact kit', async () => {
  const { voice, ran, dir, kit, trust } = fakeVoice({ trusted: null });
  const id = await kitId(kit);
  assert.deepEqual(await voice.status(), { found: true, id, on: false, langs: ['es'] });
  assert.deepEqual(await voice.greeting(HELLO), NONE, 'found but not turned on: nothing is made');
  for (const bad of ['', 'yes', true, 'a'.repeat(64), id.toUpperCase(), `${id} `]) { trust(bad); assert.deepEqual(await voice.greeting(HELLO), NONE, String(bad)); }
  assert.equal(ran.length, 0);
  trust(id);
  assert.equal((await voice.status()).on, true);
  assert.equal((await voice.greeting(HELLO)).engine, true);
  assert.equal(ran.length, 1);
  // any file changed since: off again, and nothing runs
  const files = {
    'the program': [path.join(dir, 'bin', `${RUNNER}.exe`), 'another program'],
    'a library': [path.join(dir, 'bin', 'onnxruntime.dll'), 'another library'],
    'a library that was not there': [path.join(dir, 'bin', 'planted.dll'), 'planted'],
    'the model': [path.join(dir, 'voice', 'model.onnx'), 'another model'],
    'the tokens': [path.join(dir, 'voice', 'tokens.txt'), 'another tokens']
  };
  for (const [what, [file, data]] of Object.entries(files)) {
    const before = fs.existsSync(file) ? fs.readFileSync(file) : null;
    fs.writeFileSync(file, data);
    assert.deepEqual(await voice.greeting({ ...HELLO, text: `Hola ${what}` }), NONE, what);
    assert.equal((await voice.status()).on, false, what);
    if (before) fs.writeFileSync(file, before); else fs.rmSync(file);
  }
  assert.equal(ran.length, 1, 'none of those ran the program');
  assert.equal((await voice.status()).on, true, 'put back, it is the same kit');
});

test('the kit is read again right before a run, not taken from an earlier answer', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const ran = [];
  const { voice, dir, kit, trust } = fakeVoice({
    trusted: null,
    run: async (k, ask) => { ran.push(ask.text); if (ran.length === 1) await gate; fs.writeFileSync(ask.out, tone()); }
  });
  trust(await kitId(kit));
  const first = voice.greeting({ ...HELLO, text: 'Buenos días' });
  while (!ran.length) await tick();
  const second = voice.greeting({ ...HELLO, text: 'Buenas tardes' });
  await new Promise((r) => setTimeout(r, 50));
  // swapped while the second phrase waits for its turn
  touch(path.join(dir, 'bin', 'planted.dll'), 'planted');
  release();
  assert.ok((await first).wav);
  assert.equal((await second).wav, null, 'it did not run');
  assert.deepEqual(ran, ['Buenos días']);
});

test('the code page is asked before the kit is read: a change while waiting for it stops the run', async () => {
  const dirs = kitDir();
  const ran = [];
  const kit = found(dirs);
  const voice = createVoice({ dir: path.join(root, `clips${++n}`), trusted: () => id0, detect: () => found(dirs), codePage: async () => { touch(path.join(dirs, 'bin', 'planted.dll'), 'planted'); return 1252; }, run: async (k, ask) => { ran.push(ask.text); fs.writeFileSync(ask.out, tone()); } });
  const id0 = await kitId(kit);
  assert.deepEqual(await voice.greeting(HELLO), { engine: true, wav: null });
  assert.equal(ran.length, 0);
});

test('a voice that was never turned on reads and hashes nothing, and Settings reads the kit without blocking', async () => {
  let looked = 0;
  const dir = kitDir();
  const voice = createVoice({ dir: path.join(root, `clips${++n}`), trusted: () => null, detect: () => { looked += 1; return found(dir); } });
  assert.deepEqual(await voice.greeting(HELLO), NONE);
  assert.equal(looked, 0, 'the kit is not even looked at');
  assert.equal((await voice.status()).found, true, 'Settings does need the id to turn it on');
  assert.match(read('src/engine/host/voice.mjs'), /fs\.promises/, 'the walk is asynchronous');
});

test('what is said never starts with a dash and cannot become an option', () => {
  assert.equal(safeText('--help'), 'help');
  assert.equal(safeText('  - -- --vits-model=x'), 'vits-model x');
  assert.equal(safeText('—raya y «comillas» "dobles"'), 'raya y comillas dobles');
  assert.equal(safeText('Hola 😀 世界, Dani'), 'Hola , Dani'.replace(' ,', ','));
  assert.equal(safeText('a\u0000b\n\tc'), 'a b c');
  const kit = found(kitDir());
  for (const text of ['--output-filename=C:\\x.wav', '-h', '---', ' --sid=3 hola']) {
    const args = speakArgs(kit, text, 'out.wav', { platform: 'linux' });
    assert.doesNotMatch(args.at(-1), /^-/, text);
  }
  assert.equal(speakArgs(kit, '---', 'out.wav', { platform: 'linux' }).at(-1), '', 'nothing left to say');
});

test('the program is started with fixed arguments, the text last, in the kit\'s folder', () => {
  const kit = found(kitDir());
  assert.deepEqual(speakArgs(kit, 'Hola, Dani', 'C:\\clips\\a.part.wav', { platform: 'linux' }), [
    `--vits-model=${path.join('..', 'voice', 'model.onnx')}`, `--vits-tokens=${path.join('..', 'voice', 'tokens.txt')}`, `--vits-data-dir=${path.join('..', 'voice', 'espeak-ng-data')}`, '--num-threads=2', '--sid=1',
    '--vits-noise-scale=0.5', '--vits-noise-scale-w=0.333', '--output-filename=C:\\clips\\a.part.wav', 'Hola, Dani'
  ]);
  const src = read('src/engine/host/voice.mjs');
  assert.match(src, /spawnFn\(kit\.exe, args, \{ cwd: kit\.bin, windowsHide: true, stdio: \['ignore', 'ignore', 'pipe'\], env: speakEnv\(/, 'started directly, no shell, in its own folder');
  assert.match(src, /PRIORITY_BELOW_NORMAL/);
  assert.match(src, /const page = await codePage\(\);\n\s+const id = await kitId\(kit\);\n\s+if \(stopped \|\| !isTrusted\(id\)\) throw failure\(stopped \? 'stopped' : 'notTrusted'\);\n\s+await run\(/, 'the code page first; nothing awaited between the check and the start');
  assert.doesNotMatch(src, /shell:|[^.]\bexec\(|execSync|ctx\.config|fetch\(|https?:/, 'no shell, no path from the settings, no network');
});

test('the program is given none of Orb\'s own variables', () => {
  const env = { SystemRoot: 'C:\\Windows', windir: 'C:\\Windows', TEMP: 'C:\\t', TMP: 'C:\\t', PATH: 'C:\\evil', ORB_TOKEN: 'secret', ANTHROPIC_API_KEY: 'secret', HOME: 'x' };
  assert.deepEqual(speakEnv({ platform: 'win32', env }), { SystemRoot: 'C:\\Windows', windir: 'C:\\Windows', TEMP: 'C:\\t', TMP: 'C:\\t' });
  assert.deepEqual(Object.keys(speakEnv({ platform: 'linux', env, bin: '/kit/bin' })).sort(), ['LD_LIBRARY_PATH', 'PATH']);
});

// What a program with a plain main receives on Windows with code page 1252: the argument converted to the ANSI page.
const CP1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008DŽ\u008F\u0090‘’“”•–—˜™š›œ\u009DžŸ';
const ansiCarrier = (p) => [...Buffer.from(p, 'utf8')].map((b) => (b < 0x80 || b >= 0xa0 ? String.fromCharCode(b) : CP1252[b - 0x80])).join('');
const ansi = (text) => Buffer.from([...text].map((ch) => { const at = CP1252.indexOf(ch); return at >= 0 ? 0x80 + at : ch.charCodeAt(0); }));
test('accents reach a plain main as UTF-8 on Windows, whatever the letter', () => {
  const spanish = 'ÁÉÍÓÚÑÜáéíóúñü ¿Qué tal? ¡Buenos días, Ángel!';
  const arg = argvText(spanish, { platform: 'win32', codePage: 1252 });
  assert.equal(ansi(arg).toString('utf8'), spanish);
  for (const ch of 'ÁÍÑ¿¡ü') assert.equal(ansi(argvText(ch, { platform: 'win32', codePage: 1252 })).toString('utf8'), ch, ch);
  assert.equal(argvText('Hola, Dani', { platform: 'win32', codePage: 1252 }), 'Hola, Dani', 'plain text is untouched');
  // where the page is another or unknown nothing is carried: the letters are simplified, never spoken as garbage
  for (const page of [null, 932, 65001]) assert.equal(argvText('¿Qué tal, Ñandú? ¡Pingüino!', { platform: 'win32', codePage: page }), 'Que tal, Nandu? Pinguino!');
  assert.equal(argvText('¿Qué tal?', { platform: 'linux' }), '¿Qué tal?', 'elsewhere it is UTF-8 already');
  assert.equal(argvText('😀', { platform: 'win32', codePage: 1252 }), '');
  assert.equal(argvText('¡¿ -Ñandú', { platform: 'win32', codePage: null }), 'Nandu', 'no leading space or dash is left after simplifying');
  assert.doesNotMatch(argvText('¿ - -Ñ --x', { platform: 'win32', codePage: 932 }), /^[\s-]/);
});

test('the kit\'s files are relative to its folder and the clip\'s path survives an accent in the profile', WIN_ONLY, () => {
  const kit = { bin: 'C:\\Users\\Iñaki\\AppData\\Local\\orb-voz\\bin' };
  const clip = 'C:\\Users\\Iñaki\\AppData\\Local\\orb-voz\\clips\\a.part.wav';
  assert.equal(pathArg('C:\\plain\\a.wav', { platform: 'win32', cwd: kit.bin, codePage: 1252 }), 'C:\\plain\\a.wav');
  assert.equal(pathArg('C:\\plain\\ñ.wav', { platform: 'win32', cwd: 'C:\\plain\\bin', codePage: 1252 }), 'C:\\plain\\\u00c3\u00b1.wav', 'carried when it cannot be relative');
  assert.equal(pathArg(clip, { platform: 'win32', cwd: kit.bin, codePage: 1252 }), '..\\clips\\a.part.wav', 'relative when plain');
  assert.equal(pathArg(clip.replace('clips', 'cañón'), { platform: 'win32', cwd: kit.bin, codePage: 1252 }), ansiCarrier(clip.replace('clips', 'cañón')));
  assert.equal(pathArg(clip.replace('clips', 'cañón'), { platform: 'win32', cwd: kit.bin, codePage: 850 }), null, 'another code page: it is not run');
  assert.equal(pathArg(clip, { platform: 'linux', cwd: kit.bin }), clip);
  const full = found(kitDir());
  const args = speakArgs({ ...full, bin: 'C:\\Users\\Iñaki\\k\\bin', model: 'C:\\Users\\Iñaki\\k\\voice\\model.onnx', tokens: 'C:\\Users\\Iñaki\\k\\voice\\tokens.txt', data: 'C:\\Users\\Iñaki\\k\\voice\\espeak-ng-data' }, 'Hola', 'C:\\Users\\Iñaki\\k\\clips\\a.wav', { platform: 'win32', codePage: 1252 });
  assert.deepEqual(args.slice(0, 3), ['--vits-model=..\\voice\\model.onnx', '--vits-tokens=..\\voice\\tokens.txt', '--vits-data-dir=..\\voice\\espeak-ng-data']);
  assert.equal(args[7], '--output-filename=..\\clips\\a.wav');
});

test('a run that takes too long is killed, and one that cannot start or ends badly is a failure', async () => {
  const kit = found(kitDir());
  const out = path.join(root, 'x.part.wav');
  const child = Object.assign(new EventEmitter(), { pid: 0, stderr: new EventEmitter(), killed: false, kill() { this.killed = true; } });
  const seen = [];
  await assert.rejects(runSpeak(kit, { text: 'Hola', out }, { timeoutMs: 20, spawnFn: () => child, onChild: (c) => seen.push(c) }), (e) => e.code === 'timeout');
  assert.equal(child.killed, true, 'the process is killed');
  assert.equal(seen.at(-1), null);
  assert.equal(RUN_TIMEOUT_MS, 15000);
  await assert.rejects(runSpeak(kit, { text: '---', out }, { spawnFn: () => { throw new Error('must not start'); } }), (e) => e.code === 'empty');
  await assert.rejects(runSpeak(kit, { text: 'Hola', out }, { spawnFn: () => { throw new Error('no'); } }), (e) => e.code === 'failed');
  // a real program that knows none of the arguments and ends with an error (node itself)
  const spawned = [];
  await assert.rejects(runSpeak({ ...kit, exe: process.execPath }, { text: 'Hola', out }, { timeoutMs: 20000, onChild: (c) => spawned.push(c) }), (e) => e.code === 'failed');
  assert.ok(spawned[0]?.pid > 0 && spawned.at(-1) === null);
  assert.ok(!fs.existsSync(out));
});

test('a clip is PCM, mono, 16 bit, whole and as long as a phrase', () => {
  assert.deepEqual(speechWav(tone(1)), { rate: 22050, seconds: 1 });
  assert.equal(speechWav(tone(0.05)), null, 'too short');
  assert.equal(speechWav(tone(31)), null, 'too long');
  assert.equal(speechWav(Buffer.from('RIFF....WAVEjunk')), null);
  assert.equal(speechWav(Buffer.alloc(MAX_SPEECH_BYTES + 1)), null);
  const cut = tone(1); assert.equal(speechWav(cut.subarray(0, cut.length - 100)), null, 'data cut short');
});

test('a phrase is made on demand and kept: the second time is the clip', async () => {
  const { voice, ran, clips, kit, trust } = fakeVoice({ trusted: null });
  const id = await kitId(kit);
  trust(id);
  const a = await voice.greeting(HELLO);
  assert.equal(a.engine, true);
  assert.ok(speechWav(Buffer.from(a.wav, 'base64')), 'a real clip, base64');
  assert.equal(ran.length, 1);
  assert.deepEqual(ran[0].out.replace(/[0-9a-f]{32}/, 'X'), path.join(clips, 'X.part.wav'));
  assert.equal(ran[0].text, 'Buenos días, Dani');
  assert.equal(ran[0].codePage, 1252);
  assert.deepEqual(await voice.greeting(HELLO), a);
  assert.equal(ran.length, 1, 'kept, not made again');
  assert.deepEqual(fs.readdirSync(clips).filter((f) => f.includes('.part')), [], 'nothing half written is left');
  // the clip belongs to the kit: another kit with the same phrase does not use it
  trust(null);
  const otherDir = kitDir();
  fs.writeFileSync(path.join(otherDir, 'voice', 'model.onnx'), 'a different model');
  const other = fakeVoice({ trusted: null, dir: otherDir });
  other.trust(await kitId(other.kit));
  fs.cpSync(clips, other.clips, { recursive: true });
  assert.equal((await other.voice.greeting(HELLO)).wav !== null, true);
  assert.equal(other.ran.length, 1, 'made again for the other kit');
});

test('the same phrase asked twice while it is being made is one run, and only one run happens at a time', async () => {
  let active = 0;
  let most = 0;
  const ran = [];
  const { voice, kit, trust } = fakeVoice({
    trusted: null,
    run: async (k, ask) => { ran.push(ask.text); active += 1; most = Math.max(most, active); await new Promise((r) => setTimeout(r, 25)); fs.writeFileSync(ask.out, tone()); active -= 1; }
  });
  trust(await kitId(kit));
  const [a, b, c, d] = await Promise.all([voice.greeting(HELLO), voice.greeting(HELLO), voice.greeting({ ...HELLO, text: 'Buenas tardes' }), voice.greeting({ ...HELLO, text: 'Buenas noches' })]);
  assert.deepEqual(a, b);
  assert.ok(a.wav && c.wav && d.wav);
  assert.equal(ran.length, 3, 'three phrases, three runs');
  assert.equal(most, 1, 'one at a time');
});

test('what the program wrote is checked, and a failed phrase is not tried again in the same run', async () => {
  for (const bad of [Buffer.from('not audio'), tone(0.05), Buffer.alloc(0)]) {
    let calls = 0;
    const { voice, clips, kit, trust } = fakeVoice({ trusted: null, run: async (k, ask) => { calls += 1; fs.writeFileSync(ask.out, bad); } });
    trust(await kitId(kit));
    assert.deepEqual(await voice.greeting(HELLO), { engine: true, wav: null });
    assert.deepEqual(await voice.greeting(HELLO), { engine: true, wav: null });
    assert.equal(calls, 1, 'not retried');
    assert.deepEqual(fs.readdirSync(clips), [], 'nothing is kept');
  }
  let calls = 0;
  const { voice, kit, trust } = fakeVoice({ trusted: null, run: async () => { calls += 1; throw Object.assign(new Error('timeout'), { code: 'timeout' }); } });
  trust(await kitId(kit));
  assert.deepEqual(await voice.greeting(HELLO), { engine: true, wav: null });
  assert.deepEqual(await voice.greeting(HELLO), { engine: true, wav: null });
  assert.equal(calls, 1);
  // a kept clip that is no clip is thrown away and made again
  const kept = fakeVoice({ trusted: null });
  kept.trust(await kitId(kept.kit));
  const first = await kept.voice.greeting(HELLO);
  const file = path.join(kept.clips, fs.readdirSync(kept.clips)[0]);
  fs.writeFileSync(file, 'damaged');
  assert.deepEqual(await kept.voice.greeting(HELLO), first);
  assert.equal(kept.ran.length, 2);
});

test('only Spanish, and only a short phrase: anything else is silent and makes nothing', async () => {
  const { voice, ran, kit, trust } = fakeVoice({ trusted: null });
  trust(await kitId(kit));
  for (const lang of ['en', 'fr', undefined, 'es-ES', 'ES']) assert.deepEqual(await voice.greeting({ text: 'Hello, Dani', lang }), NONE, String(lang));
  for (const text of ['', '   ', '---', '😀', 7, null, undefined, {}, 'a'.repeat(MAX_TEXT + 1)]) assert.deepEqual(await voice.greeting({ text, lang: 'es' }), NONE, String(text));
  assert.deepEqual(await voice.greeting(), NONE);
  assert.equal(ran.length, 0);
  assert.deepEqual(await createVoice({ dir: path.join(root, 'none'), trusted: () => 'a'.repeat(64), detect: () => detectVoice({ env: { ORB_VOICE_DIR: path.join(root, 'nowhere') }, home: path.join(root, 'no-home') }) }).greeting(HELLO), NONE, 'no kit');
});

test('a run of Orb makes a bounded number of phrases and keeps a bounded number of clips', async () => {
  const { voice, ran, clips, kit, trust } = fakeVoice({ trusted: null });
  trust(await kitId(kit));
  fs.mkdirSync(clips, { recursive: true });
  const old = Array.from({ length: MAX_CLIPS + 5 }, (_, i) => path.join(clips, `${String(i).padStart(32, '0')}.wav`));
  old.forEach((f, i) => { fs.writeFileSync(f, tone()); const at = new Date(2020, 0, 1 + i); fs.utimesSync(f, at, at); });
  fs.writeFileSync(path.join(clips, `${'f'.repeat(32)}.part.wav`), 'half');
  await voice.greeting(HELLO);
  const names = fs.readdirSync(clips);
  assert.ok(names.filter((x) => /^[0-9a-f]{32}\.wav$/.test(x)).length <= MAX_CLIPS, 'the oldest go first');
  assert.ok(!names.some((x) => x.endsWith('.part.wav')), 'a half-written file of an earlier run is swept');
  assert.ok(fs.existsSync(old.at(-1)), 'the newest stay');
  assert.ok(!fs.existsSync(old[0]));
  for (let i = 0; i < MAX_PER_RUN + 3; i++) await voice.greeting({ ...HELLO, text: `Frase número ${i}` });
  assert.ok(ran.length <= MAX_PER_RUN, `${ran.length} runs`);
});

test('stop() cuts the phrase in the making and nothing more is made', async () => {
  let release;
  const hold = new Promise((resolve) => { release = resolve; });
  const child = Object.assign(new EventEmitter(), { killed: false, kill() { this.killed = true; release(); } });
  const { voice, ran, kit, trust } = fakeVoice({ trusted: null, run: async (k, ask, hooks) => { ran.push(ask.text); hooks.onChild(child); await hold; throw new Error('cut'); } });
  trust(await kitId(kit));
  const pending = voice.greeting(HELLO);
  while (!ran.length) await tick();
  voice.stop();
  assert.equal(child.killed, true);
  assert.deepEqual(await pending, { engine: true, wav: null });
  assert.deepEqual(await voice.greeting({ ...HELLO, text: 'Otra' }), NONE);
});

test('both methods are for this PC\'s window only, and the clips live outside the workspace', () => {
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
  assert.match(read('src/ui/lib/tauri-bridge.js'), /voiceGreeting: \(ask\) => engine\('voice\.greeting', ask \?\? \{\}\)/);
  const app = read('src/engine/api/app.mjs');
  assert.match(app, /path\.join\(ctx\.userData \?\? os\.tmpdir\(\), ctx\.userData \? 'voz' : 'orb-voz'\)/);
  assert.match(app, /trusted: \(\) => ctx\.config\?\.ui\?\.voiceKit \?\? null/, 'the kit it may run is the one in the settings');
  assert.match(app, /export const stopGreetingVoice = \(\) => \{ try \{ voice\?\.stop\(\)/);
  assert.match(read('src/engine/api/index.mjs'), /shutdown\(\) \{[^\n]*stopGreetingVoice\(\)/, 'closing Orb stops the voice');
  assert.match(app, /'voice\.greeting': \(\{ text, lang \} = \{\}\) => greetingVoice\(\)\.greeting\(\{ text, lang \}\)/);
});
