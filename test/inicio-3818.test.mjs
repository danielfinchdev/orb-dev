// Home screen (the empty chat): the head next to the greeting, the box right under it, and the new greeting phrases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import es from '../src/shared/locales/es.mjs';
import en from '../src/shared/locales/en.mjs';
import { pickGreeting, weekdayName } from '../src/ui/lib/greeting.js';

const chat = readFileSync(new URL('../src/ui/views/chat.jsx', import.meta.url), 'utf8');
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
  assert.match(chat, /<Orb pose="head"[^>]*title=""/);
  assert.match(chat, /aria-hidden="true"><Orb pose="head"/);
  assert.doesNotMatch(chat, /t\(greeting\.sub\)/, 'the subtitle is gone');
});

test('the hint shows only for a first-time user', () => {
  assert.match(chat, /const firstTime = noTasks && !projects\.length/);
  assert.match(chat, /const hint = firstTime \? /);
});
