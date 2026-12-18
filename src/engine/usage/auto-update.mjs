// Keeps the agents' programs on their latest version without being asked. Each agent lists the models its own program
// knows, so an old program never offers a new model. Shortly after Orb starts and then twice a day: the same question to
// npm's public registry as «Buscar actualizaciones» (versions.mjs) and, for what is newer, the same installers as the
// «Actualizar» button. Cursor publishes no version to compare: its own `update` command runs once a day and does nothing
// when it is up to date. Off with updates.agents = false (the switch in «Agentes»).
import fs from 'node:fs';
import { ctx } from '../../platform/context.mjs';
import { IS_WIN, userHome } from '../../platform/proc.mjs';
import { agentInstallCommand } from '../host/installer.mjs';
import { PACKAGES, checkUpdates, updateInfo } from './versions.mjs';

const HOUR = 3_600_000;
export const CHECK_EVERY = 12 * HOUR; // how often the registry is asked
export const ASK_AGAIN = HOUR; // how soon it is asked again when no agent got an answer (no internet)
export const RETRY = 24 * HOUR; // a version that could not be installed, and Cursor's own updater, are not tried again before this
export const LOOK_EVERY = 10 * 60_000; // how often a pending update looks for its moment
const KEY = 'agent_auto_update'; // { asked, unanswered, tried: { agent: { version, at } } }

export const autoUpdateOn = () => ctx.config?.updates?.agents !== false;

// A program that is running cannot be opened for writing on Windows, and npm would fail halfway through replacing it: the
// update waits until nothing uses it, in Orb or outside. Claude's and Cursor's updaters put each version next to the others.
export function inUse(file, { win = IS_WIN } = {}) {
  if (!win || !file) return false;
  try { fs.closeSync(fs.openSync(file, 'r+')); return false; } catch (error) { return error.code !== 'ENOENT'; }
}

// How an agent is updated: { cmd, args }, or null when Orb must leave it alone. One that came with another program (the Codex
// app) or sits in a folder the user chose belongs to whoever put it there: npm would only add a copy Orb does not use.
// exe: { cmd, pre } as Orb starts it.
export function updateWith(agent, exe, version, { win = IS_WIN } = {}) {
  const files = [exe?.cmd, ...(exe?.pre ?? [])].filter((f) => typeof f === 'string').map((f) => f.replaceAll('\\', '/').toLowerCase());
  const from = (part) => files.some((f) => f.includes(part));
  if (agent === 'cursor') return from('/cursor-agent/') || from(`${userHome().replaceAll('\\', '/').toLowerCase()}/.grok/`) ? { cmd: exe.cmd, args: [...exe.pre, 'update'] } : null;
  if (agent === 'claude') return from('/.local/') ? agentInstallCommand('claude') : null;
  if (!win) return agent === 'codex' && from('/.local/') ? agentInstallCommand('codex') : null;
  const pkg = PACKAGES[agent];
  if (!pkg || !/^\d+(\.\d+){1,3}$/.test(version ?? '') || !from(`/npm/node_modules/${pkg}/`)) return null;
  // the version the registry said, through the same hidden PowerShell as the button
  const how = agentInstallCommand('codex', { platform: 'win32' });
  return { cmd: how.cmd, args: [...how.args.slice(0, -1), how.args.at(-1).replace('@openai/codex@latest', `${pkg}@${version}`)] };
}

// One look. list: () => the agents' state; fresh: (agent) => its version asked to the program now (Claude Code also updates itself); exe: (agent) => { cmd, pre }; install: (agent, command) => starts the update.
// Returns the agents whose update it started.
export async function lookForUpdates(board, { list, fresh, exe, install, log = () => {}, now = Date.now(), check = checkUpdates, using = inUse, win = IS_WIN }) {
  if (!autoUpdateOn()) return [];
  const agents = (await list()).filter((a) => (PACKAGES[a.id] || a.id === 'cursor') && a.installed && ctx.config.agents?.[a.id]?.enabled !== false);
  const saved = () => board.settingJson(KEY) ?? {};
  const known = agents.filter((a) => PACKAGES[a.id]);
  if (known.length && now - (saved().asked ?? 0) >= (saved().unanswered ? ASK_AGAIN : CHECK_EVERY)) {
    const { failed } = await check(board, { agents: known.map((a) => a.id) });
    board.settingJson(KEY, { ...saved(), asked: now, unanswered: failed.length === known.length });
  }
  const started = [];
  for (const a of agents) {
    const own = a.id === 'cursor';
    const update = own ? { latest: 'update' } : updateInfo(board, a.id, a.version);
    if (!own && !update?.available) continue;
    const last = saved().tried?.[a.id];
    if (last?.version === update.latest && now - last.at < RETRY) continue;
    const program = exe(a.id); const how = updateWith(a.id, program, update.latest, { win });
    if (!how || how.error) continue;
    // an agent run through node (npm package) has no locked executable of its own: the interpreter is not what npm replaces
    if (!own && a.id !== 'claude' && !program.pre?.length && using(program.cmd)) continue; // the next look
    if (!own && !updateInfo(board, a.id, await fresh(a.id))?.available) continue;
    board.settingJson(KEY, { ...saved(), tried: { ...saved().tried, [a.id]: { version: update.latest, at: now } } });
    if (!own) log(`agentes: ${a.id} ${a.version} → ${update.latest}`);
    try { await install(a.id, how); started.push(a.id); } catch (error) { log(`agentes: ${a.id}: ${error?.message ?? error}`); }
  }
  return started;
}

// Looks a moment after the start and then every LOOK_EVERY. Returns stop().
export function startAutoUpdates(board, deps, { first = 60_000, every = LOOK_EVERY } = {}) {
  let running = false;
  const look = async () => {
    if (running) return;
    running = true;
    try { await lookForUpdates(board, deps); } catch (error) { deps.log?.(`agentes: buscar versiones: ${error?.message ?? error}`); } finally { running = false; }
  };
  const soon = setTimeout(look, first); soon.unref?.();
  const timer = setInterval(look, every); timer.unref?.();
  return () => { clearTimeout(soon); clearInterval(timer); };
}
