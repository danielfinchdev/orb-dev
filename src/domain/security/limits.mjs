// The few fixed limits Orb keeps when an agent's own permission mode decides everything else (native-modes.mjs).
// Unlike decide (guard.mjs), which guesses what a command does from its text, this only objects to what a tool or a
// command NAMES: Orb's data, the owner's credentials, other projects' secrets, the protected list, privilege escalation,
// disk wipes, adb and publishing. It never infers: no wildcard above a folder, no unknown variable, no copy of a parent,
// no `cd` tracking. A path that may be inside a protected root and cannot be told is denied.
// limits({ permission, tool, kind, command, paths, patterns, internalDir, cwd, lang, android, projectDir, userAsked })
// → { decision: 'deny' | 'ask', reason } or null (no objection). Like decide, an error while judging is a denial.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { translate } from '../../shared/i18n.mjs';
import { isRailOn, riskRailOn } from '../rules/rails.mjs';
import { toolClass } from './guard.mjs';
import { expandEnv, pathWords, unescaped, unquoted, winPath, workDirs } from './guard/shell-text.mjs';
import { OPEN_TEXT, appRoots, guardedRoots, isOrbData, localPath, norm, personalRoots, readText, realOf, rootsOf, withFsCache } from './guard/roots.mjs';
import { insideProject, isGitRunsFile, projectRoots, resolveTarget } from './guard/project-writes.mjs';
import { runsSkillScript } from './guard/core-access.mjs';
import { aliasesDrive, escalates, readsCredentialStore, risksOf, runsAdb } from './guard/risks.mjs';
import { isAgentConfig, isSecretFile, otherSecret, protectedList } from './guard/protected-files.mjs';
import { DEFAULT_PROTECTED } from '../../platform/paths.mjs';

export const limits = (action) => {
  try { return withFsCache(() => limitsNow(action ?? {})); } catch {
    return { decision: 'deny', reason: action?.lang === 'en' ? 'the guard could not judge it' : 'la guardia no pudo evaluarlo' };
  }
};

