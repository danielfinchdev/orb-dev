// Usage guard: the assistant must never burn a whole subscription window.
// - Every agent has a maximum of launches per rolling window, and expensive models a smaller one.
// - When an agent answers "usage/session limit", it goes into cooldown until its reset and nothing else is sent to it.
// - Tasks with agent "any" go to the least used agent that still has room, so work is balanced across subscriptions.
// Every count is per account (a subscription): two Codex accounts have two separate windows.
// balance: Claude and Codex report how much of their real window is used and when it resets (live sessions).
// That real figure is the main guard (stop at budget.stopAt, 92% by default); the launch counts are only a safety net
// with roomier limits, so the app does not stop working long before the subscription would.
import { ctx, tr } from '../../platform/context.mjs';
import { localeOf } from '../../shared/i18n.mjs';
import { localDay, ownerTz } from '../../shared/tz.mjs';
import { HEAVY_FAMILY, classifyModels } from '../../shared/model-facts.mjs';
import { isRailOn } from '../rules/rails.mjs';
import { account as findAccount, accounts, accountsOf, usableAccounts, signedOut } from './accounts.mjs';

export const budgetConfig = () => {
  const b = ctx.config?.budget ?? {};
  // warnAt: a heads-up only (0 = none); it never stops or loosens anything.
  return { windowHours: b.windowHours ?? 5, stopAt: b.stopAt ?? 0.92, weeklyStopAt: b.weeklyStopAt ?? 0.85, warnAt: Number(b.warnAt) > 0 ? Number(b.warnAt) : 0, agents: b.agents ?? {} };
};
// Limits of an account: its own entry in budget.agents, else its agent's, else the defaults.
const agentOf = (id) => findAccount(id)?.agent ?? id;
// the limits are set for a Pro-like plan and scale with the account's real plan (engine/usage/plans.mjs): a Max 20x or a
// ChatGPT Pro takes much more work before its real usage is known; a free or Go plan, less and no heavy models.
const PLAN_FACTOR = {
  claude: { free: 0.5, pro: 1, max5: 4, max20: 12, team: 2, enterprise: 4 },
  // Pro Lite (ChatGPT's smaller Pro), between Plus and Pro.
  codex: { free: 0.5, go: 0.75, plus: 1, edu: 1, team: 1.5, business: 1.5, prolite: 2.5, pro: 5, enterprise: 3 },
  cursor: { free: 0.5, pro: 1, business: 1.5, proplus: 2, ultra: 6 }
};
const NO_HEAVY = new Set(['free', 'go']);
export function planOf(board, id) { const p = board?.settingJson?.(`plan:${id}`); return p?.plan ? p : null; }
const rules = (id, board = null) => {
  const base = { maxTasks: 20, maxHeavy: 6, ...(budgetConfig().agents[agentOf(id)] ?? {}), ...(budgetConfig().agents[id] ?? {}), heavyModels: ctx.config?.agents?.[agentOf(id)]?.heavyModels ?? [] };
  const plan = planOf(board, id)?.plan;
  const f = plan ? PLAN_FACTOR[agentOf(id)]?.[plan] : null;
  if (!f) return base;
  return { ...base, maxTasks: Math.max(1, Math.round(base.maxTasks * f)), maxHeavy: NO_HEAVY.has(plan) ? 0 : Math.round(base.maxHeavy * f), plan };
};

// Models that use the quota faster: the agent's heavyModels, any of a known heavy family (Opus, Fable, Pro…), so a model
// Orb picks by its full name (claude-opus-5-5) counts as heavy too, and the ones the agent itself declares as its most
// capable (Codex's Astra), read from the list it reported.
function declaredHeavy(board, id) {
  const list = board?.settingJson?.(`models:${id}`) ?? board?.settingJson?.(`models:${agentOf(id)}`);
  return Array.isArray(list) ? new Set(classifyModels(agentOf(id), list).filter((m) => m.tier === 'heavy').map((m) => m.id)) : new Set();
}
const isHeavy = (id, model, declared = null) => Boolean(model && (rules(id).heavyModels.includes(model) || HEAVY_FAMILY.test(model) || declared?.has(model)));

// Optional per-task spending cap for Claude (--max-budget-usd), only when the user sets one.
export function taskBudgetUsd(agent, model) {
  const cap = rules(agent).maxBudgetUsd;
  if (!cap) return null;
  if (typeof cap === 'number') return cap;
  return isHeavy(agent, model) ? cap.heavy ?? cap.default ?? null : cap.default ?? null;
}

// Launches of each account inside the rolling window, from the event written at every launch (account, agent and model
// really used). Events without an account belong to the agent's default account (id = agent).
function windowUsage(board, id) {
  const since = new Date(Date.now() - budgetConfig().windowHours * 3_600_000).toISOString();
  const rows = board.all(`SELECT json_extract(detail, '$.model') AS model FROM events
    WHERE kind = 'task.launch_options' AND at >= ? AND json_valid(detail) AND COALESCE(json_extract(detail, '$.account'), json_extract(detail, '$.agent')) = ?`, since, id);
  const declared = declaredHeavy(board, id);
  return { tasks: rows.length, heavy: rows.filter((r) => isHeavy(id, r.model, declared)).length };
}

