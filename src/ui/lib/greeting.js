import { needsApproval } from './task-approval.js';
// the empty chat's greeting changes each time (texts in src/shared/locales/*/greet.mjs). What matters comes first: a task
// waiting for approval always; other news (tasks working, left halfway, finished yesterday, the project in use) most
// times; otherwise one for the time of day, one for coming back, or now and then a playful one (never in the plain themes).
// Never the same phrase twice in a row.

const TIME = (h, day) => [
  ...(h >= 6 && h < 13 ? ['greet.morning'] : h >= 13 && h < 21 ? ['greet.afternoon'] : ['greet.night']),
  ...(h >= 6 && h < 8 ? ['greet.early', 'greet.earlyBird'] : []),
  ...(h >= 13 && h < 21 ? ['greet.afternoonTime'] : []),
  ...(h >= 22 || h < 6 ? ['greet.nightOwl'] : []),
  ...(day >= 1 && day <= 4 ? ['greet.weekday'] : []),
  ...(h >= 1 && h < 5 ? ['greet.late'] : []),
  ...(h >= 6 && h < 12 ? ['greet.coffee'] : []),
  ...(h >= 21 ? ['greet.lastHour'] : []),
  ...(day === 5 ? ['greet.friday'] : day === 6 ? ['greet.saturday'] : day === 0 ? ['greet.sunday'] : [])
];
const BACK = ['greet.backAtIt', 'greet.gladToSee', 'greet.again', 'greet.otherTime', 'greet.missed', 'greet.welcome', 'greet.onTime', 'greet.lookWho', 'greet.hello'];
const FUN = ['greet.reporting', 'greet.online','greet.rested', 'greet.bits', 'greet.build', 'greet.prod', 'greet.permission', 'greet.circuits'];
const SUBS = ['chat.intro', 'greet.sub.1', 'greet.sub.2', 'greet.sub.3', 'greet.sub.4', 'greet.sub.5'];

const dayKey = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const count = (key, n) => ({ key: `${key}.${n === 1 ? 'one' : 'many'}`, n });

// { tasks, project, first, serious, now, last (the previous key), random } → { key, params }; the caller adds user and name.
export function pickGreeting({ tasks = [], project = null, first = false, serious = false, now = new Date(), last = null, random = Math.random } = {}) {
  const pick = (list) => { const pool = list.length > 1 ? list.filter((x) => (x.key ?? x) !== last) : list; return pool[Math.floor(random() * pool.length)]; };
  // «Feliz martes»: the weekday travels with the pick so the view can name it in the interface language.
  const words = (list) => list.map((key) => (key === 'greet.weekday' ? { key, weekday: now.getDay() } : { key }));
  if (first) return pick([{ key: 'greet.first1' }, { key: 'greet.first2' }]);
  const by = (s) => tasks.filter((t) => t.status === s).length;
  const approvals = tasks.filter(needsApproval).length;
  if (approvals) return count('greet.approvals', approvals);
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  const finished = tasks.filter((t) => t.status === 'done' && t.updated_at && dayKey(new Date(t.updated_at)) === dayKey(yesterday)).length;
  const news = [
    ...(by('running') ? [count('greet.running', by('running'))] : []),
    ...(by('limited') + by('failed') ? [count('greet.halfway', by('limited') + by('failed'))] : []),
    ...(finished ? [count('greet.yesterday', finished)] : []),
    ...(project ? [{ key: 'greet.project', project }] : []),
    ...(!tasks.some((t) => ['queued', 'running', 'awaiting_approval', 'limited', 'blocked'].includes(t.status)) && tasks.length ? [{ key: 'greet.calm' }] : [])
  ];
  const roll = random();
  if (news.length && roll < 0.55) return pick(news);
  // never «the agents are rested» while they are working.
  const working = tasks.some((t) => ['queued', 'running'].includes(t.status));
  if (!serious && roll > 0.8) return pick(words(FUN.filter((k) => !(working && k === 'greet.rested'))));
  return pick([...words(TIME(now.getHours(), now.getDay())), ...words(BACK)]);
}

// The greeting is the title of the home screen, one short line: no closing full stop, and a phrase that a long name has
// stretched past the line gives way to `fallback`, the plain hello.
export const TITLE_MAX = 34;
const noStop = (s) => String(s).replace(/\.$/, '');
export const titleText = (text, fallback) => (noStop(text).length > TITLE_MAX ? noStop(fallback) : noStop(text));

// «martes» / «Tuesday» for a getDay() number: lower case in Spanish, capitalised in English.
export function weekdayName(locale, weekday) {
  const name = new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(new Date(2026, 0, 4 + weekday));
  return String(locale).startsWith('es') ? name.toLocaleLowerCase(locale) : name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
}

// The title a pick becomes. t: the interface's texts; userName: the person's (without it the title is the plain hello);
// name: the assistant's.
export function greetingTitle(greeting, { t, locale, userName, name }) {
  const hello = userName ? t('greet.hello', { user: userName }) : t('chat.hello', { name });
  const day = greeting.weekday != null ? weekdayName(locale, greeting.weekday) : '';
  return titleText(userName ? t(greeting.key, { ...greeting, user: userName, name, day }) : hello, hello);
}

// The natural voice can only say the greetings it already has a clip for (lib/voice.js › readyTexts), so the home draws
// a few and keeps the first it can say. What must be said is never traded for it: the first visit and a task waiting
// for approval stay, read by a voice of the device. candidates: [{ key, title }], chance's own choice first.
const MUST_SAY = /^greet\.(first\d|approvals\.)/;
export function preferReady(candidates, ready) {
  const [first] = candidates;
  if (!first || MUST_SAY.test(first.key) || !ready.length) return first ?? null;
  return candidates.find((c) => !MUST_SAY.test(c.key) && ready.includes(c.title)) ?? first;
}

// the greeting picked when the chat opened, for the project chosen now: one naming a project names this one, or
// gives way to `plain` (picked at the same time, without a project) when there is none.
export function greetingFor(g, project) {
  if (g.key !== 'greet.project' || g.project === project) return g;
  return project ? { ...g, project } : { ...g.plain, sub: g.sub };
}

// the suggestions under the greeting. With a project already chosen, nothing about creating one; without one,
// nothing about «the project».
const SUGGESTIONS = ['chat.suggestion1', 'chat.suggestion2', 'chat.suggestion4', 'chat.suggestion5'];
const PROJECT_SUGGESTIONS = ['chat.suggestionProject1', 'chat.suggestion3', 'chat.suggestion2', 'chat.suggestionProject2'];
// empty: an install with no project and no task yet, where there is no logbook to sum up.
export const suggestionsFor = (project, { empty = false } = {}) => {
  if (project) return PROJECT_SUGGESTIONS;
  return empty ? SUGGESTIONS.map((s) => (s === 'chat.suggestion4' ? 'chat.suggestionStart' : s)) : SUGGESTIONS;
};

export function pickSubtitle({ last = null, random = Math.random } = {}) {
  const pool = SUBS.filter((k) => k !== last);
  return pool[Math.floor(random() * pool.length)];
}
