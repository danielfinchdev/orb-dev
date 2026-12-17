// Claude Code plugins, driven through its own CLI (`claude plugin ...`). Orb never edits Claude's files: every change is
// a CLI call, so the plugin store stays consistent with what Claude itself reads.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { executable } from '../../agents/index.mjs';
import { onProcessEnd } from '../../agents/live.mjs';
import { cleanEnv, killTree } from '../../platform/proc.mjs';

const MAX_OUT = 16 * 1024 * 1024;
const SHORT_MS = 60_000;
const LONG_MS = 180_000;
const CACHE_MS = 10 * 60_000;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}(@[A-Za-z0-9][A-Za-z0-9._-]{0,127})?$/;
const SHA_RE = /^[a-f0-9]{64}$/;

export class PluginError extends Error {
  constructor(message, code, extra = {}) { super(message); this.code = code; Object.assign(this, extra); }
}

export const validId = (id) => {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new PluginError('Invalid plugin id', 'invalid');
  return id;
};
const validSha = (sha) => {
  if (sha == null || sha === '') return null;
  if (typeof sha !== 'string' || !SHA_RE.test(sha)) throw new PluginError('Invalid command hash', 'invalid');
  return sha;
};

// "~2.7k" -> 2700, "~80 tok" -> 80
export function parseTokens(text) {
  const m = /([\d][\d,.]*)\s*([kKmM])?/.exec(String(text ?? ''));
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  return Math.round(n * ({ k: 1e3, m: 1e6 }[(m[2] ?? '').toLowerCase()] ?? 1));
}

export function parseDetails(text) {
  const empty = () => ({ count: 0, names: [] });
  const out = { skills: empty(), agents: empty(), hooks: empty(), mcp: empty(), lsp: empty(), alwaysOnTokens: null };
  const kinds = { skills: 'skills', agents: 'agents', hooks: 'hooks', 'mcp servers': 'mcp', 'lsp servers': 'lsp' };
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const comp = /^\s*(Skills|Agents|Hooks|MCP servers|LSP servers)\s*\((\d+)\)\s*(.*)$/i.exec(line);
    if (comp) {
      const key = kinds[comp[1].toLowerCase()];
      out[key] = { count: Number(comp[2]), names: comp[3].split(/[,\s]{1,}(?=\S)/).map((s) => s.trim()).filter(Boolean) };
      continue;
    }
    const tok = /^\s*Always-on:\s*(.*)$/i.exec(line);
    if (tok) out.alwaysOnTokens = parseTokens(tok[1]);
  }
  return out;
}

// the last line of a CLI answer that is a JSON object (the CLI may print notices before it)
function lastJson(text) {
  const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) { try { const v = JSON.parse(lines[i]); if (v && typeof v === 'object') return v; } catch { /* not JSON */ } }
  try { const v = JSON.parse(String(text)); if (v && typeof v === 'object') return v; } catch { /* not JSON */ }
  return null;
}

// The marketplace's declared command, read defensively: its field names are not documented.
export function shownCommandOf(json) {
  const shown = json?.shownCommand;
  if (!shown) return null;
  let command = null; let sha = null;
  const walk = (v) => {
    if (typeof v === 'string') { if (!sha && SHA_RE.test(v)) sha = v; else if (!command && v.trim()) command = v; return; }
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
      if (typeof x === 'string' && /sha/i.test(k) && SHA_RE.test(x)) sha ??= x;
      else if (typeof x === 'string' && /^(command|text|cmd|script|value)$/i.test(k)) command ??= x;
    }
  };
  walk(shown);
  if (shown && typeof shown === 'object') {
    for (const v of Object.values(shown)) if (typeof v === 'string' && !SHA_RE.test(v) && !command && v.trim()) command = v;
    sha ??= typeof json.sha256 === 'string' && SHA_RE.test(json.sha256) ? json.sha256 : null;
  }
  if (!sha) { const m = /[a-f0-9]{64}/.exec(JSON.stringify(json)); sha = m ? m[0] : null; }
  // never ask the user to accept a command they cannot see: without a readable text, show the raw declaration
  return sha ? { command: command?.trim() ? command : JSON.stringify(shown, null, 2), sha256: sha } : null;
}

const httpUrl = (u) => { try { const p = new URL(u); return p.protocol === 'https:' || p.protocol === 'http:' ? p.href : null; } catch { return null; } };

function frontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const out = {};
  if (!m) return out;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^(name|description)\s*:\s*(.*)$/.exec(line);
    if (kv) out[kv[1]] = kv[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

export function userSkills(home) {
  const root = path.join(home, '.claude', 'skills');
  const out = [];
  let rootReal; let names;
  try { rootReal = fs.realpathSync(root); names = fs.readdirSync(root); } catch { return out; }
  for (const dirName of names.sort()) {
    try {
      const dir = path.join(root, dirName);
      const real = fs.realpathSync(dir);
      // a link that leaves the skills folder is not read
      if (path.relative(rootReal, real).startsWith('..') || path.isAbsolute(path.relative(rootReal, real))) continue;
      const file = path.join(real, 'SKILL.md');
      if (!fs.statSync(file).isFile()) continue;
      const fd = fs.openSync(file, 'r');
      let text;
      try { const buf = Buffer.alloc(64 * 1024); text = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0)); } finally { fs.closeSync(fd); }
      const fm = frontmatter(text);
      out.push({ name: fm.name || dirName, description: fm.description || '', dir });
    } catch { /* unreadable: skipped */ }
  }
  return out;
}

