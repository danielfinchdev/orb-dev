// Saving and checking the user's settings (orb.json) from the app: one list of what may be edited and one validation.
import fs from 'node:fs';
import path from 'node:path';
import { ctx, tr } from './context.mjs';
import { paths, writeJson } from './paths.mjs';
import { merge, AGENT_IDS, DEFAULT_CONFIG, storedConfig, isValidConfigFile } from './config-file.mjs';
import { switchableIds } from '../shared/rails-registry.mjs';
import { relabelEmptyLogs } from './journal-files.mjs';
import { inside as insideOf } from './fsx.mjs';
import { SKINS, FONTS, CODE_FONTS, CODE_THEMES, PALETTES, ACCENTS, CONTRASTS, migrateAppearance } from '../shared/appearance.mjs';
import { LANGUAGES } from '../shared/i18n-core.mjs';
import { ADAPTIVE_THEMES } from '../shared/music.mjs';
import { REASONING_LEVELS } from '../shared/reasoning-levels.mjs';
import { DICTATION_ENGINES } from '../shared/dictation.mjs';
import { ACCOUNT_COLORS, TAG_RE } from '../shared/account-marks.mjs';

// Settings saved from the app. Only known top-level keys are accepted.
// A connector's name as it goes into environment variable names (case does not count on Windows).
export const connectorKey = (name) => String(name ?? '').toLowerCase().replace(/[^a-z0-9_]/g, '_');
const EDITABLE = ['assistantName', 'userName', 'language', 'orchestrator', 'autoRun', 'maxParallel', 'perAgent', 'timeoutMinutes', 'agentOrder', 'agents', 'budget', 'policy', 'review', 'mcpServers', 'skills', 'projectRoots', 'ui', 'accounts', 'mobile', 'expert', 'browser', 'continuity', 'delegation', 'oneAtATime', 'approvalWaitMinutes', 'approvalWaitAction', 'permissions', 'rails', 'protected', 'backup', 'tz', 'setupPending', 'git', 'suggestNext', 'updates'];
// A `projects` scope written by hand that is not a list of texts: the texts are kept; with none left (or not a list at all)
// the entry reaches nobody, so it is turned off instead (an empty list would mean every project).
function tidyScope(entry) {
  if (!entry || typeof entry !== 'object' || entry.projects === undefined) return entry;
  const list = Array.isArray(entry.projects) ? entry.projects : null;
  const texts = list ? list.filter((p) => typeof p === 'string' && p) : [];
  if (list && texts.length === list.length) return entry;
  if (texts.length) return { ...entry, projects: texts };
  const { projects: _bad, ...bare } = entry;
  return { ...bare, enabled: false, scopeOff: true };
}
function tidyStored(stored) {
  const out = structuredClone(stored);
  if (out.ui !== undefined) out.ui = migrateAppearance(out.ui);
  for (const key of ['skills', 'mcpServers']) if (Array.isArray(out[key])) out[key] = out[key].map(tidyScope);
  const rounds = out.budget?.maxFixRounds;
  if (rounds != null && !(Number.isInteger(rounds) && rounds >= 0 && rounds <= 10)) {
    const n = Number(rounds);
    out.budget.maxFixRounds = Number.isFinite(n) && n >= 0 ? Math.min(10, Math.floor(n)) : DEFAULT_CONFIG.budget.maxFixRounds;
  }
  // rails: a core or unknown id and any entry that is not {enabled: boolean} is ignored by the code, so it is dropped.
  if (out.rails !== undefined) {
    const ok = switchableIds();
    const valid = out.rails && typeof out.rails === 'object' && !Array.isArray(out.rails) ? out.rails : {};
    out.rails = Object.fromEntries(Object.entries(valid).filter(([id, v]) => ok.includes(id) && v && typeof v === 'object' && !Array.isArray(v) && typeof v.enabled === 'boolean'));
  }
  return out;
}
export function saveConfig(patch) {
  const unknown = Object.keys(patch ?? {}).filter((k) => !EDITABLE.includes(k));
  if (unknown.length) throw new Error(tr('msg.ctx.unknownSettings', { unknown: unknown.join(', ') }));
  // Only what the patch brings is validated strictly: values a hand-edited orb.json holds that the code tolerates
  // (an out-of-range round limit, a malformed rails entry) are repaired first so they cannot block saving something else.
  const next = merge(tidyStored(ctx.config), patch);
  validateConfig(next);
  // the last good file, for loadConfig to fall back on if the next write is ever damaged
  // (only a file that is itself good: a broken one that could not be moved aside must never replace the good copy)
  if (isValidConfigFile(ctx.paths.config)) { try { fs.copyFileSync(ctx.paths.config, `${ctx.paths.config}.bak`); } catch { /* the copy is a convenience */ } }
  writeJson(ctx.paths.config, storedConfig(next));
  if (next.language !== ctx.config.language) relabelEmptyLogs(ctx.home, ctx.config, next);
  ctx.config = next;
  return next;
}

