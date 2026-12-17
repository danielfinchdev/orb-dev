// Shared pieces of the agent adapters: the MCP config that connects every agent to the assistant's board, and how
// a tool call is described. (Where the CLIs live and how processes start and stop: src/platform/proc.mjs.)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeRuntime } from '../platform/proc.mjs';
// How an agent process starts the assistant's MCP server (server.mjs) or one of the user's connectors (launch.mjs, which
// gets the connector's real command and keys from the engine): nodeRuntime() and the script. Nothing secret goes in here.
// (ORB_MCP_SCRIPT: another copy of the server, when the app names one; launch.mjs sits next to it.)
const mcpDir = () => (process.env.ORB_MCP_SCRIPT ? path.dirname(process.env.ORB_MCP_SCRIPT) : path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'mcp'));
export function orbMcpServer(env = {}) {
  const script = process.env.ORB_MCP_SCRIPT || path.join(mcpDir(), 'server.mjs');
  return { command: nodeRuntime(), args: [script], env };
}
export const connectorLauncher = (env = {}) => ({ command: nodeRuntime(), args: [path.join(mcpDir(), 'launch.mjs')], env });

// the MCP servers' environment (Orb's signatures, a connector's keys) never goes on a command line, which any
// process of the user can read: each value moves to the agent's own environment under a name of its own, and the
// server's config keeps only a reference the agent expands when it starts the server (ref(name): "${NAME}" for Claude
// Code, "${env:NAME}" for Cursor). → { servers, env }
export function mcpEnvByRef(servers, ref) {
  const out = {}; const env = {};
  for (const [name, s] of Object.entries(servers ?? {})) {
    const { env: own, ...rest } = s ?? {};
    const refs = {};
    for (const [k, v] of Object.entries(own ?? {})) {
      const key = `ORB_MCP_${name}_${k}`.replace(/[^A-Za-z0-9_]/g, '_');
      env[key] = String(v); refs[k] = ref(key);
    }
    out[name] = Object.keys(refs).length ? { ...rest, env: refs } : rest;
  }
  return { servers: out, env };
}

// The CLI's own words when it has no signed-in account (Cursor: «Authentication required. Please run 'agent login'»).
// Matched loosely so a wording change in the CLI keeps working; only the stderr text is looked at, never a credential.
export const isAuthFailure = (text) => /authentication required|not (?:logged|signed) in|(?:agent|cursor-agent|grok) login/i.test(String(text ?? ''));

// A text cut to `max` characters in all, the end of it saying how many were left out (es/en by `lang`). The count is never cut off
// by a later slice to the same length: what comes out is never longer than `max`.
export function clipCounted(text, max, lang = 'es') {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  const mark = (n) => `\n… [${lang === 'en' ? `${n} more characters not shown` : `faltan ${n} caracteres`}]`;
  const head = max - mark(s.length).length;
  return s.slice(0, head) + mark(s.length - head);
}
// Bounded text for the UI (tool inputs and outputs can be huge).
export const clip = (value, max = 4000) => {
  const s = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return s.length > max ? `${s.slice(0, max)}… (${s.length - max} caracteres más)` : s;
};

// The paths a tool call names, under whatever key its tool uses (file_path, notebook_path, LSP's filePath, directory…):
// what Orb's limits judge for a tool they do not know.
const PATH_KEY = /(?:path|file|dir|directory|folder)$/i;
export const pathValues = (input) => Object.entries(input && typeof input === 'object' ? input : {}).filter(([k, v]) => PATH_KEY.test(k) && typeof v === 'string' && v).map(([, v]) => v);

// Tool inputs shown as one line: the most telling field first.
// A tool that types on the user's keyboard (orb_desktop_type) shows how much it types, never the text: it can be a password.
export const TYPES_TEXT = /(?:^|__|:)orb_desktop_type$/;
export function describeInput(input, tool) {
  if (!input || typeof input !== 'object') return clip(input, 300);
  if (TYPES_TEXT.test(String(tool ?? ''))) return `escribe ${[...String(input.text ?? '')].length} caracteres`;
  for (const key of ['command', 'file_path', 'path', 'pattern', 'url', 'query', 'description', 'prompt']) if (input[key]) return clip(String(input[key]), 300);
  return clip(input, 300);
}
