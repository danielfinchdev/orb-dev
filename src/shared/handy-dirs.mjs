// Where Handy installs itself. Shared by detection (which program may be run) and the guard (which folders agents may not
// touch): a handy.exe an agent could plant in one of these would be started by Orb's microphone.
import path from 'node:path';
import os from 'node:os';

export function handyCandidates(platform = process.platform, env = process.env, home = os.homedir()) {
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    const programs = env.ProgramFiles ?? 'C:\\Program Files';
    return [path.join(local, 'Handy', 'handy.exe'), path.join(local, 'Programs', 'Handy', 'handy.exe'), path.join(local, 'Programs', 'handy', 'handy.exe'), path.join(programs, 'Handy', 'handy.exe')];
  }
  if (platform === 'darwin') return ['/Applications/Handy.app/Contents/MacOS/Handy', path.join(home, 'Applications', 'Handy.app', 'Contents', 'MacOS', 'Handy')];
  return [path.join(home, '.local', 'bin', 'handy'), '/usr/bin/handy', '/usr/local/bin/handy', '/opt/Handy/handy'];
}

// Only the Windows folders: the guard reads Windows paths.
export function handyDirs({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  if (platform !== 'win32') return [];
  return [...new Set(handyCandidates('win32', env, home).map((f) => path.dirname(f)))];
}
