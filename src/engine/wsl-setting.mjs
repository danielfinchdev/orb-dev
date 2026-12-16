// «Run the agent inside a WSL distro» for one project: off unless the owner turned it on, and only Claude Code can use it
// (the other agents' hooks talk to Orb through a Windows pipe that does not exist inside a distro).
import { tr } from '../platform/context.mjs';

export const wslKey = (name) => `projwsl:${String(name).toLowerCase()}`;
// → the distro's name, or null when the project does not use one
export const wslDistroOf = (board, name) => {
  if (!name) return null;
  const v = board.settingJson(wslKey(name));
  return v && typeof v.distro === 'string' && v.distro ? v.distro : null;
};
export const saveWslDistro = (board, name, distro) => board.settingJson(wslKey(name), distro ? { distro } : null);
// The agent that cannot run in a distro, with the reason the window shows.
export function wslAgentRefusal(agent, distro) {
  return agent === 'claude' ? null : Object.assign(new Error(tr('msg.wsl.onlyClaude', { distro })), { userFacing: true });
}