export function cooldownUntil(board, id) {
  const until = Number(board.setting(`cooldown:${id}`) ?? 0);
  return until > Date.now() ? until : 0;
}

// a limit of one model only (Cursor's API models: «Switch to a different model … to continue with Gemini») stops that
// model on that account, never the whole account: the other models (Cursor's own, Auto) keep working.
const MODEL_LIMIT_RE = /switch to a different model|continue with this model|to continue with \w|limit (of|for) this model|model'?s? (usage )?limit/i;
export const isModelLimitText = (text) => MODEL_LIMIT_RE.test(String(text ?? ''));
const modelKey = (id, model) => `model_limit:${id}:${String(model).slice(0, 80)}`;
export function modelLimitUntil(board, id, model) {
  if (!model) return 0;
  const until = Number(board.setting(modelKey(id, model)) ?? 0);
  return until > Date.now() ? until : 0;
}
export function blockModel(board, id, model, text = '', resetAt = null) {
  const until = resetAt ? Math.max(resetAt, Date.now()) : parseReset(text);
  board.setting(modelKey(id, model), String(until));
  board.setting(`model_limit_at:${id}:${String(model).slice(0, 80)}`, String(Date.now()));
  board.setting('models_rev', String(Date.now())); // the brain selector reads the catalog again (the model shows as without usage)
  board.changed?.('models');
  return until;
}
// The models of an account that are without usage now: { model: until }.
export function modelLimits(board, id) {
  const out = {};
  for (const r of board.all("SELECT key, value FROM settings WHERE key LIKE ? AND value <> ''", `model_limit:${id}:%`)) {
    const until = Number(r.value) || 0;
    if (until > Date.now()) out[r.key.slice(`model_limit:${id}:`.length)] = until;
  }
  return out;
}

// the user lifts a pause by hand (Agentes › Uso de cada cuenta), also the models without usage of that account.
export function clearCooldown(board, id, { models = true } = {}) {
  board.setting(`cooldown:${id}`, ''); board.setting(`cooldown_reason:${id}`, ''); board.setting(`cooldown_at:${id}`, '');
  if (models) for (const r of board.all("SELECT key FROM settings WHERE key LIKE ? AND value <> ''", `model_limit:${id}:%`)) board.setting(r.key, '');
  board.setting('models_rev', String(Date.now()));
  board.changed?.('settings');
}

// a task of that account that ends well proves the account (and the model it used) works again: a usage pause set
// before that task started is lifted. Not a pause for another reason (plan, login): those have their own way out.
export function liftAfterSuccess(board, id, model, launchedAt) {
  const since = Date.parse(launchedAt ?? '') || 0;
  const lifted = [];
  if (cooldownUntil(board, id) && !board.setting(`cooldown_reason:${id}`) && Number(board.setting(`cooldown_at:${id}`) || 0) <= since) {
    board.setting(`cooldown:${id}`, ''); board.setting(`cooldown_at:${id}`, ''); lifted.push('account');
  }
  if (model && modelLimitUntil(board, id, model) && Number(board.setting(`model_limit_at:${id}:${String(model).slice(0, 80)}`) || 0) <= since) {
    board.setting(modelKey(id, model), ''); board.setting('models_rev', String(Date.now())); lifted.push('model');
  }
  return lifted;
}

