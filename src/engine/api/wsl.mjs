// WSL for the window (3.8.25 groundwork): is it there, which distros, and whether agents may be started in it.
import { tr } from '../../platform/context.mjs';
import { wslStatus } from '../../platform/wsl.mjs';

// Agents are not started in a distro yet: `launch` stays false until the launch path is made and tried on a real distro.
// `label` is what the window shows next to the option.
export function wslMethods() {
  return {
    'wsl.status': async ({ force } = {}) => {
      const s = await wslStatus({ force: force === true });
      const label = s.reason === 'ok' ? tr('msg.wsl.ready', { n: s.distros.length }) : tr(`msg.wsl.${s.reason === 'no-distros' ? 'noDistros' : s.reason === 'unsupported' ? 'unsupported' : 'notInstalled'}`);
      return { available: s.available, reason: s.reason, distros: s.distros, launch: false, label };
    },
  };
}
