// the brains the user can pick for a chat (agent + model), for the selector under the message box: the installed and
// enabled agents with an account, each with its models. The models are the configured ones plus those the agent itself
// reports, kept in settings models:<agent>: asked to the agent in the background (discoverModels: at start once every
// 12 h, when «Comprobar» is pressed, and when the selector wants an agent that has none yet) and when a session starts
// (Codex model/list, the ACP agents' model option).
// heavy: models that use the quota faster (heavyModels of each agent, or a known heavy family); usage: how much of its
// window each account has used, as the agent reports it.
import fs from 'node:fs';
import { ctx, tr } from '../../platform/context.mjs';
import { AGENT_IDS, AGENT_LABELS } from '../../platform/config-file.mjs';
import { installed, discoverModels } from '../../agents/index.mjs';
import { usableAccounts, accountsOf, signedOut } from '../../domain/usage/accounts.mjs';
import { markOf } from '../../shared/account-marks.mjs';
import { usageReport, canLaunch, modelLimits, cooldownUntil, modelUse } from '../../domain/usage/budget.mjs';
import { cursorShownName } from '../../agents/cursor.mjs';
import { classifyModels, versionOf, MODEL_ID } from '../../shared/model-facts.mjs';
import { REASONING_LEVELS, USUAL_LEVELS, knownLevels, nearestLevel } from '../../shared/reasoning-levels.mjs';
export { REASONING_LEVELS, nearestLevel };
// The levels a model takes, from the catalog (what its agent listed); without a figure, the usual three.
export function levelsOf(catalog, agent, model, account = null) {
  const a = (catalog ?? []).find((x) => x.id === agent);
  const list = [...((account && a?.accountModels?.[account]) || []), ...(a?.models ?? [])];
  const m = list.find((x) => x.id === (model ?? '')) ?? (model ? null : list.find((x) => x.id === ''));
  if (m?.efforts?.length) return m.efforts;
  // Cursor picks the effort through the model variant, not through a setting: without a list it offers none.
  return agent === 'cursor' ? [] : USUAL_LEVELS;
}
export const MODELS_EVERY = 12 * 3_600_000; // how often an agent is asked again for its models
// an agent that did not answer (Cursor without a login, a broken CLI) is not started again on its own for a week:
// before, it was started at every Orb start and every hour the selector looked. «Comprobar», a new login or an install
// ask again at once (force).
export const NO_ANSWER_WAIT = 7 * 24 * 3_600_000;