// An account's login folder holds that subscription's credentials: never where agents work (the assistant's folder, a
// project, the allowed roots) and never on a network share. Only the app's own core/cuentas is fine inside the folder.
export function checkAccountHome(home, c = ctx.config, projects = []) {
  const raw = String(home);
  if (/^(\\\\|\/\/)/.test(raw)) throw new Error(tr('msg.ctx.accountNet'));
  const norm = (p) => path.resolve(p).toLowerCase().replace(/[\\/]+$/, '');
  const target = norm(raw);
  const inside = (dir) => { const d = norm(dir); return target === d || target.startsWith(d + path.sep); };
  if (ctx.home && inside(ctx.home) && !inside(path.join(ctx.paths?.internal ?? paths(ctx.home).internal, 'cuentas'))) throw new Error(tr('msg.ctx.accountInHome'));
  for (const dir of [...(c?.projectRoots ?? []), ...projects]) if (dir && inside(dir)) throw new Error(tr('msg.ctx.accountInDir', { dir }));
}

export function validateConfig(c) {
  const int = (v, min, max, name) => { if (!Number.isInteger(v) || v < min || v > max) throw new Error(tr('msg.ctx.numRange', { name, min, max })); };
  int(c.maxParallel, 1, 10, 'maxParallel'); int(c.perAgent, 1, 5, 'perAgent'); int(c.timeoutMinutes, 5, 600, 'timeoutMinutes');
  if (c.budget?.windowHours !== undefined) int(c.budget.windowHours, 1, 24, 'budget.windowHours');
  if (c.ui?.dictation !== undefined && !DICTATION_ENGINES.includes(c.ui.dictation)) throw new Error(tr('msg.ctx.badDictation'));
  if (c.ui?.handyAtStart !== undefined && typeof c.ui.handyAtStart !== 'boolean') throw new Error(tr('msg.ctx.badDictation'));
  if (c.ui?.lockMinutes !== undefined) int(c.ui.lockMinutes, 1, 240, 'ui.lockMinutes');
  if (!String(c.assistantName ?? '').trim()) throw new Error(tr('msg.ctx.needName'));
  if (!Object.keys(LANGUAGES).includes(c.language)) throw new Error(tr('msg.ctx.badLanguage'));
  for (const id of AGENT_IDS) {
    const a = c.agents?.[id]; if (!a) throw new Error(tr('msg.ctx.missingAgentCfg', { id }));
    if (!Array.isArray(a.models) || a.models.some((m) => typeof m !== 'string' || !/^[A-Za-z0-9][\w.:\-/[\]=,@]{0,79}$/.test(m))) throw new Error(tr('msg.ctx.badModels', { id }));
    if (a.path) {
      // A hand-set program path must be a real executable file (on Windows an .exe: .cmd/.bat would need a shell).
      if (typeof a.path !== 'string' || !path.isAbsolute(a.path)) throw new Error(tr('msg.ctx.pathAbs', { id }));
      // ACP agents installed with npm may point to their script (Orb runs it with node, never through a shell).
      const script = !['claude', 'codex', 'cursor'].includes(id) && /\.(c|m)?js$/i.test(a.path);
      if (process.platform === 'win32' && !/\.exe$/i.test(a.path) && !script) throw new Error(tr('msg.ctx.pathExe', { id }));
      let st; try { st = fs.statSync(a.path); } catch { throw new Error(tr('msg.ctx.pathMissing', { path: a.path })); }
      if (!st.isFile()) throw new Error(tr('msg.ctx.pathNotFile', { id }));
    }
  }
  const o = c.orchestrator ?? {};
  if (!Array.isArray(o.models) || !o.models.length || o.models.some((m) => !/^[\w.:-]{1,80}$/.test(m?.id ?? '') || typeof m.label !== 'string')) throw new Error(tr('msg.ctx.badAssistantModels'));
  // the brain can be any agent. With Claude, one of the assistant's models (or an alias); with the others, any model id
  // (empty = the one configured in the agent itself).
  const brain = o.agent || 'claude';
  if (!AGENT_IDS.includes(brain)) throw new Error(tr('msg.ctx.missingAgentCfg', { id: brain }));
  if (brain === 'claude' && !o.models.some((m) => m.id === o.model) && !/^(sonnet|opus|haiku)$/.test(o.model ?? '')) throw new Error(tr('msg.ctx.assistantModelOneOf', { labels: o.models.map((m) => m.label).join(', ') }));
  if (brain !== 'claude' && o.model && !/^[A-Za-z0-9][\w.:\-/[\]=,@]{0,79}$/.test(o.model)) throw new Error(tr('msg.ctx.badModels', { id: brain }));
  if (!REASONING_LEVELS.includes(o.reasoning)) throw new Error(tr('msg.ctx.badReasoning'));
  if (typeof o.orchestrate !== 'boolean') throw new Error(tr('msg.ctx.orchestrateBool'));
  int(o.maxTurns, 2, 200, 'maxTurns');
  if (o.parallel !== undefined) int(o.parallel, 1, 6, 'parallel'); // conversations answered at the same time
  if (o.account && !(c.accounts ?? []).some((a) => a.id === o.account && a.agent === brain)) throw new Error(tr('msg.ctx.assistantNeedsClaude'));
  if (c.mobile) {
    if (typeof c.mobile.enabled !== 'boolean') throw new Error(tr('msg.ctx.mobileBool'));
    int(c.mobile.port, 1024, 65535, tr('msg.ctx.mobilePort'));
    for (const k of ['wifi', 'tailscale', 'screenshot']) if (c.mobile[k] !== undefined && typeof c.mobile[k] !== 'boolean') throw new Error(tr('msg.ctx.mobileBool'));
  }
  if (!Array.isArray(c.accounts)) throw new Error(tr('msg.ctx.accountsList'));
  const ids = new Set();
  for (const a of c.accounts) {
    if (!/^[a-z0-9-]{1,40}$/.test(a?.id ?? '') || ids.has(a.id)) throw new Error(tr('msg.ctx.accountId', { id: a?.id }));
    ids.add(a.id);
    if (!AGENT_IDS.includes(a.agent)) throw new Error(tr('msg.ctx.accountAgent', { id: a.id }));
    if (typeof a.label !== 'string' || !a.label.trim() || a.label.length > 60) throw new Error(tr('msg.ctx.accountName', { id: a.id }));
    if ((a.tag !== undefined && !(typeof a.tag === 'string' && TAG_RE.test(a.tag))) || (a.color !== undefined && !ACCOUNT_COLORS.includes(a.color))) throw new Error(tr('msg.ctx.accountMark', { id: a.id }));
    if (a.home && (typeof a.home !== 'string' || !path.isAbsolute(a.home))) throw new Error(tr('msg.ctx.accountHomeAbs', { label: a.label }));
    if (a.home) checkAccountHome(a.home, c);
    if (a.agent === 'cursor' && a.home) throw new Error(tr('msg.ctx.cursorFixed'));
  }
  if (c.accounts.filter((a) => a.agent === 'cursor').length > 1) throw new Error(tr('msg.ctx.cursorOne'));
  const homes = c.accounts.filter((a) => a.home).map((a) => path.resolve(a.home).toLowerCase());
  if (new Set(homes).size !== homes.length) throw new Error(tr('msg.ctx.sameHome'));
  if (!Array.isArray(c.mcpServers)) throw new Error(tr('msg.ctx.mcpList'));
  // Two names that give the same environment variable (git-hub and git_hub, GitHub and github on Windows) would
  // swap their tickets: refused.
  const envNames = new Set();
  for (const s of c.mcpServers) {
    if (!/^[a-z0-9_-]{1,40}$/i.test(s?.name ?? '') || s.name.toLowerCase() === 'orb') throw new Error(tr('msg.ctx.connectorName', { name: s?.name }));
    const envName = connectorKey(s.name);
    if (envNames.has(envName)) throw new Error(tr('msg.ctx.connectorClash', { name: s.name }));
    envNames.add(envName);
    if (typeof s.command !== 'string' || !s.command.trim()) throw new Error(tr('msg.ctx.connectorCommand', { name: s.name }));
    if (s.args && (!Array.isArray(s.args) || s.args.some((x) => typeof x !== 'string'))) throw new Error(tr('msg.ctx.connectorArgs', { name: s.name }));
  }
  // the projects a connector or a skill is limited to: a list of names, or absent (every project).
  for (const e of [...c.mcpServers, ...(Array.isArray(c.skills) ? c.skills : [])]) {
    if (e?.projects !== undefined && (!Array.isArray(e.projects) || e.projects.some((p) => typeof p !== 'string' || !p))) throw new Error(tr('msg.ctx.badAppearance', { name: `projects (${e.name})` }));
  }
  // the skills of core\skills that are on (src/domain/extensions/extensions.mjs).
  if (c.skills !== undefined && (!Array.isArray(c.skills) || c.skills.length > 500 || c.skills.some((s) => !/^[a-z0-9][a-z0-9-]{0,62}$/.test(s?.name ?? '') || typeof s.enabled !== 'boolean' || (s.source !== undefined && typeof s.source !== 'string')))) throw new Error(tr('msg.ctx.badAppearance', { name: 'skills' }));
  if (!['sistema', 'claro', 'oscuro'].includes(c.ui?.theme ?? 'sistema')) throw new Error(tr('msg.ctx.badTheme'));
  // visual theme, fonts and colours of code (src/shared/appearance.mjs).
  for (const [key, list] of [['skin', SKINS], ['font', FONTS], ['codeFont', CODE_FONTS], ['codeTheme', CODE_THEMES], ['palette', PALETTES], ['accent', ACCENTS], ['contrast', CONTRASTS]]) {
    if (c.ui?.[key] !== undefined && !list.includes(c.ui[key])) throw new Error(tr('msg.ctx.badAppearance', { name: `ui.${key}` }));
  }
  // continue tasks after a restart / at the reset, and delegation between agents (orb_delegate).
  const bool = (v, name) => { if (v !== undefined && typeof v !== 'boolean') throw new Error(tr('msg.ctx.boolean', { name })); };
  bool(c.continuity?.resumeAfterRestart, 'continuity.resumeAfterRestart'); bool(c.continuity?.resumeAtReset, 'continuity.resumeAtReset'); bool(c.continuity?.switchAccount, 'continuity.switchAccount');
  bool(c.suggestNext, 'suggestNext');
  bool(c.updates?.agents, 'updates.agents'); // Orb keeps the agents' programs up to date (true / missing)
  bool(c.delegation?.enabled, 'delegation.enabled'); bool(c.delegation?.trusted, 'delegation.trusted');
  // the background music (Windows; src/ui/lib/music.js; any other key, such as the source an earlier version saved, is ignored) and the games' own music (gameMusic: false = muted).
  const music = c.ui?.music;
  if (music !== undefined && (!music || typeof music !== 'object' || Array.isArray(music) || (music.on !== undefined && typeof music.on !== 'boolean')
    || (music.volume !== undefined && !(typeof music.volume === 'number' && music.volume >= 0 && music.volume <= 1))
    || (music.theme !== undefined && !ADAPTIVE_THEMES.includes(music.theme))
    || (music.reactive !== undefined && typeof music.reactive !== 'boolean')
    || (music.intensity !== undefined && !(typeof music.intensity === 'number' && music.intensity >= 0 && music.intensity <= 1)))) throw new Error(tr('msg.ctx.badAppearance', { name: 'ui.music' }));
  bool(c.ui?.gameMusic, 'ui.gameMusic');
  bool(c.setupPending, 'setupPending'); // the welcome is not over yet (src/ui/views/setup.jsx)
  bool(c.budget?.autoModel, 'budget.autoModel'); // Orb chooses each task's model (true / missing) or the agents' defaults
  bool(c.ui?.hideModelHelp, 'ui.hideModelHelp'); // «Guía de modelos» hidden from the selector
  bool(c.ui?.tourDone, 'ui.tourDone');
  bool(c.ui?.autoNoticed, 'ui.autoNoticed'); // the one notice about «Auto» was shown
  bool(c.ui?.recoveryNoticed, 'ui.recoveryNoticed'); // the one notice about the recovery code was shown // the guided tour was seen (or skipped) in this assistant folder
  if (c.delegation?.maxPerTask !== undefined) int(c.delegation.maxPerTask, 0, 20, 'delegation.maxPerTask');
  // «Una tarea cada vez» (no parallel work, not even in isolated copies) and how long a task's permission waits for
  // an answer before it is denied (0 = for ever).
  bool(c.oneAtATime, 'oneAtATime');
  // «Cosas que nadie toca»: up to 50 names, paths or containers (2-200 characters each).
  if (c.protected !== undefined && (!Array.isArray(c.protected) || c.protected.length > 50 || c.protected.some((x) => typeof x !== 'string' || x.trim().length < 2 || x.length > 200))) throw new Error(tr('msg.ctx.badAppearance', { name: 'protected' }));
  // backups (src/domain/data/backup.mjs): on/off, another folder (absolute), and whether project folders and the agents'
  // login folders go in too (both off). tz: the owner's time zone (the daily backup, the day of the usage ledger).
  if (c.backup !== undefined) {
    if (!c.backup || typeof c.backup !== 'object' || Array.isArray(c.backup)) throw new Error(tr('msg.ctx.badAppearance', { name: 'backup' }));
    bool(c.backup.enabled, 'backup.enabled'); bool(c.backup.projects, 'backup.projects'); bool(c.backup.accounts, 'backup.accounts');
    if (c.backup.folder !== undefined && c.backup.folder !== '' && (typeof c.backup.folder !== 'string' || !path.isAbsolute(c.backup.folder) || c.backup.folder.length > 500)) throw new Error(tr('msg.ctx.badAppearance', { name: 'backup.folder' }));
    // never inside the workspace (core or a project, also through a junction): deleting it would take its copies;
    // and never a folder that holds the workspace (agents are kept out of the backups' folder).
    if (c.backup.folder && ctx.home && (insideOf(ctx.home, c.backup.folder) || insideOf(c.backup.folder, ctx.home))) throw new Error(tr('msg.ctx.backupInHome'));
  }
  if (c.tz !== undefined && c.tz !== '' && !(typeof c.tz === 'string' && c.tz.length <= 64 && (() => { try { new Intl.DateTimeFormat('en', { timeZone: c.tz }); return true; } catch { return false; } })())) throw new Error(tr('msg.ctx.badAppearance', { name: 'tz' }));
  if (c.approvalWaitMinutes !== undefined) int(c.approvalWaitMinutes, 0, 240, 'approvalWaitMinutes');
  if (c.approvalWaitAction !== undefined && !['wait', 'deny'].includes(c.approvalWaitAction)) throw new Error(tr('msg.ctx.badAppearance', { name: 'approvalWaitAction' }));
  if (c.git?.commitStyle !== undefined && !['conventional', 'repo', 'custom'].includes(c.git.commitStyle)) throw new Error(tr('msg.ctx.badCommitStyle'));
  if (c.git?.commitInstructions !== undefined && (typeof c.git.commitInstructions !== 'string' || c.git.commitInstructions.length > 2000)) throw new Error(tr('msg.ctx.badCommitStyle'));
  // «Auto» or «Preguntar» for tasks (src/domain/security/guard.mjs › globalAutonomy) and, apart so an older Orb still accepts the
// file, the mode new chats start in, «total» excluded (chatMode, › globalPermission).
  if (c.permissions !== undefined && (!c.permissions || typeof c.permissions !== 'object' || Array.isArray(c.permissions) || !['auto', 'preguntar'].includes(c.permissions.mode) || (c.permissions.chatMode !== undefined && !['auto', 'editar', 'preguntar', 'plan'].includes(c.permissions.chatMode)))) throw new Error(tr('msg.ctx.badAppearance', { name: 'permissions' }));
  if (c.permissions?.startTotal !== undefined && typeof c.permissions.startTotal !== 'boolean') throw new Error(tr('msg.ctx.badAppearance', { name: 'permissions.startTotal' }));
  if (c.budget?.stopAt != null && !(Number(c.budget.stopAt) >= 0.5 && Number(c.budget.stopAt) <= 1)) throw new Error(tr('msg.ctx.stopAt'));
  if (c.budget?.weeklyStopAt != null && !(Number(c.budget.weeklyStopAt) >= 0.5 && Number(c.budget.weeklyStopAt) <= 1)) throw new Error(tr('msg.ctx.weeklyStopAt'));
  // The heads-up level (0 = none): not a rail value, since it only tells and never stops or loosens anything.
  if (c.budget?.warnAt != null && !(Number(c.budget.warnAt) === 0 || (Number(c.budget.warnAt) >= 0.5 && Number(c.budget.warnAt) <= 1))) throw new Error(tr('msg.ctx.warnAt'));
  if (c.budget?.maxFixRounds != null) int(c.budget.maxFixRounds, 0, 10, 'budget.maxFixRounds');
  // Only rails with a switch can be set (a core rail never has one).
  if (c.rails !== undefined) {
    const ok = switchableIds();
    if (!c.rails || typeof c.rails !== 'object' || Array.isArray(c.rails)) throw new Error(tr('msg.ctx.badRails'));
    for (const [id, v] of Object.entries(c.rails)) {
      if (!ok.includes(id) || !v || typeof v !== 'object' || Array.isArray(v) || typeof v.enabled !== 'boolean') throw new Error(tr('msg.ctx.badRail', { id }));
    }
  }
  if (c.budget?.profile != null && ![0, 1, 2, 3, 4].includes(c.budget.profile)) throw new Error(tr('msg.ctx.profile'));
  if (!Array.isArray(c.projectRoots) || c.projectRoots.some((r) => typeof r !== 'string')) throw new Error(tr('msg.ctx.rootsList'));
  return true;
}

export const enabledAgents = () => AGENT_IDS.filter((a) => ctx.config.agents[a]?.enabled);