// The real usage an account reported last (live sessions): { utilization 0-1, resetAt, window, status, at }.
export function recordRate(board, id, rate) {
  if (!id || !rate) return;
  // one model without usage (Cursor's API models): only that model waits; nothing else of the account changes.
  if (rate.model) { if (rate.status === 'rejected') blockModel(board, id, rate.model, rate.text ?? '', rate.resetAt ?? null); return; }
  const prev = board.settingJson(`rate:${id}`) ?? {};
  // Keep the most worrying window: a weekly window at 95% matters more than a 5-hour one at 10%.
  const next = { utilization: rate.utilization ?? prev.utilization ?? null, resetAt: rate.resetAt ?? prev.resetAt ?? null, window: rate.window ?? prev.window ?? null, status: rate.status ?? prev.status ?? null, at: Date.now() };
  // every window is kept too (session, weekly, weekly of one model…), for the usage panel next to the message box.
  if (rate.window && rate.utilization != null) {
    const all = Object.fromEntries(Object.entries(board.settingJson(`rates:${id}`) ?? {}).filter(([, w]) => (!w.resetAt || w.resetAt > Date.now()) && Date.now() - (w.at ?? 0) < 7 * 86_400_000));
    all[String(rate.window).slice(0, 40)] = { utilization: rate.utilization, resetAt: rate.resetAt ?? null, status: rate.status ?? null, at: Date.now() };
    board.settingJson(`rates:${id}`, all);
  }
  try { warnNear(board, id, rate); } catch { /* a heads-up never breaks the recording of the usage */ }
  if (rate.status === 'rejected' && rate.resetAt) { board.setting(`cooldown:${id}`, String(rate.resetAt)); board.setting(`cooldown_reason:${id}`, ''); board.setting(`cooldown_at:${id}`, String(Date.now())); }
  // A window of one model only (the weekly one of Opus, Fable…) does not stop the whole account: only the panel shows it.
  if (/^seven_day_/.test(String(rate.window ?? ''))) return;
  if (prev.utilization != null && rate.utilization != null && prev.window !== rate.window && prev.utilization > rate.utilization && prev.resetAt > Date.now()) return;
  board.settingJson(`rate:${id}`, next);
}
// «Avisarme al llegar al (%)»: one notice per usage window and account when the real usage crosses budget.warnAt, until the
// window renews (the marker is the window's reset time). It only tells: nothing is paused and the brakes are not touched.
// Only the 5-hour and the whole-account weekly windows count, and only while the brake of that window is still ahead.
function warnNear(board, id, rate) {
  const warn = budgetConfig().warnAt;
  if (!warn || rate.utilization == null || !rate.window) return;
  const minutes = windowMinutes(rate.window);
  const five = minutes === 300; const week = minutes === 10080 && !/^seven_day_/.test(String(rate.window));
  if (!five && !week) return;
  const brake = five ? budgetConfig().stopAt : budgetConfig().weeklyStopAt;
  const key = `warned:${id}:${five ? '5h' : 'week'}`;
  const mark = String(rate.resetAt ?? 'none');
  const had = board.setting(key);
  if (rate.utilization < warn) { if (mark === 'none' && had === mark) board.setting(key, ''); return; }
  // A reading without a reset time inside a window already marked with its date is the same window: the mark keeps its
  // date and there is no second notice.
  if (warn >= brake || rate.utilization >= brake || had === mark || (mark === 'none' && had)) return;
  board.setting(key, mark);
  board.notice?.(tr('msg.budget.warnAt', { name: nameOf(id), pct: Math.round(rate.utilization * 100), window: five ? tr('msg.budget.warnWindow', { h: budgetConfig().windowHours }) : tr('msg.budget.warnWeek'), stop: Math.round(brake * 100) }), 'warning');
}
// The windows an account reported that are still running, the shortest first (session before weekly).
const windowMinutes = (w) => { const m = String(w).match(/(\d+)\s*min/); if (m) return Number(m[1]); if (/five_hour|5h/i.test(w)) return 300; if (/seven_day|week/i.test(w)) return 10080 + (/opus|sonnet|fable|model/i.test(w) ? 1 : 0); return 100000; };
export function rateWindows(board, id) {
  const all = board.settingJson(`rates:${id}`) ?? {};
  return Object.entries(all).filter(([, w]) => (!w.resetAt || w.resetAt > Date.now()) && Date.now() - (w.at ?? 0) < 7 * 86_400_000)
    .map(([window, w]) => ({ window, utilization: w.utilization, resetAt: w.resetAt, status: w.status, at: w.at ?? null }))
    .sort((a, b) => windowMinutes(a.window) - windowMinutes(b.window));
}
// The usage that matters for an account: of the account-wide windows still open and read recently, the one closest to
// stopping it (the 5-hour at 98% before the weekly at 44%), with its own reset time. A window of one model does not count.
function realRate(board, id) {
  const fresh = rateWindows(board, id).filter((w) => w.utilization != null && !/^seven_day_/.test(String(w.window)) && Date.now() - (w.at ?? 0) <= 12 * 3_600_000);
  if (fresh.length) {
    const w = fresh.reduce((best, x) => (x.utilization > best.utilization ? x : best));
    return { utilization: w.utilization, resetAt: w.resetAt ?? null, window: w.window, status: w.status, at: w.at };
  }
  const r = board.settingJson(`rate:${id}`);
  if (!r || (r.resetAt && r.resetAt < Date.now())) return null; // that window is over
  if (Date.now() - (r.at ?? 0) > 12 * 3_600_000) return null; // too old to trust
  return r;
}

const hhmm = (ms) => new Date(ms).toLocaleTimeString(localeOf(ctx.config?.language), { hour: '2-digit', minute: '2-digit' });
// the hour, and the day too when it is not within the next 20 h (a monthly cycle that ends on the 20th): «16:42» or
// «00:00 del mar, 20 oct», so it reads right after «hasta las» / «a las» (until / at).
export function untilText(ms, now = Date.now()) {
  if (ms - now <= 20 * 3_600_000) return hhmm(ms);
  return tr('msg.budget.timeOnDay', { time: hhmm(ms), day: new Date(ms).toLocaleDateString(localeOf(ctx.config?.language), { weekday: 'short', day: 'numeric', month: 'short' }) });
}

const nameOf = (id) => findAccount(id)?.label ?? id;
// The name the agent gives a model (its list of models), not its id: «Gemini 3.8 Flash», not «gemini-3.8-flash-medium».
export function modelName(board, id, model) {
  if (!model) return '';
  for (const key of [`models:${id}`, `models:${agentOf(id)}`]) {
    const found = (board?.settingJson?.(key) ?? []).find?.((m) => m.id === model);
    if (found?.label) return found.label;
  }
  return model;
}

