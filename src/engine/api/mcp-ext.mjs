// Ajustes › Avanzado › «Controlar Orb desde fuera»: the switch (off by default), the tokens, the scope and the projects each one
// may use. The server itself is src/engine/host/mcp-external.mjs. This PC's window only (permissions.mjs): a phone or an agent
// never reaches these methods. Making a token, choosing its projects and switching the server on ask for the master
// password (UNLOCK_METHODS); revoking or removing one, and switching the server off, need nothing.
import fs from 'node:fs';
import path from 'node:path';
import { ctx } from '../../platform/context.mjs';
import { writeJson } from '../../platform/paths.mjs';
import { AGENTS } from '../../domain/tasks/board-common.mjs';
import { listTokens, createToken, revokeToken, removeToken, setTokenProjects, DEFAULT_DAYS, MAX_DAYS, SCOPES } from '../../domain/security/mcp-ext-tokens.mjs';
import { createMcpExternal, DEFAULT_PORT } from '../host/mcp-external.mjs';
import { DISCOVERY_FILE, CONTROL_PROTOCOL } from '../../shared/control-external.mjs';
import { createBridge } from '../host/mcp-external-bridge.mjs';
import { fail, str, oneOf } from './common.mjs';

const KEY = 'mcpext_enabled';
const PORT_KEY = 'mcpext_port';

// link(): () → { scheduler, sessions, call } (the engine's pieces, looked up when a tool runs)
export function mcpExtMethods({ board, link = null, log = () => {}, version = '0', emit = () => {}, now = Date.now }) {
  const master = () => ctx.master;
  const bridge = createBridge({ board, link: link ?? (() => { throw new Error('the engine is not ready'); }) });
  const server = createMcpExternal({ board, master, bridge, agents: AGENTS, log, version, now });
  const discovery = () => path.join(ctx.paths.data, DISCOVERY_FILE);
  const publish = (st) => { try { writeJson(discovery(), { v: 1, pid: process.pid, port: st.port, url: st.url, protocol: CONTROL_PROTOCOL, app: version }); } catch (error) { log(`mcp-externo: no se pudo escribir ${DISCOVERY_FILE}: ${error.message}`); } };
  const unpublish = () => { try { fs.rmSync(discovery(), { force: true }); } catch { /* a stale file is checked by pid */ } };
  // ORB_MCPEXT_PORT: tests (0 = any free port); the app never sets it.
  const portOf = () => {
    if (/^\d{1,5}$/.test(process.env.ORB_MCPEXT_PORT ?? '')) return Number(process.env.ORB_MCPEXT_PORT);
    const p = Number(board.setting(PORT_KEY));
    return Number.isInteger(p) && p >= 1024 && p <= 65535 ? p : DEFAULT_PORT;
  };
  const enabled = () => board.setting(KEY) === '1';
  const wrap = (fn) => { try { return fn(); } catch (error) { if (error?.name === 'TokenError') fail(error.message); throw error; } };
  const projectNames = () => board.projects().map((p) => p.name);
  const checkProjects = (list) => {
    if (!Array.isArray(list)) fail('projects: lista');
    const known = new Set(projectNames());
    const bad = list.find((p) => typeof p !== 'string' || !known.has(p));
    if (bad !== undefined) fail(`proyecto desconocido: ${String(bad).slice(0, 80)}`);
    return list;
  };
  const state = () => ({ enabled: enabled(), ...server.status(), scopes: SCOPES, configuredPort: portOf(), defaultDays: DEFAULT_DAYS, maxDays: MAX_DAYS, vaultOpen: Boolean(master()?.unlocked?.()), tokens: listTokens(master(), now()), projects: projectNames(), agents: AGENTS });
  const changed = () => { try { emit('mcpext:changed', {}); } catch { /* nobody listens */ } };
  // the server follows the switch; it only starts when asked (never by default)
  const apply = async () => {
    if (enabled()) publish(await server.start(portOf())); else { await server.stop(); unpublish(); }
  };
  const startup = async () => { if (enabled()) { try { publish(await server.start(portOf())); log('mcp-externo: servidor en 127.0.0.1'); } catch (error) { log(`mcp-externo: no arrancó: ${error.message}`); } } };
  return {
    startup, stop: async () => { await server.stop(); unpublish(); }, server,
    methods: {
      'mcpExt.state': () => state(),
      'mcpExt.setEnabled': async ({ enabled: on }) => {
        if (typeof on !== 'boolean') fail('enabled: true o false');
        board.setting(KEY, on ? '1' : '0');
        try { await apply(); } catch (error) { board.setting(KEY, '0'); fail(`No se pudo abrir el puerto ${portOf()}: ${error.message}`); }
        log(`mcp-externo: ${on ? 'activado' : 'apagado'}`); changed();
        return state();
      },
      'mcpExt.createToken': ({ name, projects, days, scope }) => {
        const out = wrap(() => createToken(master(), { name: str(name, 'nombre', 100), projects: checkProjects(projects), days: days ?? DEFAULT_DAYS, scope: oneOf(scope ?? 'read', SCOPES, 'alcance'), now: now() }));
        log(`mcp-externo: token «${out.name}» (${out.id}) creado (${out.scope}) para ${out.projects.length} proyecto(s)`); changed();
        return { ...out, url: server.status().url ?? `http://127.0.0.1:${portOf()}/mcp` };
      },
      'mcpExt.setProjects': ({ id, projects }) => {
        const out = wrap(() => setTokenProjects(master(), str(id, 'token', 40), checkProjects(projects), now()));
        log(`mcp-externo: proyectos del token ${out.id} cambiados`); changed(); return out;
      },
      'mcpExt.revoke': ({ id }) => { const out = wrap(() => revokeToken(master(), str(id, 'token', 40), now())); log(`mcp-externo: token ${out.id} revocado`); changed(); return out; },
      'mcpExt.remove': ({ id }) => { wrap(() => removeToken(master(), str(id, 'token', 40))); log(`mcp-externo: token ${id} borrado`); changed(); return true; }
    }
  };
}
