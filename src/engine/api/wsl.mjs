// WSL for the window: is it there, which distros, and the per-project setting «run the agent in this distro».
import { tr } from '../../platform/context.mjs';
import { wslStatus } from '../../platform/wsl.mjs';
import { prepareWsl } from '../../agents/wsl.mjs';
import { wslDistroOf, saveWslDistro } from '../wsl-setting.mjs';

// `label` is what the window shows next to the option. `launch`: agents can be started in a distro (Claude Code only).
export function wslMethods({ board, project, prepare = prepareWsl } = {}) {
  const view = async (p, force = false) => {
    const s = await wslStatus({ force });
    return { enabled: Boolean(wslDistroOf(board, p.name)), distro: wslDistroOf(board, p.name), available: s.available, reason: s.reason, distros: s.distros.map((d) => d.name), onlyClaude: tr('msg.wsl.onlyClaudeShort') };
  };
  return {
    'wsl.status': async ({ force } = {}) => {
      const s = await wslStatus({ force: force === true });
      const label = s.reason === 'ok' ? tr('msg.wsl.ready', { n: s.distros.length }) : tr(`msg.wsl.${s.reason === 'no-distros' ? 'noDistros' : s.reason === 'unsupported' ? 'unsupported' : 'notInstalled'}`);
      return { available: s.available, reason: s.reason, distros: s.distros, launch: s.available, label };
    },
    'projects.wsl': async ({ name, force }) => view(project(name), force === true),
    // Turning it on checks the distro right now (claude, git and the push barrier): a refusal says why and nothing is saved.
    'projects.setWsl': async ({ name, distro }) => {
      const p = project(name);
      if (distro == null || distro === '') { saveWslDistro(board, p.name, null); return view(p); }
      await prepare({ distro: String(distro), cwd: p.path });
      saveWslDistro(board, p.name, String(distro));
      return view(p);
    }
  };
}