// The brake on the account's real usage only ({ ok: false, reason, … } or null), without the launch counts: the assistant's
// own turns use this one, since its answers are not task launches.
export function usageBrake(board, id) {
  const real = realRate(board, id);
  if (isRailOn('freno-uso') && real?.utilization != null && real.utilization >= budgetConfig().stopAt) {
    const weekly = windowMinutes(real.window) === 10080; // a weekly stop is a pause until the reset, like the account-wide one below
    return { ok: false, kind: weekly ? 'weekly' : 'window', pct: Math.round(real.utilization * 100), resetAt: real.resetAt ?? undefined, ...(weekly && real.resetAt ? { paused: real.resetAt } : {}), reason: tr('msg.budget.realUsed', { name: nameOf(id), pct: Math.round(real.utilization * 100), reset: real.resetAt ? tr('msg.budget.realUsedReset', { time: untilText(real.resetAt) }) : '' }) };
  }
  // The weekly window of the whole account stops earlier than the 5-hour one: a week cannot be won back by waiting a few hours.
  // A window of one model (seven_day_opus, seven_day_<any model name>…) is excluded, as recordRate does.
  const weekly = !isRailOn('freno-semanal') ? null : rateWindows(board, id).find((w) => w.utilization != null && windowMinutes(w.window) === 10080 && !/^seven_day_/.test(String(w.window)) && w.utilization >= budgetConfig().weeklyStopAt);
  if (weekly) return { ok: false, kind: 'weekly', pct: Math.round(weekly.utilization * 100), paused: weekly.resetAt ?? undefined, reason: tr('msg.budget.realUsed', { name: nameOf(id), pct: Math.round(weekly.utilization * 100), reset: weekly.resetAt ? tr('msg.budget.realUsedReset', { time: untilText(weekly.resetAt) }) : '' }) };
  return null;
}

// Can this task be launched on this account right now? { ok, reason } — reason in plain words, in the user's language.
export function canLaunch(board, id, model) {
  const until = cooldownUntil(board, id);
  const why = board.setting(`cooldown_reason:${id}`); // a pause for another reason than quota (plan, login)
  if (until) return { ok: false, paused: until, reason: why ? tr('msg.budget.paused', { name: nameOf(id), time: untilText(until), why }) : tr('msg.budget.noQuota', { name: nameOf(id), time: untilText(until) }) };
  const modelUntil = modelLimitUntil(board, id, model);
  if (modelUntil) return { ok: false, paused: modelUntil, reason: tr('msg.budget.modelNoQuota', { name: nameOf(id), model: modelName(board, id, model), time: untilText(modelUntil) }) };
  const real = usageBrake(board, id);
  if (real) return real;
  // the launch counts per window (the 5-hour cap) are one rail.
  if (!isRailOn('tope-5h')) return { ok: true, reason: '' };
  const r = rules(id, board); const used = windowUsage(board, id); const h = budgetConfig().windowHours;
  if (used.tasks >= r.maxTasks) return { ok: false, reason: tr('msg.budget.maxTasks', { name: nameOf(id), tasks: used.tasks, h, max: r.maxTasks }) };
  if (isHeavy(id, model, declaredHeavy(board, id)) && used.heavy >= r.maxHeavy) return { ok: false, reason: tr('msg.budget.maxHeavy', { name: nameOf(id), heavy: used.heavy, h, max: r.maxHeavy }) };
  return { ok: true, reason: '' };
}

// Order candidate accounts ([{ id, agent }]) by how much of their window they have used (least used first).
// continuity.switchAccount off means «at its limit, wait instead of moving to another account»: the order is the same least-used
// one as with it on while no account is at its limit; when the account that would take the work (the first of its agent in
// that order) cannot launch, only that one is returned, so the task waits for it. A task that already ran on an account
// keeps to it too (scheduler/index.mjs). On (default): every account stays a candidate, as it always was.
export function rankAccounts(board, candidates, model) {
  const stay = ctx.config?.continuity?.switchAccount === false;
  const ranked = candidates
    .map((acc, index) => ({ account: acc.id, agent: acc.agent, index, check: canLaunch(board, acc.id, model), used: realRate(board, acc.id)?.utilization ?? windowUsage(board, acc.id).tasks / Math.max(1, rules(acc.id, board).maxTasks) }))
    .sort((a, b) => a.used - b.used || a.index - b.index);
  if (!stay) return ranked;
  const first = new Map();
  for (const r of ranked) if (!first.has(r.agent)) first.set(r.agent, r);
  return ranked.filter((r) => first.get(r.agent).check.ok || first.get(r.agent) === r);
}

