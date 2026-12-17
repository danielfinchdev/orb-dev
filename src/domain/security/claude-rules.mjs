// The path rules Claude Code gets as managed policy (the user's and the project's own rules are ignored): what its own
// Read and Edit tools may not touch whatever the permission mode says. The folders come from the guard's own judgement of
// a path (isOrbData), so the two cannot drift: core except its open folders, the guarded copies and the credential
// folders of this PC; the install folder is closed to writing only. Orb's own tools are allowed outright, so that neither
// the mode nor Claude's automatic classifier is asked about them.
import fs from 'node:fs';
import path from 'node:path';
import { isOrbData, guardedRootsNow, personalRootsFor, appRootsNow } from './guard.mjs';

export const MANAGED_ALLOW = Object.freeze(['mcp__orb__*']);

// Where core keeps closed things that may not exist yet, so the rule is there before the folder is.
const CORE_HINTS = { '': ['datos', 'ejecuciones', 'secretos', 'cuentas', 'imagenes', 'bitacora', 'skills', 'copias', 'herramientas', 'preparacion'], copias: ['fotos', 'aisladas', 'chats'], herramientas: ['adb', 'ffmpeg', 'musica'] };

// The closed folders and files of core for reading (read: true) or writing, deepest rule needed: a closed folder with an
// open one inside (copias) is not denied whole, and an open folder with a closed one inside (herramientas) is not either.
function closedCore(internalDir, { read }) {
  const closed = []; const asked = { read, coreOnly: true };
  const isClosed = (p) => isOrbData(p, internalDir, null, asked);
  const walk = (dir, hints, depth) => {
    let kids = []; try { kids = fs.readdirSync(dir); } catch { /* a file, or not there yet */ }
    kids = [...new Set([...kids, ...hints])];
    const states = kids.map((k) => isClosed(path.join(dir, k)));
    const own = isClosed(dir);
    if (own && (!kids.length || states.every(Boolean) || !depth)) { closed.push(dir); return; }
    if (!depth) return;
    kids.forEach((k, i) => {
      const inside = CORE_HINTS[path.relative(internalDir, path.join(dir, k)).toLowerCase()];
      if (states[i] || inside) walk(path.join(dir, k), inside ?? [], depth - 1);
    });
  };
  walk(path.resolve(internalDir), CORE_HINTS[''], 3);
  return closed;
}

// A rule path: `//c/dir` for an absolute one (`/dir` for a relative-to-root one on Unix), its parentheses escaped. Rule
// paths are gitignore patterns, where `[x]` is a class that would not match a folder really named with brackets; a path
// with them also gets a second rule with each bracket as `?` (any one character), so the deny is never narrower than
// the folder. A `*` or `?` in a name (not possible on Windows) only makes the deny wider.
const form = (p) => {
  const slash = path.resolve(p).replace(/\\/g, '/');
  const drive = /^([a-z]):(.*)$/i.exec(slash);
  return (drive ? `//${drive[1].toLowerCase()}${drive[2]}` : `/${slash}`).replace(/[()]/g, '\\$&');
};
const forms = (p) => { const f = form(p); return /[[\]]/.test(f) ? [f, f.replace(/[[\]]/g, '?')] : [f]; };
const rulesFor = (tools, dirs) => [...new Set(dirs.flatMap((d) => tools.flatMap((t) => forms(d).flatMap((f) => [`${t}(${f})`, `${t}(${f}/**)`]))))];

// What no agent's own file tools may touch, for reading (read: true) or writing: the closed parts of core, the guarded copies
// and the registered personal folders, and for writing the install folder too. One list for every agent that carries
// the closed folders as rules of its own (Claude's deny rules, Codex's permissions profile).
// «total» leaves out the owner's credential folders (only Orb's own data stays closed).
export function closedFolders(internalDir, { read, permission }) {
  return [...closedCore(internalDir, { read }), ...guardedRootsNow(), ...personalRootsFor(permission), ...(read ? [] : appRootsNow())];
}

export function claudeDenyRules(internalDir, permission) {
  return [
    ...rulesFor(['Read'], closedFolders(internalDir, { read: true, permission })),
    ...rulesFor(['Edit'], closedFolders(internalDir, { read: false, permission }))
  ];
}
