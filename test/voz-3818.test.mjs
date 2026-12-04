// The voice that reads the home greeting: which voice of the device is picked, what is said, when (once per opening)
// and the rhythm the home ball moves to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VOICE_CHOICES, voiceChoice, voiceGender, pickVoice, spokenText, dayStamp, readToday, syllables, wordBeats, phraseBeats, SYLLABLE_MS } from '../src/shared/voice.mjs';
import { DEFAULT_CONFIG } from '../src/platform/config-file.mjs';
import es from '../src/shared/locales/es.mjs';
import en from '../src/shared/locales/en.mjs';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const PC = [
  { name: 'Microsoft Helena - Spanish (Spain)', lang: 'es-ES' },
  { name: 'Microsoft Laura - Spanish (Spain)', lang: 'es-ES' },
  { name: 'Microsoft Pablo - Spanish (Spain)', lang: 'es-ES' },
  { name: 'Microsoft Sabina - Spanish (Mexico)', lang: 'es-MX' },
  { name: 'Microsoft Zira - English (United States)', lang: 'en-US' },
  { name: 'Microsoft George - English (United Kingdom)', lang: 'en-GB' }
];

test('the setting is female by default, male or no voice', () => {
  assert.deepEqual([...VOICE_CHOICES], ['femenina', 'masculina', 'no']);
  assert.equal(voiceChoice(undefined), 'femenina');
  assert.equal(voiceChoice('masculina'), 'masculina');
  assert.equal(voiceChoice('otra'), 'femenina');
  assert.equal(DEFAULT_CONFIG.ui.voice, 'femenina');
  for (const texts of [es, en]) for (const v of VOICE_CHOICES) assert.ok(texts[`settings.voice.${v}`], v);
  assert.ok(es['settings.voice'] && en['settings.voiceHint']);
});

test('a voice is picked by language first, then natural, then gender, then accent', () => {
  assert.equal(voiceGender('Microsoft Helena - Spanish (Spain)'), 'femenina');
  assert.equal(voiceGender('Google UK English Male'), 'masculina');
  assert.equal(voiceGender('es-es-x-eea-local'), null);
  assert.equal(pickVoice(PC, { locale: 'es-ES', gender: 'femenina' }).name, 'Microsoft Helena - Spanish (Spain)');
  assert.equal(pickVoice(PC, { locale: 'es', gender: 'masculina' }).name, 'Microsoft Pablo - Spanish (Spain)');
  assert.equal(pickVoice(PC, { locale: 'en-US', gender: 'femenina' }).name, 'Microsoft Zira - English (United States)');
  assert.equal(pickVoice(PC, { locale: 'en', gender: 'masculina' }).name, 'Microsoft George - English (United Kingdom)');
  const natural = [...PC, { name: 'Microsoft Elvira Online (Natural) - Spanish (Spain)', lang: 'es-ES' }, { name: 'Microsoft Alvaro Online (Natural) - Spanish (Spain)', lang: 'es-ES' }];
  assert.match(pickVoice(natural, { locale: 'es', gender: 'femenina' }).name, /Elvira/);
  assert.match(pickVoice(natural, { locale: 'es', gender: 'masculina' }).name, /Alvaro/);
  // the other gender is better than silence; another language never is
  assert.equal(pickVoice([PC[4]], { locale: 'en', gender: 'masculina' }).name, PC[4].name);
  assert.equal(pickVoice([PC[4]], { locale: 'es', gender: 'femenina' }), null);
  assert.equal(pickVoice([], { locale: 'es' }), null);
});

test('the ball beats once per syllable, strongest on the first of each word', () => {
  assert.equal(syllables('Buenos'), 2);
  assert.equal(syllables('días'), 1, 'a vowel group counts once: close enough for a rhythm');
  assert.equal(syllables('Encantado'), 4);
  assert.equal(syllables('Dani'), 2);
  assert.equal(syllables('12'), 1);
  const w = wordBeats('Encantado');
  assert.deepEqual(w.map((b) => b.at), [0, SYLLABLE_MS, 2 * SYLLABLE_MS, 3 * SYLLABLE_MS]);
  assert.equal(w[0].strength, 1);
  for (const b of w.slice(1)) assert.ok(b.strength >= 0.5 && b.strength < 1, String(b.strength));
  const p = phraseBeats('Buenos días, Dani');
  assert.equal(p.length, 5);
  assert.deepEqual(p.map((b) => b.at), [...p.map((b) => b.at)].sort((a, b) => a - b), 'in order');
  assert.ok(p[3].at - p[2].at > 300, 'a breath after the comma');
  assert.deepEqual(phraseBeats(''), []);
  const voice = read('src/ui/lib/voice.js');
  assert.match(voice, /if \(e\.name !== 'word'\) return;/);
  assert.match(voice, /if \(!words\) plan\(phraseBeats\(say\)\)/, 'a voice that reports no words is mimed from the text');
  assert.match(voice, /const end = \(\) => \{ clear\(\);/, 'no beat outlives the voice');
});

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

test('the home reads the greeting on the PC window only, remembers it when the voice starts and hushes on leaving', () => {
  const chat = read('src/ui/views/chat.jsx');
  assert.match(chat, /const speaking = useGreetingVoice\(title, home && !embedded && fullPc\(\), greeting\.others\)/);
  assert.match(chat, /if \(!on \|\| choice === 'no' \|\| !canSpeak\(\) \|\| greeted\(\)\) return undefined/);
  assert.match(chat, /document\.visibilityState !== 'visible'/, 'never while Orb is out of view');
  assert.match(chat, /onStart: \(\) => \{ markGreeted\(\);/);
  assert.match(chat, /live = false; clearTimeout\(timer\); if \(asked\) hush\(\)/, 'a visit that never spoke does not cut what another one is saying');
  assert.match(chat, /ui\?\.sounds === false \? 'no' : voiceChoice\(/, 'sounds off: the greeting stays silent too');
  const voice = read('src/ui/lib/voice.js');
  assert.match(voice, /if \(!voice\) return false/, 'no fitting voice: silence');
  const settings = read('src/ui/views/settings/general.jsx');
  assert.match(settings, /\{fullPc\(\) \? <Setting label=\{t\('settings\.voice'\)\}/);
  assert.match(settings, /set\(\{ voice \}\)\.then\(\(\) => voice !== 'no' && sample\(voice\)\)/, 'choosing a voice lets you hear it');
});
