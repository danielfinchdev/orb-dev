// Home screen (the empty chat): the head next to the greeting, the box right under it, and the new greeting phrases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import es from '../src/shared/locales/es.mjs';
import en from '../src/shared/locales/en.mjs';
import { pickGreeting, weekdayName, titleText, TITLE_MAX } from '../src/ui/lib/greeting.js';

const chat = readFileSync(new URL('../src/ui/views/chat.jsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/ui/app.css', import.meta.url), 'utf8');
const keysAt = (opts) => new Set(Array.from({ length: 600 }, () => pickGreeting({ ...opts, random: Math.random }).key));
const at = (h, d) => new Date(2026, 9, 12 + d, h); // 12 Oct 2026 is a Monday

test('the new phrases exist in both languages with the requested texts', () => {
  assert.equal(es['greet.earlyBird'], 'Buen madrugón, {user}');
  assert.equal(en['greet.earlyBird'], 'Up early, {user}');
  assert.equal(es['greet.nightOwl'], 'Hola, ave nocturna');
  assert.equal(en['greet.nightOwl'], 'Hello, night owl');
  assert.equal(es['greet.afternoonTime'], '¿Qué tal la tarde, {user}?');
  assert.equal(es['greet.weekday'], 'Feliz {day}, {user}');
  assert.equal(en['greet.weekday'], 'Happy {day}, {user}');
  assert.equal(es['greet.backAtIt'], 'De vuelta al lío, {user}');
  assert.equal(en['greet.gladToSee'], 'Good to see you, {user}');
});

test('each phrase only comes up at its hour or weekday', () => {
  assert.ok(keysAt({ now: at(7, 0) }).has('greet.earlyBird'));
  assert.ok(!keysAt({ now: at(10, 0) }).has('greet.earlyBird'));
  for (const h of [22, 23, 0, 3, 5]) assert.ok(keysAt({ now: at(h, 0) }).has('greet.nightOwl'), `night ${h}`);
  assert.ok(!keysAt({ now: at(14, 0) }).has('greet.nightOwl'));
  assert.ok(keysAt({ now: at(15, 0) }).has('greet.afternoonTime'));
  assert.ok(!keysAt({ now: at(9, 0) }).has('greet.afternoonTime'));
  assert.ok(keysAt({ now: at(10, 3) }).has('greet.weekday'), 'Thursday');
  assert.ok(!keysAt({ now: at(10, 4) }).has('greet.weekday'), 'Friday');
  assert.ok(!keysAt({ now: at(10, 6) }).has('greet.weekday'), 'Sunday');
  const k = keysAt({ now: at(10, 1) });
  assert.ok(k.has('greet.backAtIt') && k.has('greet.gladToSee'));
});

test('the weekday travels with the pick and is named in the interface language', () => {
  const g = Array.from({ length: 600 }, () => pickGreeting({ now: at(10, 1) })).find((x) => x.key === 'greet.weekday');
  assert.equal(g.weekday, 2);
  assert.equal(weekdayName('es', 2), 'martes');
  assert.equal(weekdayName('en', 2), 'Tuesday');
  assert.equal(weekdayName('es-ES', 0), 'domingo');
});

test('the home is one group: head and greeting, the same Composer, then the suggestions', () => {
  assert.match(chat, /const centred = home && wide && !embedded && !\(terminal && fullPc\(\)\)/);
  assert.equal(chat.split('<Composer ').length - 1, 1, 'one Composer instance');
  const order = ['className="home-top"', '<Composer ', 'className="home-bottom"'].map((s) => chat.indexOf(s));
  assert.ok(order[0] > 0 && order[0] < order[1] && order[1] < order[2]);
  assert.match(chat, /data-testid="chat-greeting"/);
  assert.match(chat, /aria-hidden="true">\{alive \? <Orb pose="head" size=\{small \? 52 : 60\} live title="" \/> : <OrbBall size=\{small \? 72 : 88\} speaking=\{speaking\} \/>\}/);
  const head = chat.indexOf('<HomeHead small={small}');
  assert.ok(head > 0 && head < chat.indexOf('data-testid="chat-greeting"'), 'the ball stands over the greeting');
  assert.doesNotMatch(chat, /t\(greeting\.sub\)/, 'the subtitle is gone');
});

test('the greeting is a short title: one phrase, no full stop, centred beside the ball', () => {
  const sample = { user: 'Daniela', name: 'Orbe', day: 'miércoles', n: 12, project: 'Web de la tienda' };
  const fill = (s) => s.replace(/\{(\w+)\}/g, (_, k) => sample[k]);
  for (const [lang, texts] of [['es', es], ['en', en]]) {
    for (const [key, text] of Object.entries(texts)) {
      if (!key.startsWith('greet.') || key.startsWith('greet.sub.')) continue;
      assert.doesNotMatch(text, /\.$/, `${lang} ${key} ends without a full stop`);
      assert.ok(fill(text).length <= TITLE_MAX, `${lang} ${key} fits the line: ${fill(text)}`);
    }
  }
  assert.equal(titleText('Hola, Dani. Soy Orbe.', 'Hola, Dani'), 'Hola, Dani. Soy Orbe');
  assert.equal(titleText('Seguimos con «Reforma integral de la web corporativa»', 'Hola, Dani'), 'Hola, Dani');
  assert.match(readFileSync(new URL('../src/ui/lib/greeting.js', import.meta.url), 'utf8'), /titleText\(userName \? t\(greeting\.key, [^)]*\) : hello, hello\)/);
  assert.match(chat, /return greetingTitle\(greeting, \{ t, locale, userName, name \}\)/);
  assert.match(chat, /chat-hero flex flex-col items-center justify-center/);
  assert.match(css, /\.home-top \{[^}]*text-align: center/);
});

test('the painted ball moves only on the compositor and stands still when less motion is asked for', () => {
  const ball = readFileSync(new URL('../src/ui/components/orb-ball.jsx', import.meta.url), 'utf8');
  assert.match(ball, /aria-hidden="true"/);
  const rules = css.slice(css.indexOf('.orb-ball-stage {'));
  assert.ok(rules.length > 100);
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b|\brgb\(|\boklch\(/, 'hsl only');
  const frames = [...rules.matchAll(/@keyframes orb-ball-\w+ \{(.*)\}\n/g)].map((m) => m[1]);
  assert.equal(frames.length, 2);
  for (const f of frames) for (const [, prop] of f.matchAll(/[{;]\s*([a-z-]+):/g)) assert.ok(['rotate', 'scale'].includes(prop), prop);
  assert.match(rules, /html\[data-motion="minima"\] \.orb-ball > i \{ animation: none; \}/);
  assert.match(rules, /@media \(prefers-reduced-motion: reduce\) \{ \.orb-ball > i \{ animation: none; \} \}/);
  // the ball follows the voice with scale and opacity only, and not at all when less motion is asked for
  assert.match(ball, /onVoiceBeat\(\(strength\) => \{\s*if \(calm\(\)\) return;/);
  const moved = [...ball.matchAll(/\.style\.(\w+) = /g)].map((m) => m[1]);
  assert.deepEqual([...new Set(moved)].sort(), ['opacity', 'scale']);
  assert.match(ball, /return \(\) => \{ off\(\); cancelAnimationFrame\(frame\); paint\(0\); \}/);
});

test('the hint shows only for a first-time user', () => {
  assert.match(chat, /const firstTime = noTasks && !projects\.length/);
  assert.match(chat, /const hint = firstTime \? /);
});
