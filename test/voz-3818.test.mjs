// The home greeting voice, window side: what is said, when (once per opening), the single switch in Ajustes, the one
// retry, and that no voice of the device is used anywhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spokenText, dayStamp, readToday, loudness, LEVEL_FPS } from '../src/shared/voice.mjs';
import * as shared from '../src/shared/voice.mjs';
import { DEFAULT_CONFIG, configFrom } from '../src/platform/config-file.mjs';
import es from '../src/shared/locales/es.mjs';
import en from '../src/shared/locales/en.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const sources = (dir) => fs.readdirSync(path.join(ROOT, dir), { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && /\.(jsx?|mjs)$/.test(e.name)).map((e) => path.join(e.parentPath ?? e.path, e.name));

test('what is said has no quote marks, and it is said once per opening', () => {
  assert.equal(spokenText('Seguimos con «Web de la tienda»'), 'Seguimos con Web de la tienda');
  assert.equal(spokenText('  Back to “orb-bots”  '), 'Back to orb-bots');
  const monday = new Date(2026, 11, 7, 9);
  assert.ok(readToday(dayStamp(monday), new Date(2026, 11, 7, 23, 59)));
  assert.ok(!readToday(dayStamp(monday), new Date(2026, 11, 8, 0, 1)));
  assert.ok(!readToday(null, monday));
  const voice = read('src/ui/lib/voice.js');
  assert.match(voice, /readToday\(sessionStorage\.getItem\(KEY\), now\)/, 'kept for the life of the window, not across openings');
  assert.doesNotMatch(voice, /localStorage\.(get|set)Item\(KEY\b/);
});

test('the ball follows the loudness of the clip: still in the pauses, full in the loud passages', () => {
  const rate = 22050;
  const samples = Float32Array.from({ length: rate }, (_, i) => (i < rate / 2 ? 0 : 0.5 * Math.sin(i / 7)));
  const levels = loudness(samples, rate);
  assert.equal(levels.length, LEVEL_FPS);
  assert.equal(levels[5], 0);
  assert.ok(levels[50] > 0.9);
});

test('the voices of the device and the gender choice are gone from the shared helpers', () => {
  assert.deepEqual(Object.keys(shared).sort(), ['LEVEL_FPS', 'dayStamp', 'loudness', 'readToday', 'spokenText']);
});

test('no voice of the device is used anywhere in the window', () => {
  for (const file of sources('src/ui')) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /speechSynthesis|SpeechSynthesisUtterance|getVoices\(/, file);
  }
  const voice = read('src/ui/lib/voice.js');
  for (const gone of ['pickVoice', 'voiceGender', 'canSpeak', 'readyTexts', 'mergeReady', 'wordBeats', 'phraseBeats', 'voiceChoice', 'VOICE_CHOICES', 'preferReady', 'gender']) {
    for (const file of [...sources('src/ui'), ...sources('src/shared'), ...sources('src/engine')]) assert.ok(!new RegExp(`\\b${gone}\\b`).test(fs.readFileSync(file, 'utf8')), `${gone} in ${file}`);
  }
  assert.match(voice, /if \(!say \|\| langOf\(locale\) !== 'es'\) return false/, 'only Spanish');
  assert.match(voice, /if \(!wav \|\| mine !== turn \|\| !current\(\)\) return false/, 'a clip that arrives late never sounds');
  assert.match(voice, /ctx\.state !== 'running' \|\| mine !== turn \|\| !current\(\)\) return false/, 'nor one that was decoded late');
  assert.match(voice, /const CLIP_WAIT = 12000/);
  assert.match(voice, /export function hush\(\) \{ turn \+= 1; playing\?\.stop\(\); \}/);
  assert.match(read('src/ui/lib/greeting.js'), /^(?![\s\S]*preferReady)/);
});

