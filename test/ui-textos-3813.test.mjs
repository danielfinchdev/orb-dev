// First-run texts and the window's failure paths: the password and project-name rules, the first screen's suggestions,
// the tour, the dictation recorder and the notices that must not repeat.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tempHome } from './helpers.mjs';
import { trivialPassword, MIN_LENGTH } from '../src/shared/password-rule.mjs';
import { checkPassword } from '../src/domain/security/master.mjs';
import { newProjectProblem } from '../src/shared/product.mjs';
import { pathPieces } from '../src/shared/text.mjs';
import { isReservedName, isReservedInCategory } from '../src/platform/paths.mjs';
import { suggestionsFor } from '../src/ui/lib/greeting.js';
import { startRecording } from '../src/ui/lib/recorder.js';
import { failureOnce } from '../src/ui/lib/failure-once.js';

const t = tempHome();
after(() => t.cleanup());
const root = new URL('../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8');
const es = (await import('../src/shared/locales/es.mjs')).default;
const en = (await import('../src/shared/locales/en.mjs')).default;

test('trivial master passwords are refused when a password is made, others are not', () => {
  for (const p of [' '.repeat(12), 'a'.repeat(10), 'aaaaa AAAAA', 'ababababab', 'abcabcabcabc', '1234567890', '0987654321', 'abcdefghij']) {
    assert.equal(trivialPassword(p), true, JSON.stringify(p));
    assert.throws(() => checkPassword(p), (e) => e.code === 'trivial', JSON.stringify(p));
  }
  for (const p of ['una frase larga de verdad', 'Frase-Larga-2026!x', 'caballo99xy', '1357924680']) {
    assert.equal(trivialPassword(p), false, p);
    assert.equal(checkPassword(p), p);
  }
  assert.equal(MIN_LENGTH, 10);
  assert.throws(() => checkPassword('aaa'), (e) => e.code === 'short');
});