export function usageReport(board) {
  return accounts().map((acc) => {
    const r = rules(acc.id, board); const used = windowUsage(board, acc.id);
    const real = realRate(board, acc.id);
    // why it is paused (usage, or a reason such as no login) and the models without usage of this account.
    const models = Object.entries(modelLimits(board, acc.id)).map(([model, until]) => ({ model, label: modelName(board, acc.id, model), until }));
    return { account: acc.id, agent: acc.agent, label: acc.label, plan: planOf(board, acc.id)?.label ?? null, used: used.tasks, max: r.maxTasks, heavy: used.heavy, maxHeavy: r.maxHeavy, cooldownUntil: cooldownUntil(board, acc.id) || null, cooldownReason: board.setting(`cooldown_reason:${acc.id}`) || null,
      modelLimits: models, windowHours: budgetConfig().windowHours, stopAt: budgetConfig().stopAt,
      real: real ? { utilization: real.utilization, resetAt: real.resetAt, window: real.window } : null, windows: rateWindows(board, acc.id) };
  });
}

// why a task for this agent (and account, and model) would wait now, when every account it could use is paused or
// out of usage; '' when one of them can take it. For the assistant, right when it hands the task out.
export function waitReason(board, agent, { account = null, model = null } = {}) {
  if (!agent || agent === 'any') return '';
  const list = usableAccounts(agent).filter((a) => !account || a.id === account);
  if (!list.length) return '';
  const checks = list.map((a) => canLaunch(board, a.id, model));
  return checks.every((c) => !c.ok) ? checks.map((c) => c.reason).join('; ') : '';
}

const LIMIT_RE = /(usage limit|session limit|hit your limit|rate limit|limit reached|quota|too many requests|\b429\b|exceeded.*budget|budget.*exceeded|out of credits|límite de uso)/i;
export const isLimitText = (text) => LIMIT_RE.test(String(text ?? ''));
export const isBudgetText = (text) => /budget/i.test(String(text ?? '')) && !/session limit|usage limit/i.test(String(text ?? ''));

// "resets 5:10am", "resets at 17:30", "reset in 2 hours" → epoch ms; otherwise a full window from now.
// also a date (Cursor: «will reset when your monthly cycle ends on 10/20/2026», US order; or 2026-10-20): the start of
// that day, local time, if it is still ahead (at most two months).
export function parseReset(text, now = new Date()) {
  const s = String(text ?? '');
  const us = s.match(/\b(?:on|until|by)\s+(\d{1,2})\/(\d{1,2})\/(\d{4})\b/i) ?? s.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
  const iso = !us && s.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  const day = us ? new Date(Number(us[3]), Number(us[1]) - 1, Number(us[2])) : iso ? new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])) : null;
  if (day && !Number.isNaN(day.getTime()) && day > now && day.getTime() - now.getTime() <= 62 * 86_400_000) return day.getTime();
  const inHours = s.match(/reset[s]?\s+in\s+(\d+)\s*h/i);
  if (inHours) return now.getTime() + Number(inHours[1]) * 3_600_000;
  const at = s.match(/reset[s]?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (at) {
    let hour = Number(at[1]) % 24; const minute = Number(at[2] ?? 0); const ampm = at[3]?.toLowerCase();
    if (ampm === 'pm' && hour < 12) hour += 12;
    if (ampm === 'am' && hour === 12) hour = 0;
    const d = new Date(now); d.setHours(hour, minute, 0, 0);
    if (d <= now) d.setDate(d.getDate() + 1);
    if (d.getTime() - now.getTime() <= 8 * 86_400_000) return d.getTime();
  }
  return now.getTime() + budgetConfig().windowHours * 3_600_000;
}

export function startCooldown(board, agent, text, resetAt = null) {
  // The agent's own reset time wins over reading the text (even if it already passed: then the limit is over).
  const until = resetAt ? Math.max(resetAt, Date.now()) : parseReset(text);
  board.setting(`cooldown:${agent}`, String(until));
  board.setting(`cooldown_reason:${agent}`, '');
  board.setting(`cooldown_at:${agent}`, String(Date.now()));
  return until;
}

// A pause for another reason (the plan does not allow it, no login): nothing is sent to that account for `ms`.
export function pauseAccount(board, id, ms, reason) {
  const until = Date.now() + ms;
  board.setting(`cooldown:${id}`, String(until));
  board.setting(`cooldown_reason:${id}`, reason);
  board.setting(`cooldown_at:${id}`, String(Date.now()));
  return until;
}

// The account a run spends: the one chosen on purpose (if it is of that agent), else the agent's first usable one, else
// its first one even if turned off.
export function pickAccount(board, { agent, preferred = null } = {}) {
  const chosen = preferred ? findAccount(preferred) : null;
  if (chosen && chosen.agent === agent && !signedOut(chosen)) return chosen;
  return usableAccounts(agent)[0] ?? accountsOf(agent)[0] ?? null;
}

// Why a chat turn cannot use this account right now, or null: a pause (usage limit, a model's limit) or the real-usage
// brake. The launch counts are for tasks and do not apply to a chat's answers.
export function chatBlock(board, id, model = null) {
  const until = cooldownUntil(board, id) || modelLimitUntil(board, id, model);
  if (until) return { paused: until, reason: tr('msg.budget.noQuota', { name: nameOf(id), time: untilText(until) }) };
  const brake = usageBrake(board, id);
  return brake ? { paused: brake.paused ?? brake.resetAt ?? null, reason: brake.reason, brake: true } : null;
}