test('the home reads one greeting, on the PC window only, with the voice on, sounds on and a Spanish interface', () => {
  const chat = read('src/ui/views/chat.jsx');
  assert.match(chat, /const speaking = useGreetingVoice\(title, home && !embedded && fullPc\(\)\)/);
  assert.match(chat, /s\.app\?\.config\?\.ui\?\.sounds !== false && Boolean\(s\.app\?\.config\?\.ui\?\.voiceKit\)\) && on && String\(locale\)\.startsWith\('es'\)/);
  assert.match(chat, /if \(!enabled \|\| greeted\(\)\) return undefined/);
  assert.match(chat, /document\.visibilityState !== 'visible'/, 'never while Orb is out of view');
  assert.match(chat, /onStart: \(\) => \{ markGreeted\(\);/);
  assert.match(chat, /live = false; clearTimeout\(timer\); if \(asked\) hush\(\)/, 'a visit that never spoke does not cut what another one is saying');
  assert.match(chat, /current: \(\) => live && now\.current\.title === text/, 'a title that changed is not read');
  assert.match(chat, /const VOICE_TRIES = 2;/, 'the first try and one more: a voice that cannot speak does not loop');
  assert.match(chat, /tries >= VOICE_TRIES/);
  assert.match(chat, /const pick = pickGreeting\(/, 'one greeting is drawn');
  assert.doesNotMatch(chat, /DRAWS|greeting\.others|preferReady/);
});

test('Settings › Sound has one switch for the greeting voice, never on a phone or in a browser', () => {
  const settings = read('src/ui/views/settings/general.jsx');
  assert.equal([...settings.matchAll(/data-testid="voice-/g)].length, 1);
  assert.match(settings, /\{fullPc\(\) \? <Row label=\{t\('settings\.voice'\)\} hint=\{voiceHint\}>/);
  assert.match(settings, /disabled=\{!kit \|\| ui\.sounds === false\}/, 'missing kit or sounds off: disabled');
  assert.match(settings, /set\(\{ voiceKit: on \? kit\.id : null \}/, 'on stores the kit id, off clears it');
  assert.match(settings, /const voiceOn = Boolean\(kit\) && ui\.voiceKit === kit\.id;/, 'a kit that changed is off again');
  assert.match(settings, /\.then\(\(\) => on && sample\(\)\)/, 'turning it on says hello with it');
  assert.match(settings, /settings\.voiceMissing/);
  assert.match(settings, /settings\.voiceChanged/);
  assert.match(settings, /english \? 'settings\.voiceHintEn' : 'settings\.voiceHint'/);
  assert.match(settings, /if \(on\) markGreeted\(\); else stopSample\(\); return set\(\{ voiceKit/, 'the sample counts as the greeting of this opening before the setting changes');
  assert.match(settings, /const stopSample = \(\) => \{ if \(sampling\.current\) \{ sampling\.current = false; hush\(\); \} \};/, 'only its own sample is cut');
  assert.match(settings, /if \(!voiceOn \|\| ui\.sounds === false\) stopSample\(\)/, 'off, or sounds off: the sample stops');
  assert.match(settings, /useEffect\(\(\) => stopSample, \[\]\)/, 'and when the card goes away');
  assert.doesNotMatch(read('src/ui/lib/i18n.js'), /textsReady/);
  assert.doesNotMatch(settings, /voice-select|voice-natural|VOICE_CHOICES/);
});

test('the texts of the switch are in both languages, and the old ones are gone', () => {
  for (const texts of [es, en]) {
    for (const k of ['voice', 'voiceHint', 'voiceHintEn', 'voiceMissing', 'voiceChanged', 'voiceOn', 'voiceOff']) assert.ok(texts[`settings.${k}`], k);
    for (const k of Object.keys(texts)) assert.ok(!/^settings\.voice(Natural|\.)/.test(k), k);
  }
  assert.equal(es['settings.voice'], 'Voz del saludo');
  assert.equal(en['settings.voice'], 'Greeting voice');
  assert.match(en['settings.voiceHintEn'], /only speaks Spanish/);
});

test('the setting ui.voice is gone, and an old settings file that has it still loads', () => {
  assert.ok(!('voice' in DEFAULT_CONFIG.ui));
  assert.equal(DEFAULT_CONFIG.ui.voiceKit, null);
  const old = configFrom({ version: 5, ui: { voice: 'masculina', voiceKit: 'a'.repeat(64), sounds: false, volume: 0.8 }, assistantName: 'Orbe' });
  assert.equal(old.ui.voiceKit, 'a'.repeat(64), 'what is kept is kept');
  assert.equal(old.ui.sounds, false);
  assert.equal(old.ui.volume, 0.8);
  assert.ok(!('voice' in old.ui));
  assert.equal(configFrom({}).ui.sounds, true);
});
