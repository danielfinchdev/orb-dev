// Removes from an installed Orb the code files that this version no longer ships: the NSIS setup only writes over the
// previous version. Run by the installer (src-tauri/nsis/hooks.nsh) with the shipped node.exe:
//   node app\src\platform\install-prune.mjs <install dir>\app
// It deletes inside the folders below only, and nothing at all unless the installation matches its own list of files
// (app\shipped.json, written by scripts/tauri-resources.mjs). The install folder may also be the workspace.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const SHIPPED_LIST = 'shipped.json';
// Folders that hold only what Orb ships. Anything else in app\ is never looked at.
export const OWNED = Object.freeze(['src/agents', 'src/domain', 'src/engine', 'src/mcp', 'src/platform', 'src/renderer', 'src/shared',
  'node_modules/@anthropic-ai/claude-agent-sdk', 'node_modules/@noble', 'node_modules/zod']);
const REQUIRED = ['package.json', 'src/engine/engine.mjs', 'src/platform/install-prune.mjs'];

const lstat = (file) => { try { return fs.lstatSync(file); } catch { return null; } };
// A folder reached from `base` without going through a link or a junction.
function realFolder(base, rel) {
  let dir = base;
  for (const part of ['', ...rel.split('/')]) {
    dir = path.join(dir, part);
    if (!lstat(dir)?.isDirectory()) return false;
  }
  return true;
}

function shippedFiles(appDir) {
  let list;
  try { list = JSON.parse(fs.readFileSync(path.join(appDir, SHIPPED_LIST), 'utf8')); } catch { return null; }
  if (list?.v !== 1 || !Array.isArray(list.files) || !list.files.every((f) => typeof f === 'string')) return null;
  if (!REQUIRED.every((f) => list.files.includes(f))) return null;
  // a list that names a file that is not there does not describe this installation
  if (!list.files.every((f) => lstat(path.join(appDir, f))?.isFile())) return null;
  return new Set(list.files.map((f) => f.toLowerCase()));
}

// → the removed files, relative to appDir.
export function pruneInstall(appDir) {
  const removed = [];
  const shipped = path.isAbsolute(appDir) && path.basename(appDir).toLowerCase() === 'app' && lstat(appDir)?.isDirectory() ? shippedFiles(appDir) : null;
  if (!shipped) return removed;
  const walk = (rel) => {
    const dir = path.join(appDir, rel);
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const child = `${rel}/${e.name}`;
      // links and junctions are neither followed nor removed: Orb ships none
      if (e.isDirectory()) {
        walk(child);
        try { fs.rmdirSync(path.join(appDir, child)); } catch { /* not empty */ }
      } else if (e.isFile() && !shipped.has(child.toLowerCase())) {
        try { fs.unlinkSync(path.join(appDir, child)); removed.push(child); } catch { /* in use: the next install tries again */ }
      }
    }
  };
  for (const rel of OWNED) if (realFolder(appDir, rel)) walk(rel);
  return removed;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const removed = pruneInstall(process.argv[2] ?? '');
  console.log(`${removed.length} old files removed`);
}