// The account a chat turn runs on. fixed: that account and no other, ever: when it cannot take the turn the answer is a
// `problem` (never another account): { kind: 'gone' | 'nosession' | 'limit', account, until?, reason?, other? } with `other`
// the id of an account of the agent that could take the turn (for «Usar otra»). The brake (90 % of the real window) is
// not a problem for a fixed chat: the message goes with a warning, as it always did.
// Automatic: stays on its account while it can take the turn; otherwise it moves to the usable account of the agent with the
// most room (`switched` says from where), unless continuity.switchAccount is off. When no account can, it stays where it is.
// → { acc, problem, switched }
export function resolveAccount(board, { agent, account = null, fixed = false, model = null } = {}) {
  const usable = usableAccounts(agent);
  const known = account ? findAccount(account) : null;
  const mine = known && known.agent === agent ? known : null;
  if (fixed && account) {
    if (!mine) return { acc: null, problem: { kind: 'gone', account }, switched: null };
    if (!usable.some((a) => a.id === mine.id)) return { acc: mine, problem: { kind: 'nosession', account: mine.id }, switched: null };
    const block = chatBlock(board, mine.id, model);
    if (block && !block.brake) {
      const other = rankAccounts(board, usable.filter((a) => a.id !== mine.id), model).find((r) => !chatBlock(board, r.account, model));
      return { acc: mine, problem: { kind: 'limit', account: mine.id, until: block.paused, reason: block.reason, other: other?.account ?? null }, switched: null };
    }
    return { acc: mine, problem: null, switched: null };
  }
  const current = mine && usable.some((a) => a.id === mine.id) ? mine : null;
  if (current && !chatBlock(board, current.id, model)) return { acc: current, problem: null, switched: null };
  const stay = ctx.config?.continuity?.switchAccount === false;
  if (current && stay) return { acc: current, problem: null, switched: null };
  const best = rankAccounts(board, usable, model).find((r) => !chatBlock(board, r.account, model));
  const chosen = best ? findAccount(best.account) : current ?? usable[0] ?? accountsOf(agent)[0] ?? null;
  return { acc: chosen, problem: null, switched: account && chosen && chosen.id !== account ? { from: account, why: current ? chatBlock(board, current.id, model) : null } : null };
}

// The chat line for a fixed chat's problem (resolveAccount) and for an automatic chat that moved to another account.
export function accountProblemText(p) {
  const name = nameOf(p.account);
  if (p.kind === 'gone') return tr('msg.acct.gone', { account: p.account });
  if (p.kind === 'nosession') return tr('msg.acct.nosession', { account: name });
  if (p.kind === 'identity' || p.kind === 'identityNoMail' || p.kind === 'identityUnknown') return tr({ identity: 'msg.acct.identityMismatch', identityNoMail: 'msg.acct.identityNoMail', identityUnknown: 'msg.acct.identityUnknown' }[p.kind], { account: name });
  return p.until ? tr('msg.acct.limit', { account: name, time: untilText(p.until) }) : tr('msg.acct.limitNoTime', { account: name });
}
export function accountSwitchText(sw, to) {
  const toName = to?.label ?? to?.id ?? '';
  if (!findAccount(sw.from) || !sw.why) return tr('msg.acct.switchedGone', { to: toName, from: sw.from });
  if (sw.why?.paused) return tr('msg.acct.switchedLimit', { to: toName, from: nameOf(sw.from), time: untilText(sw.why.paused) });
  return tr('msg.acct.switchedBrake', { to: toName, from: nameOf(sw.from) });
}