// Models an agent reported itself (the last list wins): its own names (label), which one it uses by default (default) and,
// for an alias, the model it stands for (resolved). Returns whether the list changed (the window is told so).
// kept per account (models:<account id>): two subscriptions of one agent can offer different models (Codex Go and
// Pro). The default account's id is the agent's, so its list keeps the key it always had.
export function rememberModels(board, agent, list, account = agent) {
  if (!AGENT_IDS.includes(agent) || !Array.isArray(list)) return false;
  if (account !== agent && !usableAccounts(agent).some((a) => a.id === account)) account = agent;
  const seen = new Set(); let marked = false;
  const clean = [];
  for (const raw of list) {
    const m = typeof raw === 'string' ? { id: raw } : raw;
    if (!MODEL_ID.test(m?.id ?? '') || seen.has(m.id)) continue;
    seen.add(m.id);
    // Names only (they reach the assistant's instructions): letters, digits, spaces and a few signs; nothing that reads
    // as a sentence of instructions survives the 40-character cap.
    const label = String(m.label ?? m.id).replace(/[^\p{L}\p{N} ._()+\-/:,]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 40) || m.id;
    const item = { id: m.id, label };
    if (m.default && !marked) { item.default = true; marked = true; }
    if (typeof m.resolved === 'string' && m.resolved !== m.id && MODEL_ID.test(m.resolved)) item.resolved = m.resolved;
    // the reasoning levels the agent says the model takes (only the ones Orb knows).
    if (Array.isArray(m.efforts)) { const e = knownLevels(m.efforts); if (e.length) item.efforts = e; }
    // what the agent says about the model (shown, and where its kind comes from) and the model that replaces it.
    const description = String(m.description ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
    if (description) item.description = description;
    if (typeof m.upgrade === 'string' && MODEL_ID.test(m.upgrade)) item.upgrade = m.upgrade;
    clean.push(item);
    if (clean.length >= 40) break;
  }
  if (!clean.length) return false;
  board.setting(`models_at:${account}`, String(Date.now()));
  const next = JSON.stringify(clean);
  if (board.setting(`models:${account}`) === next) return false;
  board.setting(`models:${account}`, next);
  board.setting('models_rev', String(Date.now())); // a new list: the cached catalog is stale
  board.changed('models'); // the selector reads the catalog again
  return true;
}

// Asks an agent for its models in the background (one question at a time per agent). Without force, not when it answered
// in the last 12 h, nor in the week after it did not answer. Resolves with whether the list changed; never rejects.
const asking = new Map();
let serial = Promise.resolve();
export function refreshModels(board, agent, { force = false, log = () => {}, account = agent } = {}) {
  if (asking.has(account)) return asking.get(account);
  const now = Date.now();
  const answered = Number(board.setting(`models_at:${account}`) || 0);
  const tried = Number(board.setting(`models_try:${account}`) || 0);
  const unanswered = tried > answered; // the last question got no list
  if (!force && (now - answered < MODELS_EVERY || (unanswered && now - tried < NO_ANSWER_WAIT))) return Promise.resolve(false);
  if (!AGENT_IDS.includes(agent) || !ctx.config.agents?.[agent]?.enabled || !installed(agent)) return Promise.resolve(false);
  board.setting(`models_try:${account}`, String(now));
  // One agent at a time (each question starts that agent's program): never all of them at once at the first start.
  const job = (serial = serial.catch(() => null).then(() => discoverModels(agent, account)))
    .then((list) => { if (!list) { log(`modelos de ${account}: el agente no los ha dicho`); return false; } return rememberModels(board, agent, list, account); })
    .catch((error) => { log(`modelos de ${account}: ${error?.message ?? error}`); return false; })
    .finally(() => asking.delete(account));
  asking.set(account, job);
  return job;
}

// Every account of every enabled and installed agent, one after another (each one is a short process).
export async function refreshAllModels(board, options = {}) {
  let changed = false;
  for (const agent of AGENT_IDS) {
    if (!ctx.config.agents?.[agent]?.enabled) continue;
    for (const acc of usableAccounts(agent)) {
      try { changed = (await refreshModels(board, agent, { ...options, account: acc.id })) || changed; } catch { /* the next one */ }
    }
  }
  return changed;
}

// the name Cursor itself gave each model when it opened it (its «init» line: «Claude Opus 5 300K High»), without
// the effort words. Its model list names some by another variant («Claude Opus 5 1M») than the one it really opens.
function cursorSeenNames(board) {
  const out = {};
  const rows = board.all(`SELECT s.model AS model, (SELECT body FROM session_items i WHERE i.session_id = s.id AND i.kind = 'status' AND i.body LIKE 'Cursor · %' ORDER BY i.id DESC LIMIT 1) AS body
    FROM sessions s WHERE s.agent = 'cursor' AND s.model IS NOT NULL AND s.model <> '' ORDER BY s.updated_at DESC LIMIT 80`);
  for (const r of rows) {
    const name = typeof r.body === 'string' ? cursorShownName(r.body.replace(/^Cursor · /, '')) : '';
    if (name && !out[r.model] && name.toLowerCase() !== String(r.model).toLowerCase()) out[r.model] = name.slice(0, 40);
  }
  return out;
}
// Each model of a list with the moment its usage comes back, when the account ran out of it (limitedUntil).
const withLimits = (board, account, list) => { const lim = modelLimits(board, account); return Object.keys(lim).length ? list.map((m) => (m.id && lim[m.id] ? { ...m, limitedUntil: lim[m.id] } : m)) : list; };

// The models most run per agent over the last 30 days. The catalog is read again on every change of the board and this
// scans the usage rows, so it is kept for a minute; a failure (a database before the usage tables) means no history.
let useMemo = { board: null, at: 0, value: {} };
function recentUse(board) {
  if (useMemo.board === board && Date.now() - useMemo.at < 60_000) return useMemo.value;
  let value = {};
  try { value = modelUse(board, { days: 30 }); } catch { /* no usage history yet */ }
  useMemo = { board, at: Date.now(), value };
  return value;
}

// discover: the agents with no models known yet are asked in the background (the window hears when they answer).
export function modelCatalog(board, { discover = false, log } = {}) {
  const c = ctx.config;
  const used = recentUse(board);
  const usage = Object.fromEntries(usageReport(board).map((u) => [u.account, u.real?.utilization ?? null]));
  const out = [];
  for (const agent of [...new Set([...(c.agentOrder ?? []), ...AGENT_IDS])]) {
    const cfg = c.agents?.[agent];
    if (!cfg?.enabled || !usableAccounts(agent).length || !installed(agent)) continue;
    let known = board.settingJson(`models:${agent}`) ?? [];
    if (discover && !known.length) refreshModels(board, agent, { log });
    if (agent === 'cursor' && known.length) { try { const seen = cursorSeenNames(board); known = known.map((m) => (seen[m.id] ? { ...m, label: seen[m.id] } : m)); } catch { /* the names of its list */ } }
    const accounts = usableAccounts(agent);
    const all = accountsOf(agent);
    // another account with its own list (another plan) gets its own models; the others use the agent's.
    const accountModels = {};
    for (const acc of accounts) {
      if (acc.id === agent) continue;
      const own = board.settingJson(`models:${acc.id}`);
      if (own?.length) accountModels[acc.id] = withLimits(board, acc.id, buildModels(agent, cfg, own));
      else if (discover) refreshModels(board, agent, { log, account: acc.id });
    }
    out.push({
      id: agent, label: AGENT_LABELS[agent] ?? agent, defaultModel: cfg.defaultModel || '', strengths: cfg.strengths ?? '', used: used[agent] ?? [],
      models: withLimits(board, agent, buildModels(agent, cfg, known)), accountModels, accounts: accounts.map((a) => accountEntry(board, a, usage, all)), unusable: unusableAccounts(agent, accounts, usage, all, board)
    });
  }
  return out;
}

// An account as the selector shows it: its mark (the colour follows its place among the agent's accounts, so it is the same
// everywhere), how much of its window is used and until when it is at its limit.
function accountEntry(board, acc, usage, all) {
  const until = cooldownUntil(board, acc.id) || null;
  return { id: acc.id, label: acc.label, ...markOf(acc, all.findIndex((x) => x.id === acc.id)), usage: usage[acc.id] ?? null, ...(until ? { limitedUntil: until } : {}), state: 'ok' };
}

// The accounts that cannot take work, with the reason, so the selector shows them dimmed instead of hiding them.
function unusableAccounts(agent, usable, usage, all, board) {
  return all.filter((a) => !usable.some((u) => u.id === a.id)).map((a) => {
    const reason = a.enabled === false || !ctx.config.agents[agent]?.enabled ? 'off' : a.home && !fs.existsSync(a.home) ? 'nofolder' : signedOut(a) ? 'nosession' : 'off';
    return { ...accountEntry(board, a, usage, all), state: reason, reason: tr(`acct.reason.${reason}`) };
  });
}

// The models of one list as the selector shows them. Claude: the labelled ids of the assistant's models first (Sonnet 5.5,
// Opus 5.5…), then the ones Claude Code offers and its aliases. The others: first their own default (named after the
// model the agent says it uses).
function buildModels(agent, cfg, known) {
  const labelled = agent === 'claude' ? (ctx.config.orchestrator?.models ?? []) : [];
  const usual = known.find((m) => m.default);
  const seen = new Set(); const stands = new Set();
  const models = agent === 'claude' ? [] : [{ id: '', label: usual?.label ?? '', defaultOf: usual?.label ?? null, heavy: false, ...(usual?.efforts ? { efforts: usual.efforts } : {}) }];
  const rows = [];
  for (const m of [...labelled, ...known, ...(cfg.models ?? []).map((id) => ({ id }))]) {
    // An alias (sonnet, opus…) already offered by its full id is not listed twice.
    if (!m?.id || seen.has(m.id) || (/^(sonnet|opus|haiku)$/.test(m.id) && labelled.some((l) => l.id.includes(m.id)))) continue;
    if (m.resolved && (seen.has(m.resolved) || stands.has(m.resolved))) continue;
    seen.add(m.id); if (m.resolved) stands.add(m.resolved);
    // the reasoning levels of the model (as the agent listed it, also under its full id); unknown: the usual three.
    const listed = known.find((k) => k.id === m.id || (m.resolved && k.resolved === m.resolved) || k.resolved === m.id || (k.id && m.resolved === k.id));
    rows.push({ id: m.id, label: m.label ?? (/^[a-z]+$/.test(m.id) ? m.id[0].toUpperCase() + m.id.slice(1) : m.id), description: m.description ?? listed?.description, upgrade: m.upgrade ?? listed?.upgrade, efforts: m.efforts ?? listed?.efforts ?? null, default: Boolean(m.default) });
  }
  // the kind (light, balanced, heavy) and main/older of each model, from what its agent declares about it.
  for (const r of classifyModels(agent, rows, { heavyModels: cfg.heavyModels ?? [] })) {
    // The models the selector puts on top of an agent while it has no usage history: the assistant's own Claude models and the model Codex uses by default.
    const recommended = agent === 'claude' ? labelled.some((l) => l.id === r.id) : agent === 'codex' && Boolean(usual) && r.id === usual.id;
    models.push({ id: r.id, label: r.label, heavy: r.tier === 'heavy', tier: r.tier, main: r.main, ...(r.older ? { older: true } : {}), ...(r.description ? { description: r.description } : {}), ...(recommended ? { recommended: true } : {}), ...(r.efforts ? { efforts: r.efforts } : {}) });
  }
  return models;
}

// «Orb elige el modelo»: the model and reasoning for a task, from how hard it is (level, set by the assistant:
// simple / normal / complejo) and the «ahorro ↔ uso» slider (budget.profile). Light models for the simple, balanced for
// the everyday, the most capable for the hard ones, always the newest of each kind the agent offers. A heavy model only
// while the account has room for one; Fable last (it may need extra credits); Cursor keeps its own «Auto».
export const LEVELS = ['simple', 'normal', 'complejo'];
const TARGET = [['light', 'light', 'balanced'], ['light', 'balanced', 'balanced'], ['light', 'balanced', 'heavy'], ['balanced', 'balanced', 'heavy'], ['balanced', 'heavy', 'heavy']];
const REASONING = [['low', 'low', 'medium'], ['low', 'medium', 'medium'], ['low', 'medium', 'high'], ['medium', 'medium', 'high'], ['medium', 'high', 'high']];
const FALLBACK = { light: ['light', 'balanced', 'heavy'], balanced: ['balanced', 'heavy', 'light'], heavy: ['heavy', 'balanced', 'light'] };
// writes: the task changes code. Then never a light model (Haiku, mini…): a weak first version costs more in
// corrections than the model saves. Light stays for reading, reviewing and answering.
export function chooseModel(board, agent, level = 'normal', accountId = agent, { writes = false } = {}) {
  const li = LEVELS.includes(level) ? LEVELS.indexOf(level) : 1;
  const profile = [0, 1, 2, 3, 4].includes(ctx.config.budget?.profile) ? ctx.config.budget.profile : 2;
  let reasoning = REASONING[profile][li];
  // «high» waits for the user's approval when the policy says so: Orb never makes a task wait by choosing it itself.
  if (reasoning === 'high' && ctx.config.policy?.highNeedsApproval !== false) reasoning = 'medium';
  if (!(ctx.config.policy?.reasoning ?? ['low', 'medium', 'high']).includes(reasoning)) reasoning = 'medium';
  const base = { model: null, label: null, tier: null, reasoning, level: LEVELS[li], profile };
  if (agent === 'cursor') return base; // Cursor's «Auto» already chooses for each request
  const entry = modelCatalog(board).find((a) => a.id === agent);
  // never a model this account has no usage of now.
  const blocked = modelLimits(board, accountId);
  const models = (entry?.accountModels?.[accountId] ?? entry?.models ?? []).filter((m) => m.id && !blocked[m.id]);
  if (!models.length) return base;
  const rank = (a, b) => Number(/fable/i.test(a.id)) - Number(/fable/i.test(b.id)) || Number(Boolean(b.recommended)) - Number(Boolean(a.recommended)) || Number(b.main !== false) - Number(a.main !== false) || versionOf(b) - versionOf(a);
  let wanted = TARGET[profile][li];
  if (writes && wanted === 'light') wanted = 'balanced';
  let saving = null; // why the most capable model was not chosen, for the guide
  for (const tier of FALLBACK[wanted]) {
    const list = models.filter((m) => m.tier === tier).sort(rank);
    if (!list.length) continue;
    // The heavy one only if the account still has room for heavy work in this window; otherwise the next kind.
    if (tier === 'heavy' && wanted === 'heavy') {
      const can = canLaunch(board, accountId, list[0].id);
      if (!can.ok) { saving = { kind: can.kind ?? 'other', pct: can.pct ?? null, reason: can.reason ?? '' }; wanted = 'balanced'; continue; }
    }
    return { ...base, model: list[0].id, label: list[0].label, tier, ...(saving ? { saving } : {}) };
  }
  return base;
}