test('the window asks the same rule before it lets the password be created', () => {
  assert.match(read('src/ui/views/new-password.jsx'), /export const ready = [^\n]*!trivialPassword\(v\.next\)/);
  assert.match(read('src/ui/views/master.jsx'), /trivialPassword\(/);
});

test('the new project dialog knows every name the engine would refuse', () => {
  assert.equal(newProjectProblem('mi web'), null);
  assert.equal(newProjectProblem('   ').key, 'msg.projects.needName');
  assert.equal(newProjectProblem('..').key, 'msg.projects.badEnd');
  assert.equal(newProjectProblem('CON').key, 'msg.projects.windowsName');
  for (const name of ['.env', 'core', 'bitacora', 'mcp-servers', 'bitacoras', 'bots', 'node_modules', '$Recycle.Bin', 'System Volume Information', 'adb-tools']) {
    assert.ok(isReservedName(name) || isReservedInCategory('android', name), name);
    assert.equal(newProjectProblem(name).key, 'msg.projects.reserved', name);
  }
  const ui = read('src/ui/components/project-actions.jsx');
  assert.match(ui, /okDisabled: \(v\) => Boolean\(newProjectProblem\(v.name\)\)/);
});

test('missing and invalid fields are said in plain words', () => {
  for (const d of [es, en]) {
    assert.doesNotMatch(d['msg.api.missing'], /falta el campo|field is missing/i);
    assert.match(d['msg.api.missing'], /\{name\}/);
  }
});

test('a folder path wraps at its separators', () => {
  assert.deepEqual(pathPieces('C:\\Users\\Ana\\Documentos\\Orb'), ['C:\\', 'Users\\', 'Ana\\', 'Documentos\\', 'Orb']);
  assert.deepEqual(pathPieces('/home/ana/Orb'), ['/', 'home/', 'ana/', 'Orb']);
  assert.deepEqual(pathPieces(''), []);
});

test('an install with nothing yet is offered a beginner suggestion instead of the logbooks one', () => {
  const empty = suggestionsFor(null, { empty: true });
  assert.ok(!empty.includes('chat.suggestion4'));
  assert.ok(empty.includes('chat.suggestionStart'));
  assert.ok(suggestionsFor(null).includes('chat.suggestion4'));
  assert.ok(es['chat.suggestionStart'] && en['chat.suggestionStart']);
});

test('a suggestion leaves the message box focused with the cursor at the end', () => {
  const chat = read('src/ui/views/chat.jsx');
  assert.match(chat, /onClick=\{\(\) => onPick\(t\(s\)\)\}/);
  assert.match(chat, /<HomePills [^>]*onPick=\{suggest\}/);
  assert.match(chat, /el\.focus\(\); el\.setSelectionRange\(el\.value\.length, el\.value\.length\)/);
});

test('the tour says how long it is and points only at what is on screen', () => {
  for (const [d, minute, robot, pause] of [[es, /un minuto/i, /robot/i, /pausa/i], [en, /\bminute\b/i, /robot/i, /pause/i]]) {
    assert.doesNotMatch(d['help.replayDesc'], minute);
    assert.doesNotMatch(d['help.tour.welcome.text'], minute);
    assert.match(d['help.tour.welcome.text'], /\{total\}/);
    assert.doesNotMatch(d['help.tour.welcome.text'], robot);
    assert.doesNotMatch(d['help.tut.sidebar.l7'], /^(El|The) robot/);
    assert.doesNotMatch(d['help.tour.bar.text'], pause);
  }
});

test('first-run texts use the names of the app and no jargon', () => {
  for (const d of [es, en]) {
    for (const [k, v] of Object.entries(d)) assert.doesNotMatch(String(v), /god ?mode|modo dios/i, k);
    assert.doesNotMatch(d['appearance.skinDesc.predeterminado'], /UI 2\.0/);
  }
  assert.doesNotMatch(read('README.md'), /\*\*God mode\*\*|Orb·e coordinates/);
  assert.doesNotMatch(read('src/ui/views/settings/general.jsx'), /orbe\.saluda/);
  assert.ok(es['appearance.codeSampleText'] !== en['appearance.codeSampleText']);
});

test('the games name their canvas in the chosen language, and task events have a stable key', () => {
  assert.doesNotMatch(read('src/ui/games/breakout.jsx'), /aria-label="Ladrillos"/);
  assert.doesNotMatch(read('src/ui/games/runner.jsx'), /aria-label="Salto"/);
  assert.doesNotMatch(read('src/ui/views/tasks.jsx'), /<li key=\{i\}/);
});

test('a failing save is told once until a save works again', () => {
  const told = [];
  const once = failureOnce((e) => told.push(e));
  once.fail('a'); once.fail('b'); once.fail('c');
  assert.deepEqual(told, ['a']);
  once.ok(); once.fail('d');
  assert.deepEqual(told, ['a', 'd']);
});

const microphone = () => {
  const track = { stopped: false, stop() { this.stopped = true; } };
  return { track, getUserMedia: async () => ({ getTracks: () => [track] }) };
};

test('the microphone is released when the recorder cannot be made or started', async () => {
  for (const Recorder of [class { constructor() { throw new Error('no codec'); } }, class { start() { throw new Error('no start'); } }]) {
    const m = microphone();
    await assert.rejects(startRecording({ getUserMedia: m.getUserMedia, Recorder }), /no (codec|start)/);
    assert.equal(m.track.stopped, true);
  }
});

test('stopping never hangs: a recorder that does not answer ends in an error with the microphone free', async () => {
  const m = microphone();
  class Silent { state = 'recording'; start() {} stop() {} }
  const r = await startRecording({ getUserMedia: m.getUserMedia, Recorder: Silent, stopMs: 20 });
  await assert.rejects(r.stop(), /timed out/);
  assert.equal(m.track.stopped, true);
});

test('stopping a recorder that already stopped still answers', async () => {
  const m = microphone();
  class Stopped { state = 'inactive'; start() {} stop() { throw new Error('InvalidStateError'); } }
  class Ctx { async decodeAudioData() { return { numberOfChannels: 1, getChannelData: () => new Float32Array(16) }; } async close() {} }
  const r = await startRecording({ getUserMedia: m.getUserMedia, Recorder: Stopped, Context: Ctx });
  assert.equal(typeof await r.stop(), 'string');
  assert.equal(m.track.stopped, true);
});

test('the window says when the terminal, the check of tools or an image change fail', () => {
  const terminal = read('src/ui/components/terminal-panel.jsx');
  assert.match(terminal, /terminal-load-error/);
  assert.match(terminal, /pending\.current = launch\.command/);
  assert.doesNotMatch(read('src/ui/components/installer.jsx'), /call\('installer\.check'\)\.catch\(\(\) => \[\]\)/);
  assert.doesNotMatch(read('src/ui/views/agents.jsx'), /call\('installer\.check', [^)]*\)\.catch\(\(\) => \[\]\)/);
  assert.match(read('src/ui/components/image-viewer.jsx'), /image-error/);
});

test('the agents are told that Orb runs the command that needs a secret', () => {
  const rules = read('src/domain/rules/defaults.mjs');
  assert.doesNotMatch(rules, /pídela con orb_request_secret/);
  assert.match(rules, /ejecútalo con orb_request_secret/);
});