// What one turn spent (usage_ledger; the day in the owner's time zone). usage: what the agent reported ({ inputTokens,
// outputTokens, costUsd } or the snake_case names); one turn per call unless usage.userTurns says.
// Claude's costUsd is a running total of its session (usage.costCumulative), so the row keeps the difference from the last
// total seen for the same chat or session and Claude session: a total that is lower (a /clear) counts whole, and the first
// total of a Claude session counts whole (its total starts at zero, so that is exact). A chat from before totals were kept
// takes its last raw spend as the base, an estimate. Claude's input also holds what it wrote to the cache.
export function recordSpend(board, { account = null, conversation = null, session = null, task = null, usage = {} } = {}) {
  const at = new Date();
  const day = localDay(at, ownerTz(ctx.config));
  const u = usage ?? {};
  const n = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);
  const sessionId = session == null ? null : String(session);
  const conversationId = conversation == null ? null : Number(conversation);
  const written = n(u.cacheWriteTokens ?? u.cache_write_tokens ?? u.cache_creation_input_tokens);
  const input = n(u.tokens_in ?? u.input_tokens ?? u.inputTokens);
  const tokensIn = input == null && written == null ? null : (input ?? 0) + (written ?? 0);
  let usd = n(u.usd ?? u.cost_usd ?? u.costUsd); let total = null; const scope = u.costScope == null ? null : String(u.costScope);
  try {
    // A zero is what a failed start reports, not a real total: it neither counts nor becomes the base of the next turn.
    if (u.costCumulative && usd != null && usd > 0) {
      const where = sessionId != null ? 'session_id = ?' : 'session_id IS NULL AND conversation_id = ?';
      const key = sessionId ?? conversationId;
      let base = 0;
      if (key != null) {
        // Other Claude processes record under the same session id (the side chat, the suggestions), each with its own total:
        // the base is the last total of this scope, not the last row.
        const last = board.one(`SELECT cost_total FROM usage_ledger WHERE ${where} AND cost_scope IS ? AND cost_total IS NOT NULL ORDER BY id DESC LIMIT 1`, key, scope);
        if (last) base = Number(last.cost_total);
        // rows from before the totals were kept hold the raw total: the last one is the base, but only when no row has a total
        else if (!board.one(`SELECT 1 AS x FROM usage_ledger WHERE ${where} AND cost_total IS NOT NULL LIMIT 1`, key)) base = Number(board.one(`SELECT usd FROM usage_ledger WHERE ${where} AND usd IS NOT NULL ORDER BY id DESC LIMIT 1`, key)?.usd) || 0;
      }
      total = usd; usd = total >= base ? total - base : total;
    } else if (u.costCumulative) usd = null;
    board.run('INSERT INTO usage_ledger (at, day, account_id, conversation_id, session_id, task_id, turns, tokens_in, tokens_out, usd, tokens_cache, cost_total, cost_scope) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      at.toISOString(), day, account, conversationId, sessionId, task == null ? null : Number(task),
      n(u.userTurns) ?? 1, tokensIn, n(u.tokens_out ?? u.output_tokens ?? u.outputTokens), usd, n(u.tokens_cache ?? u.cacheReadTokens ?? u.cache_read_tokens ?? u.cache_read_input_tokens), total, total == null ? null : scope);
  } catch { /* a database before 3.6 */ }
  return { day };
}

// what was spent in the last `days` days, for the usage page: by day (every day, also the empty ones), by agent
// and by model. From usage_ledger: the agent is the account's; the model, the one of the chat or task the turn was in.
export function usageHistory(board, { days = 30, now = new Date() } = {}) {
  const tz = ownerTz(ctx.config);
  // Step back by calendar days from today's local date, not by 24 h: in the 30 days after clocks go back, 24 h steps
  // from a late-evening `now` land twice on the same local day and the page showed 29 days.
  const [y, m, d] = localDay(now, tz).split('-').map(Number);
  const list = Array.from({ length: days }, (_, i) => new Date(Date.UTC(y, m - 1, d - (days - 1 - i))).toISOString().slice(0, 10));
  const agentOf = new Map(accounts().map((a) => [a.id, a.agent]));
  const rows = board.all(`SELECT u.day, u.account_id AS account, u.turns, u.tokens_in AS tin, u.tokens_out AS tout, u.tokens_cache AS tcache, u.usd,
      COALESCE(s.agent, t.assigned_to, t.agent, c.agent) AS agent, COALESCE(s.model, t.model, c.model) AS model
    FROM usage_spend u LEFT JOIN sessions s ON s.id = u.session_id LEFT JOIN tasks t ON t.id = u.task_id LEFT JOIN conversations c ON c.id = u.conversation_id
    WHERE u.day >= ? AND u.day <= ?`, list[0], list.at(-1));
  const zero = () => ({ usd: 0, tokensIn: 0, tokensOut: 0, turns: 0 });
  const add = (into, r) => { into.usd += r.usd ?? 0; into.tokensIn += r.tin ?? 0; into.tokensOut += r.tout ?? 0; into.turns += r.turns ?? 0; return into; };
  const byDay = new Map(list.map((d) => [d, { day: d, ...zero() }]));
  const byAgent = new Map(); const byModel = new Map(); const total = zero();
  // Added next to the rest, not inside it: tokens read from the cache (when the agent says) and each day by agent, for the
  // stacked bars of the usage page. The shapes above stay as they were for the linked phone.
  const cache = { total: 0, days: new Map(list.map((d) => [d, { day: d, tokensCache: 0, agents: {} }])) };
  for (const r of rows) {
    const agent = agentOf.get(r.account) ?? r.agent ?? 'claude';
    const day = cache.days.get(r.day);
    if (day) { const a = (day.agents[agent] ??= { tokensIn: 0, tokensOut: 0, tokensCache: 0, usd: 0, turns: 0 }); a.tokensIn += r.tin ?? 0; a.tokensOut += r.tout ?? 0; a.tokensCache += r.tcache ?? 0; a.usd += r.usd ?? 0; a.turns += r.turns ?? 0; day.tokensCache += r.tcache ?? 0; }
    cache.total += r.tcache ?? 0;
    add(total, r); add(byDay.get(r.day) ?? { ...zero() }, r);
    add(byAgent.get(agent) ?? byAgent.set(agent, { agent, ...zero() }).get(agent), r);
    const key = `${agent}\0${r.model ?? ''}`;
    add(byModel.get(key) ?? byModel.set(key, { agent, model: r.model ?? null, account: r.account ?? null, ...zero() }).get(key), r);
  }
  const most = (a, b) => b.usd - a.usd || (b.tokensIn + b.tokensOut) - (a.tokensIn + a.tokensOut);
  return { from: list[0], to: list.at(-1), days: [...byDay.values()], agents: [...byAgent.values()].sort(most), models: [...byModel.values()].sort(most), total, tokensCache: cache.total, byDay: [...cache.days.values()] };
}

