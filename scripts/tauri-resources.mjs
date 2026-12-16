// What the Tauri package carries next to Orb.exe (src-tauri/resources, git-ignored; tauri.windows.conf.json lists it):
//   node/node.exe   (node/node on Linux and macOS) the official Node 24 LTS for Windows x64 (signed by the OpenJS Foundation), checked against its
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
const VERSION = '24.22.1';
// The official Node 24 LTS of each platform, checked against its pinned SHA-256 (from nodejs.org/dist/v<version>/SHASUMS256.txt).
// Windows ships the bare node.exe; Linux and macOS ship the release archive's bin/node (macOS: the arch of the runner).
const NODES = Object.freeze({
  'win32-x64': { file: 'win-x64/node.exe', sha256: 'd702daa815eabbff763c7d3808e235cf031cf2ca70211b56847bc72f51e240e5' },
  'linux-x64': { file: `node-v${VERSION}-linux-x64.tar.xz`, sha256: '6c172a9ab6718f7b801fb5a7bd486af2ee5e32758086a04b84fcce2aa77095e6', bin: `node-v${VERSION}-linux-x64/bin/node` },
  'darwin-arm64': { file: `node-v${VERSION}-darwin-arm64.tar.gz`, sha256: '89c682593d76cd44233fa53b1563264e7de9cbb189cad169135c5b4fadfbc0a7', bin: `node-v${VERSION}-darwin-arm64/bin/node` },
  'darwin-x64': { file: `node-v${VERSION}-darwin-x64.tar.gz`, sha256: 'd132557e7ee2b85af08b0c8c34338e65c6430f2238d01f727728ef42dc83b035', bin: `node-v${VERSION}-darwin-x64/bin/node` },
});
const WIN = process.platform === 'win32';
const NODE = NODES[`${process.platform}-${process.arch}`];
if (!NODE) throw new Error(`sin Node empaquetado para ${process.platform}-${process.arch}`);
const CACHE = process.env.ORB_BUILD_CACHE || (WIN ? path.join(process.env.LOCALAPPDATA || os.homedir(), 'orb-build-cache') : path.join(os.homedir(), '.cache', 'orb-build-cache'));

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

async function download(file, cached) {
  if (fs.existsSync(cached) && sha256(cached) === NODE.sha256) return;
  const url = `https://nodejs.org/dist/v${VERSION}/${file}`;
  console.log(`descargando ${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const got = crypto.createHash('sha256').update(bytes).digest('hex');
  if (got !== NODE.sha256) throw new Error(`${file}: SHA-256 ${got} no es el esperado ${NODE.sha256}`);
  fs.mkdirSync(path.dirname(cached), { recursive: true });
  fs.writeFileSync(`${cached}.tmp`, bytes);
  fs.renameSync(`${cached}.tmp`, cached);
}

async function node() {
  const name = WIN ? 'node.exe' : 'node';
  const target = path.join(OUT, 'node', name);
  let source;
  if (WIN) {
    source = path.join(CACHE, 'node', `node-v${VERSION}-win-x64.exe`);
    await download(NODE.file, source);
  } else {
    // The archive is verified, then its bin/node is taken out of it (tar is on every Linux and macOS).
    const archive = path.join(CACHE, 'node', NODE.file);
    await download(NODE.file, archive);
    const dir = path.join(CACHE, 'node', `${NODE.file}.d`);
    source = path.join(dir, NODE.bin);
    if (!fs.existsSync(source)) {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      const r = spawnSync('tar', ['-xf', archive, '-C', dir, NODE.bin], { stdio: 'inherit' });
      if (r.status !== 0) throw new Error(`tar: no se pudo abrir ${NODE.file}`);
    }
  }
  if (!fs.existsSync(target) || sha256(target) !== sha256(source)) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
    if (!WIN) fs.chmodSync(target, 0o755);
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
  if (WIN) fs.writeFileSync(path.join(dest, 'orb.cmd'), '@echo off\r\n"%~dp0..\\node\\node.exe" "%~dp0src\\cli\\orb.mjs" %*\r\n');
  else fs.writeFileSync(path.join(dest, 'orb'), '#!/bin/sh\nHERE="$(cd "$(dirname "$0")" && pwd)"\nexec "$HERE/../node/node" "$HERE/src/cli/orb.mjs" "$@"\n', { mode: 0o755 });
  // the installer's list of what this version ships (src/platform/install-prune.mjs removes the rest)
  const files = fs.readdirSync(dest, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => path.relative(dest, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();
  fs.writeFileSync(path.join(dest, SHIPPED_LIST), JSON.stringify({ v: 1, files }));
}

await node();
app();
console.log(`recursos de Tauri listos en ${path.relative(ROOT, OUT)}`);
