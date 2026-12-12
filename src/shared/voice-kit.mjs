// Where the greeting voice kit may be found (src/engine/host/voice.mjs). Shared with the guard, which keeps agents from
// writing there: the kit is a program that Orb runs, so a folder any agent may write would be a way to run its code.
import os from 'node:os';
import path from 'node:path';

export function kitDirs({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const local = platform === 'win32' ? env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local') : path.join(home, '.local', 'share');
  return [env.ORB_VOICE_DIR, path.join(local, 'orb-voz')].filter((d) => d && path.isAbsolute(d));
}