// The ledger as flat records for the filters of the usage page: one per day, account and chat, task or agent session.
// Agent, model and project come from what the turn was in; rows from before an account, project or title was recorded
// The models each agent ran most in the last `days` days on this PC, most used first (by turns, then tokens):
// { agent: [model id, …] }. The model selector puts them on top of each agent. Same sources as usageHistory.
export function modelUse(board, { days = 30, now = new Date() } = {}) {
  const tz = ownerTz(ctx.config);
  const [y, m, d] = localDay(now, tz).split('-').map(Number);
  const iso = (back) => new Date(Date.UTC(y, m - 1, d - back)).toISOString().slice(0, 10);
  const agentOf = new Map(accounts().map((a) => [a.id, a.agent]));
  const rows = board.all(`SELECT u.account_id AS account, SUM(u.turns) AS turns, SUM(COALESCE(u.tokens_in, 0) + COALESCE(u.tokens_out, 0)) AS tokens,
      COALESCE(s.agent, t.assigned_to, t.agent, c.agent) AS agent, COALESCE(s.model, t.model, c.model) AS model
    FROM usage_spend u LEFT JOIN sessions s ON s.id = u.session_id LEFT JOIN tasks t ON t.id = u.task_id LEFT JOIN conversations c ON c.id = u.conversation_id
    WHERE u.day >= ? AND u.day <= ? GROUP BY 1, 4, 5`, iso(days - 1), iso(0));
  const sums = new Map();
  for (const r of rows) {
    const agent = agentOf.get(r.account) ?? r.agent ?? 'claude';
    const key = `${agent}\0${r.model ?? ''}`;
    const sum = sums.get(key) ?? sums.set(key, { agent, model: r.model ?? '', turns: 0, tokens: 0 }).get(key);
    sum.turns += r.turns ?? 0; sum.tokens += r.tokens ?? 0;
  }
  const out = {};
  for (const x of [...sums.values()].filter((x) => x.turns > 0 || x.tokens > 0).sort((a, b) => b.turns - a.turns || b.tokens - a.tokens)) (out[x.agent] ??= []).push(x.model);
  return out;
}

// keep '' there and the page names them («Cuenta principal», «Sin proyecto»). `days` counts back from today.
export function usageRecords(board, { days = 30, now = new Date() } = {}) {
  const tz = ownerTz(ctx.config);
  const [y, m, d] = localDay(now, tz).split('-').map(Number);
  const iso = (back) => new Date(Date.UTC(y, m - 1, d - back)).toISOString().slice(0, 10);
  const from = iso(days - 1); const to = iso(0);
  const agentOf = new Map(accounts().map((a) => [a.id, a.agent]));
  const rows = board.all(`SELECT u.day, u.account_id AS account, u.conversation_id AS conv, u.session_id AS session, u.task_id AS task,
      SUM(u.turns) AS turns, SUM(u.tokens_in) AS tin, SUM(u.tokens_out) AS tout, SUM(u.tokens_cache) AS tcache, SUM(u.usd) AS usd,
      MAX(COALESCE(s.agent, t.assigned_to, t.agent, c.agent)) AS agent, MAX(COALESCE(s.model, t.model, c.model)) AS model,
      MAX(COALESCE(t.project, s.project, c.project, '')) AS project, MAX(t.title) AS ttitle, MAX(s.title) AS stitle, MAX(c.title) AS ctitle
    FROM usage_spend u LEFT JOIN sessions s ON s.id = u.session_id LEFT JOIN tasks t ON t.id = u.task_id LEFT JOIN conversations c ON c.id = u.conversation_id
    WHERE u.day >= ? AND u.day <= ? GROUP BY u.day, u.account_id, u.conversation_id, u.session_id, u.task_id`, from, to);
  const records = rows.map((r) => {
    const kind = r.task != null ? 'task' : r.session ? 'session' : r.conv != null ? 'chat' : 'other';
    const id = kind === 'task' ? r.task : kind === 'session' ? r.session : kind === 'chat' ? r.conv : null;
    return {
      day: r.day, account: r.account ?? '', agent: agentOf.get(r.account) ?? r.agent ?? 'claude', model: r.model ?? '', project: r.project ?? '',
      kind, id, title: (kind === 'task' ? r.ttitle : kind === 'session' ? r.stitle : r.ctitle) ?? '',
      turns: r.turns ?? 0, tokensIn: r.tin ?? 0, tokensOut: r.tout ?? 0, tokensCache: r.tcache ?? 0, usd: r.usd ?? 0
    };
  }).filter((r) => r.tokensIn + r.tokensOut + r.tokensCache || r.usd || r.turns);
  return { from, to, records };
}