// What follows a closed folder's name: the end of that name, or what Windows drops from it (`core.\`, `core::$DATA`).
const sameFolder = (after) => /^($|[\\"'\s;|&)])/.test(after) || /^[. ]*(:[^\\"'\s;|&)]*)?($|[\\"';|&)])/.test(after);
const READ_OPEN = ['bitacora', 'skills'];
// Programs that only look: naming the logs or the skills of core is fine for them, never for anything that may write.
const READERS = /^(cat|type|ls|dir|head|tail|less|more|wc|grep|egrep|fgrep|rg|findstr|select-string|sls|get-content|gc|get-childitem|gci|get-item|gi|test-path|stat|file|tree|diff|fc|cmp|get-filehash|resolve-path|echo|write-output)$/i;
const exeOf = (w) => String(w ?? '').replace(/["']/g, '').replace(/^.*[\\/]/, '').replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase();

// The text of a command as one flat, lowercase, Windows-looking string: /c/x and /cygdrive/c/x as C:, `\\?\C:\` and a UNC
// path to this PC as C:, mixed and doubled slashes as one, `.` and simple `..` segments folded.
function flat(text) {
  let t = String(text ?? '').replace(/(^|[\s"'=(;|&<>`,])\/(?:cygdrive\/|mnt\/)?([a-z])(?=\/|$|[\s"'])/gi, '$1$2:').replace(/\//g, '\\');
  t = t.replace(/\\\\[?.]\\(?:unc\\)?(?:localhost|127\.0\.0\.1|\[::1\])\\([a-z])\$/gi, '$1:').replace(/\\\\[?.]\\(?=[a-z]:)/gi, '');
  t = t.replace(/([^\\\s"'(=,])\\{2,}/g, '$1\\');
  for (let i = 0; i < 12; i++) {
    const before = t;
    t = t.replace(/\\\.(?=\\|$|[\s"';|&)])/g, '').replace(/\\[^\\\s"';|&()]+\\\.\.(?=\\|$|[\s"';|&)])/g, '');
    if (t === before) break;
  }
  return t.toLowerCase();
}
const variantsOf = (command) => [...new Set([command, unquoted(command), unescaped(command)].map((c) => expandEnv(String(c ?? ''))))];
const inRoot = (f, roots) => Boolean(f) && roots.some((r) => f === r || f.startsWith(`${r}\\`));

// Which closed folders a command names → { hard, soft, personal }. soft: only core's logs or skills (a reader may).
function namedFolders({ command, internalDir, cwd }) {
  const out = { hard: false, soft: false, personal: false };
  const coreRoots = internalDir ? rootsOf(internalDir) : [];
  const personalHit = (f) => { if (inRoot(f, personalRoots)) out.personal = true; };
  for (const v of variantsOf(command)) {
    const t = flat(v);
    for (const r of [...coreRoots, ...guardedRoots, ...personalRoots, ...appRoots]) {
      for (let i = t.indexOf(r); i >= 0; i = t.indexOf(r, i + 1)) {
        const after = t.slice(i + r.length);
        if (!sameFolder(after)) continue;
        if (coreRoots.includes(r)) {
          if (OPEN_TEXT.test(after)) continue;
          if (readText(READ_OPEN, after)) { out.soft = true; continue; }
        }
        out.hard = true; if (personalRoots.includes(r)) out.personal = true;
      }
    }
    if (!internalDir) continue;
    for (const w of pathWords(v)) {
      if (!isOrbData(w, internalDir, cwd, { read: false })) continue;
      personalHit(resolveTarget(w, cwd));
      if (isOrbData(w, internalDir, cwd, { read: READ_OPEN })) out.hard = true; else out.soft = true;
    }
  }
  return out;
}
// A search or copy whose root is a folder that holds a closed one (core, the guarded copies, the owner's credentials)
// reads that one too. Only the root as given counts: no wildcard, no `cd`, nothing inferred from other words.
const closedRoots = (internalDir) => [...(internalDir ? rootsOf(internalDir) : []), ...guardedRoots, ...personalRoots];
function holdsClosed(word, dir, closed) {
  let p = winPath(String(word)).replace(/^~(?=[\\/]|$)/, os.homedir());
  const local = localPath(p); if (local === false) return true; if (local) p = local;
  if (!path.isAbsolute(p) && !path.win32.isAbsolute(p)) { if (!dir) return false; p = path.resolve(dir, p); }
  const full = norm(realOf(p));
  return closed.some((r) => r === full || r.startsWith(`${full}\\`));
}
// the folder a search pattern starts from: its segments before the first wildcard
const patternRoot = (pat) => {
  const keep = [];
  for (const seg of String(pat ?? '').split(/([\\/]+)/)) { if (/[*?[{]/.test(seg)) break; keep.push(seg); }
  return keep.join('').replace(/[\\/]+$/, '');
};
const RECURSIVE_ALWAYS = /^(rg|ag|ack|rsync|robocopy|tar|bsdtar|7z|7za|7zr|compress-archive)$/;
const RECURSE_FLAG = /^-r(e(c(u(r(se?)?)?)?)?)?$/i;
function recursesOver(exe, args) {
  if (RECURSIVE_ALWAYS.test(exe)) return true;
  if (/^(grep|egrep|fgrep)$/.test(exe)) return args.some((a) => /^(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive|--dereference-recursive)$/.test(a));
  if (exe === 'findstr') return args.some((a) => /^\/s$/i.test(a));
  if (/^(select-string|sls|get-childitem|gci|dir|ls|copy-item|cpi)$/.test(exe)) return args.some((a) => RECURSE_FLAG.test(a) || (exe === 'dir' && /^\/s$/i.test(a)));
  if (/^(cp|ditto)$/.test(exe)) return args.some((a) => /^(-[a-zA-Z]*[rRa][a-zA-Z]*|--recursive)$/.test(a));
  if (exe === 'xcopy') return args.some((a) => /^\/[se]$/i.test(a));
  return false;
}
const COPYING = /^(cp|ditto|copy-item|cpi|xcopy|robocopy|tar|bsdtar|7z|7za|7zr|compress-archive|rsync)$/;
// An argument that is exactly a drive path (C:\x, C:/x, /c/x) or the user's folder (~, ~/x; $HOME and %USERPROFILE% are
// already written out). Never a bare `/`, and a regex or a flag is not one.
const DRIVE_WORD = /^(?:[A-Za-z]:(?:[\\/].*)?|\/[A-Za-z]\/.*|~(?:[\\/].*)?)$/;
function recursiveOverParent(command, cwd, closed) {
  for (const v of variantsOf(command)) {
    for (const part of workDirs(v, cwd)) {
      const exe = exeOf(part.words[0]); const args = part.words.slice(1);
      if (!recursesOver(exe, args)) continue;
      if (args.some((w) => DRIVE_WORD.test(w) && holdsClosed(w, null, closed))) return COPYING.test(exe) ? 'copyParent' : 'searchParent';
    }
  }
  return null;
}
function readerOnly(command, cwd) {
  if (/>/.test(command)) return false;
  const parts = [...workDirs(expandEnv(command), cwd)];
  return parts.length > 0 && parts.every((p) => p.words.length === 0 || READERS.test(exeOf(p.words[0])));
}

// «Cosas que nadie toca»: the path or the service, not the word.
const NAME_ARGS = /^(docker|docker-compose|podman|podman-compose|kubectl|helm|crictl|sc|net|net1|systemctl|service|taskkill|stop-process|get-process|stop-service|start-service|restart-service|get-service|set-service|pkill|killall|nssm|launchctl)$/i;
const WRAPPERS = /^(nohup|start|env|exec|time|command|call|builtin|nice|setsid|stdbuf|timeout)$/i;
const isUrl = (w) => /^[a-z][a-z0-9+.-]*:\/\//i.test(w) && !/^file:/i.test(w);
const segsOf = (p) => String(p ?? '').replace(/["'`]/g, '').split(/[\\/]+/).filter(Boolean);
function nameMatches(seg, name) {
  const s = seg.toLowerCase(); const n = name.toLowerCase();
  if (s === n) return true;
  if (n.startsWith('.')) return s.endsWith(n) && n !== '.';
  return s.replace(/\.[a-z0-9]{1,6}$/, '') === n;
}
// An entry with a slash or a drive: contained paths. Relative ones (`.ssh/id_`) are consecutive segments, the last
// one by prefix; absolute ones are the folder or file and what is inside it.
function pathEntryHit(entry, candidate, cwd) {
  const e = entry.replace(/\\/g, '/').toLowerCase();
  if (/^[a-z]:|^\//i.test(e) || e.startsWith('//')) {
    const f = resolveTarget(candidate, cwd); const want = path.resolve(entry).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
    if (f && (f === want || f.startsWith(`${want}\\`))) return true;
    const raw = String(candidate).replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
    return raw === e.replace(/\/+$/, '') || raw.startsWith(`${e.replace(/\/+$/, '')}/`);
  }
  const want = e.split('/').filter(Boolean); if (!want.length) return false;
  const endsOpen = !e.endsWith('/'); const have = segsOf(candidate).map((s) => s.toLowerCase());
  for (let i = 0; i + want.length <= have.length; i++) {
    if (want.every((w, k) => (k === want.length - 1 && endsOpen ? have[i + k].startsWith(w) : have[i + k] === w))) return true;
  }
  return false;
}
function protectedNamed({ command, paths, patterns, cwd, list }) {
  const plain = list.filter((e) => !(/[\\/]/.test(e) || /^[a-z]:/i.test(e)));
  const slashed = list.filter((e) => !plain.includes(e));
  const candidates = [...paths, ...patterns].filter(Boolean);
  const parts = []; const wordsAsPaths = [];
  if (command) {
    for (const v of variantsOf(command)) {
      for (const w of pathWords(v)) if (/[\\/]/.test(w) && !isUrl(w)) wordsAsPaths.push(w);
      parts.push(...workDirs(v, cwd));
    }
  }
  for (const part of parts) {
    for (const dir of [part.dir, part.stay].filter(Boolean)) {
      for (const w of part.words.slice(1)) {
        if (/^-/.test(w) || /[\\/]/.test(w) || w.length > 200) continue;
        try { if (fs.existsSync(path.resolve(dir, w))) wordsAsPaths.push(w); } catch { /* not a file */ }
      }
    }
  }
  const all = [...candidates, ...wordsAsPaths];
  for (const c of all) {
    for (const e of slashed) if (pathEntryHit(e, c, cwd)) return e;
    const segs = segsOf(c);
    for (const e of plain) if (segs.some((s) => nameMatches(s, e))) return e;
  }
  for (const part of parts) {
    const ws = part.words.filter((w) => w !== '');
    let i = 0; while (i < ws.length - 1 && WRAPPERS.test(exeOf(ws[i]))) i++;
    const exe = exeOf(ws[i]);
    for (const e of plain) if (exe === e.toLowerCase()) return e;
    if (!NAME_ARGS.test(exe)) continue;
    for (const w of ws.slice(i + 1)) {
      const name = w.replace(/^\/?-+[a-z]*[:=]?/i, '').replace(/["']/g, '');
      for (const e of plain) if (name && segsOf(name).some((s) => nameMatches(s, e))) return e;
      for (const e of plain) if (nameMatches(w.replace(/["']/g, ''), e)) return e;
    }
  }
  return null;
}

function limitsNow({ permission = 'editar', tool, kind, command = '', paths = [], patterns = [], internalDir, cwd, lang = 'es', android = false, projectDir, userAsked = [] }) {
  const T = (k) => translate(lang, `msg.guard.${k}`);
  const cls = toolClass(tool, kind);
  const deny = (reason) => ({ decision: 'deny', reason });
  const asks = [];
  const read = cls === 'read';
  const project = projectDir === undefined ? cwd : projectDir;
  const roots = projectRoots({ projectDir: project, internalDir });
  const personalWord = (p) => inRoot(resolveTarget(p, cwd), personalRoots);

  // a. structured tools: the exact real path
  for (const p of [...paths, ...patterns]) {
    if (isOrbData(p, internalDir, cwd, { read })) {
      if (personalWord(p)) return deny(T('credentials'));
      return deny(T(!read && !isOrbData(p, internalDir, cwd, { read: ['bitacora'] }) ? 'internalLogs' : !read && !isOrbData(p, internalDir, cwd, { read: ['skills'] }) ? 'internalSkills' : 'internal'));
    }
  }
  if (read && (/^(grep|search|glob)$/i.test(String(tool ?? '').replace(/^mcp__[^_]+__/, '')) || String(kind ?? '').toLowerCase() === 'search')) {
    const closed = closedRoots(internalDir);
    const starts = [...paths, ...patterns.map(patternRoot).filter(Boolean)];
    if ((starts.length ? starts : [cwd]).some((p) => p && holdsClosed(p, cwd, closed))) return deny(T('searchParent'));
  }
  if (cls !== 'orb' && cls !== 'mcp' && (paths.length || patterns.length)) {
    const names = /^(glob|ls)$/i.test(String(tool ?? '').replace(/^mcp__[^_]+__/, ''));
    if (otherSecret({ command: '', paths, patterns, cwd, roots, names })) return deny(T('otherSecret'));
  }
  if (cls === 'edit' && permission !== 'total') {
    if (paths.some(isAgentConfig)) asks.push({ decision: 'ask', reason: T('agentConfig') });
    else if (paths.some((p) => isGitRunsFile(p, cwd))) asks.push({ decision: 'ask', reason: T('gitRuns') });
  }

  // b. shell text: only what the command names
  if (command) {
    const named = namedFolders({ command, internalDir, cwd });
    if (named.hard || (named.soft && !readerOnly(command, cwd) && !(internalDir && runsSkillScript(command, internalDir, cwd)))) {
      if (aliasesDrive(command)) return deny(T('driveAlias'));
      return deny(named.personal ? T('credentials') : T(named.hard ? 'internal' : 'internalLogs'));
    }
    if (cls !== 'orb' && cls !== 'mcp') {
      const abs = (w) => path.isAbsolute(w) || path.win32.isAbsolute(w) || /^~[\\/]/.test(w) || w.startsWith('\\\\');
      for (const v of variantsOf(command)) {
        for (const w of pathWords(v)) {
          const f = resolveTarget(w, cwd);
          if ((isSecretFile(w) || (f && isSecretFile(f))) && (roots ? !insideProject(w, cwd, roots) : abs(w) || Boolean(f))) return deny(T('otherSecret'));
        }
      }
    }
  }

  if (cls === 'exec') { const why = recursiveOverParent(command, cwd, closedRoots(internalDir)); if (why) return deny(T(why)); }

  // c. as today: privilege, the credential store, disk wipes, adb
  if (escalates(command)) return deny(T('sudo'));
  if (readsCredentialStore(command)) return deny(T('credentials'));
  if (cls !== 'read' && cls !== 'orb' && isRailOn('usar-adb') && runsAdb(command) && !(permission === 'total' && android)) return deny(T('adb'));
  const risks = cls === 'exec' ? risksOf(command, lang) : [];
  const wipe = risks.find((r) => r.category === 'diskWipe');
  if (wipe) {
    if (permission === 'auto' && riskRailOn('diskWipe')) return deny(wipe.reason);
    asks.push({ decision: 'ask', reason: wipe.reason });
  }

  // e. «Cosas que nadie toca» (checked before the publishing question so a denial wins)
  const list = (isRailOn('rutas-protegidas') ? protectedList() : DEFAULT_PROTECTED.map(String)).filter((x) => x.length >= 2);
  const hit = protectedNamed({ command, paths, patterns, cwd, list });
  if (hit) return deny(translate(lang, 'msg.guard.protected', { name: hit }));

  // d. publishing: Orb's own tool or the user's own words, never the agent's say-so
  const pub = risks.find((r) => r.category === 'publish');
  if (pub && permission !== 'total' && !(permission === 'auto' && !riskRailOn('publish')) && !(userAsked ?? []).includes('publish')) asks.push({ decision: 'ask', reason: pub.reason });
  return asks[0] ?? null;
}