export function createClaudePlugins({ exe = () => executable('claude'), home = os.homedir(), now = () => Date.now(), shortMs = SHORT_MS, longMs = LONG_MS, cacheMs = CACHE_MS } = {}) {
  let cache = null; // { at, data }
  let inflight = null;
  let queue = Promise.resolve();

  const binary = () => { try { return exe(); } catch { return null; } };
  const available = () => Boolean(binary());

  function run(args, timeoutMs) {
    return new Promise((resolve) => {
      const file = binary();
      if (!file) return resolve({ code: null, stdout: '', stderr: 'Claude Code is not installed', missing: true });
      const script = /\.(mjs|js)$/i.test(file); // the tests' fake CLI
      let stdout = ''; let stderr = ''; let size = 0; let timedOut = false; let over = false; let done = false;
      let child;
      const finish = (code) => { if (done) return; done = true; clearTimeout(timer); resolve({ code, stdout, stderr, timedOut, over }); };
      let timer = null;
      try { child = spawn(script ? process.execPath : file, script ? [file, ...args] : args, { windowsHide: true, shell: false, env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] }); } catch (error) { stderr = error.message; return finish(null); }
      child.stdout.on('data', (c) => { size += c.length; if (size > MAX_OUT) { over = true; killTree(child); try { child.kill(); } catch { /* gone */ } return; } stdout += c; });
      child.stderr.on('data', (c) => { if (stderr.length < 64 * 1024) stderr += c; });
      timer = setTimeout(() => { timedOut = true; killTree(child); try { child.kill(); } catch { /* gone */ } }, timeoutMs);
      child.on('error', (error) => { stderr += error.message; finish(null); });
      onProcessEnd(child, (code) => finish(code), { graceMs: 300 });
    });
  }

  async function load() {
    const r = await run(['plugin', 'list', '--available', '--json'], shortMs);
    if (r.missing) throw new PluginError(r.stderr, 'unavailable');
    if (r.timedOut) throw new PluginError('Claude Code took too long to answer', 'timeout');
    let json = null; try { json = JSON.parse(r.stdout); } catch { /* handled below */ }
    if (r.code !== 0 || !json || typeof json !== 'object') throw new PluginError((r.stderr || r.stdout || 'Could not read the plugin list').trim().slice(0, 500), 'failed');
    const installed = (Array.isArray(json.installed) ? json.installed : []).filter((p) => p && typeof p.id === 'string');
    const avail = (Array.isArray(json.available) ? json.available : []).filter((p) => p && typeof p.pluginId === 'string').map((p) => ({
      id: p.pluginId, name: String(p.name ?? p.pluginId.split('@')[0]), description: String(p.description ?? ''), marketplace: String(p.marketplaceName ?? p.pluginId.split('@')[1] ?? ''),
      installs: Number.isFinite(Number(p.installCount)) && p.installCount != null ? Number(p.installCount) : null, sourceUrl: httpUrl(p.source?.url),
      lname: String(p.name ?? p.pluginId.split('@')[0]).toLowerCase(), lid: p.pluginId.toLowerCase(), ldesc: String(p.description ?? '').toLowerCase()
    }));
    return { installed, available: avail, fetchedAt: now() };
  }

  async function list({ force = false } = {}) {
    if (!force && cache && now() - cache.at < cacheMs) return cache.data;
    if (!inflight) inflight = load().then((data) => { cache = { at: now(), data }; return data; }).finally(() => { inflight = null; });
    return inflight;
  }
  const invalidate = () => { cache = null; };

  async function marketplaces() {
    const r = await run(['plugin', 'marketplace', 'list', '--json'], shortMs);
    let json = null; try { json = JSON.parse(r.stdout); } catch { /* none */ }
    const items = Array.isArray(json) ? json : Array.isArray(json?.marketplaces) ? json.marketplaces : [];
    return items.filter((m) => m && typeof m.name === 'string').map((m) => ({ name: m.name, repo: String(m.repo ?? m.source ?? '') }));
  }

  async function state() {
    if (!available()) return { available: false, installed: [], skills: [], marketplaces: [], counts: { installed: 0, available: 0 }, fetchedAt: null };
    const data = await list();
    const byId = new Map(data.available.map((p) => [p.id, p]));
    const installed = data.installed.map((p) => {
      const known = byId.get(p.id); const [name, market = ''] = p.id.split('@');
      return { id: p.id, name: known?.name ?? name, marketplace: known?.marketplace ?? market, version: p.version ?? null, scope: p.scope ?? null, enabled: p.enabled !== false, installedAt: p.installedAt ?? null, lastUpdated: p.lastUpdated ?? null, synced: p.scope === 'synced' };
    });
    let markets = []; try { markets = await marketplaces(); } catch { /* optional */ }
    // the catalog also lists marketplaces the user never added (Anthropic's directory): offer them as filters too
    const named = new Set(markets.map((m) => m.name));
    for (const p of data.available) if (p.marketplace && !named.has(p.marketplace)) { named.add(p.marketplace); markets.push({ name: p.marketplace, repo: '' }); }
    return { available: true, installed, skills: userSkills(home), marketplaces: markets, counts: { installed: installed.length, available: data.available.length }, fetchedAt: data.fetchedAt };
  }

  async function search({ query = '', marketplace = 'all', offset = 0, limit = 50 } = {}) {
    if (!available()) return { items: [], total: 0 };
    const data = await list();
    const q = String(query ?? '').trim().toLowerCase();
    const n = Math.trunc(Number(limit)); const lim = Number.isFinite(n) ? Math.min(100, Math.max(1, n)) : 50;
    const off = Math.max(0, Math.trunc(Number(offset)) || 0);
    const have = new Set(data.installed.map((p) => p.id));
    const rows = [];
    for (const p of data.available) {
      if (marketplace && marketplace !== 'all' && p.marketplace !== marketplace) continue;
      let rank = 1;
      if (q) { if (p.lname.includes(q) || p.lid.includes(q)) rank = 0; else if (p.ldesc.includes(q)) rank = 1; else continue; }
      rows.push({ p, rank });
    }
    rows.sort((a, b) => a.rank - b.rank || (b.p.installs ?? -1) - (a.p.installs ?? -1) || a.p.id.localeCompare(b.p.id));
    return {
      total: rows.length,
      items: rows.slice(off, off + lim).map(({ p }) => ({ id: p.id, name: p.name, description: p.description, marketplace: p.marketplace, installs: p.installs, installed: have.has(p.id), sourceUrl: p.sourceUrl }))
    };
  }

  async function details(id) {
    validId(id);
    const data = await list();
    if (!data.installed.some((p) => p.id === id)) throw new PluginError('Plugin is not installed', 'notInstalled');
    const r = await run(['plugin', 'details', id], shortMs);
    if (r.timedOut) throw new PluginError('Claude Code took too long to answer', 'timeout');
    if (r.code !== 0) throw new PluginError((r.stderr || r.stdout || 'Could not read the plugin details').trim().slice(0, 500), 'failed');
    return parseDetails(r.stdout);
  }

  // Write operations run one at a time: two CLI writes on the same store could corrupt it.
  const serial = (job) => { const p = queue.then(job, job); queue = p.catch(() => {}); return p; };

  function write(verb, id, { extra = [], acceptCommand = null, ms = shortMs, needsInstalled = false, refuseSynced = false } = {}) {
    validId(id); const sha = validSha(acceptCommand);
    return serial(async () => {
      if (!available()) throw new PluginError('Claude Code is not installed', 'unavailable');
      if (needsInstalled || refuseSynced) {
        const entry = (await list()).installed.find((p) => p.id === id);
        if (!entry) throw new PluginError('Plugin is not installed', 'notInstalled');
        if (refuseSynced && entry.scope === 'synced') throw new PluginError('This plugin comes from claude.ai and cannot be uninstalled here', 'synced');
      }
      const args = ['plugin', verb, id, '--json', ...extra, ...(sha ? ['--accept-command', sha] : [])];
      const r = await run(args, ms);
      invalidate();
      if (r.timedOut) throw new PluginError('Claude Code took too long to answer', 'timeout');
      const json = lastJson(r.stdout);
      const shown = !sha ? shownCommandOf(json) : null;
      if (shown) return { ok: false, needsConfirm: shown, error: json?.message ?? 'Confirmation needed', code: json?.failureCode ?? 'confirm' };
      if (r.code === 0 && json?.outcome !== 'failed') return { ok: true };
      throw new PluginError(String(json?.message ?? (r.stderr || r.stdout || 'The command failed')).trim().slice(0, 500), json?.failureCode ?? 'failed');
    });
  }

  return {
    available, state, search, details, marketplaces, userSkills: () => userSkills(home),
    refresh: async () => { invalidate(); return state(); },
    list,
    install: (id, o = {}) => write('install', id, { extra: ['-s', 'user'], acceptCommand: o.acceptCommand, ms: longMs }),
    uninstall: (id) => write('uninstall', id, { refuseSynced: true }),
    setEnabled: (id, enabled) => write(enabled ? 'enable' : 'disable', id, { needsInstalled: true }),
    update: (id, o = {}) => write('update', id, { acceptCommand: o.acceptCommand, ms: longMs, needsInstalled: true })
  };
}
