// What the Tauri package carries next to Orb.exe (src-tauri/resources, git-ignored; tauri.windows.conf.json lists it):
//   node/node.exe   the official Node 24 LTS for Windows x64 (signed by the OpenJS Foundation), checked against its
//                   pinned SHA-256 and kept in the build cache (ORB_BUILD_CACHE, by default %LOCALAPPDATA%\orb-build-cache)
//   app/src/...     the engine's code (src without the window's sources) and the built
//                   window (src/renderer: the phone's page is served from it)
//   app/node_modules/{@anthropic-ai/claude-agent-sdk,zod,@noble/*}   the engine's packages (no platform binaries)
//   app/package.json
//   app/orb.cmd     the `orb` command for a terminal (it runs src/cli/orb.mjs with node/node.exe)
//   app/shipped.json  every file above, for the installer to remove what an older version left
// Run after `vite build`.
//   node scripts/tauri-resources.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { SHIPPED_LIST } from '../src/platform/install-prune.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'src-tauri', 'resources');
const NODE = Object.freeze({ version: '24.22.1', sha256: 'd702daa815eabbff763c7d3808e235cf031cf2ca70211b56847bc72f51e240e5' });
const CACHE = process.env.ORB_BUILD_CACHE || path.join(process.env.LOCALAPPDATA || os.homedir(), 'orb-build-cache');

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

async function node() {
  const cached = path.join(CACHE, 'node', `node-v${NODE.version}-win-x64.exe`);
  if (!fs.existsSync(cached) || sha256(cached) !== NODE.sha256) {
    const url = `https://nodejs.org/dist/v${NODE.version}/win-x64/node.exe`;
    console.log(`descargando ${url}`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    const got = crypto.createHash('sha256').update(bytes).digest('hex');
    if (got !== NODE.sha256) throw new Error(`node.exe: SHA-256 ${got} no es el esperado ${NODE.sha256}`);
    fs.mkdirSync(path.dirname(cached), { recursive: true });
    fs.writeFileSync(`${cached}.tmp`, bytes);
    fs.renameSync(`${cached}.tmp`, cached);
  }
  const target = path.join(OUT, 'node', 'node.exe');
  if (!fs.existsSync(target) || sha256(target) !== NODE.sha256) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(cached, target);
  }
}

// Files of the packages that are not code the engine runs.
const SKIP = (name) => /\.d\.[cm]?ts$|\.map$|^README|^CHANGELOG/i.test(name);
function copy(from, to, skip = SKIP) {
  const st = fs.statSync(from);
  if (st.isDirectory()) {
    fs.mkdirSync(to, { recursive: true });
    for (const e of fs.readdirSync(from)) if (!skip(e, path.join(from, e))) copy(path.join(from, e), path.join(to, e), skip);
  } else fs.copyFileSync(from, to);
}

function app() {
  const dest = path.join(OUT, 'app');
  fs.rmSync(dest, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  if (!fs.existsSync(path.join(ROOT, 'src', 'renderer', 'index.html'))) throw new Error('falta src/renderer: ejecuta antes `npx vite build`');
  // src without the window's sources (built into src/renderer). Only what git tracks (a stray file left in
  // src never reaches the package), plus the built window (git-ignored, made by vite build just before).
  const listed = spawnSync('git', ['ls-files', '-z', '--', 'src'], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  if (listed.status !== 0) throw new Error(`git ls-files: ${listed.stderr || listed.error?.message || listed.status}`);
  for (const rel of listed.stdout.split('\0').filter(Boolean)) {
    if (rel.startsWith('src/ui/')) continue;
    const to = path.join(dest, ...rel.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(ROOT, ...rel.split('/')), to);
  }
  copy(path.join(ROOT, 'src', 'renderer'), path.join(dest, 'src', 'renderer'));
  const modules = ['@anthropic-ai/claude-agent-sdk', 'zod', ...fs.readdirSync(path.join(ROOT, 'node_modules', '@noble')).map((n) => `@noble/${n}`)];
  for (const m of modules) copy(path.join(ROOT, 'node_modules', m), path.join(dest, 'node_modules', m));
  copy(path.join(ROOT, 'package.json'), path.join(dest, 'package.json'));
  // the `orb` command (src/cli/orb.mjs), run by the Node that ships with the app (docs/CLI.md)
  fs.writeFileSync(path.join(dest, 'orb.cmd'), '@echo off\r\n"%~dp0..\\node\\node.exe" "%~dp0src\\cli\\orb.mjs" %*\r\n');
  // the installer's list of what this version ships (src/platform/install-prune.mjs removes the rest)
  const files = fs.readdirSync(dest, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => path.relative(dest, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();
  fs.writeFileSync(path.join(dest, SHIPPED_LIST), JSON.stringify({ v: 1, files }));
}

await node();
app();
console.log(`recursos de Tauri listos en ${path.relative(ROOT, OUT)}`);
