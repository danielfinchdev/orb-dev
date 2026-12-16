// What the MCP server for agents outside Orb may ask of the engine, and nothing more. Every start goes through the engine's own
// doors (board.createTask, scheduler.createCompare, sessions.create/send) so the guard, the limits and the isolation are the
// ones every task and chat has; this file only adds what an outsider must not choose: «external» tasks, a chat in its own
// copy and at a permission that is never above «Preguntar» nor above the owner's default for new chats.
import path from 'node:path';
import { ctx } from '../../platform/context.mjs';
import { oneLine } from '../../shared/text.mjs';
import { globalPermission } from '../../domain/security/guard.mjs';

const OWNER_KEY = (id) => `mcpext_chat:${id}`;
// least to most
const MODES = ['plan', 'preguntar', 'editar', 'auto'];
export const externalChatMode = (ownerDefault = globalPermission()) => (MODES.indexOf(ownerDefault) !== -1 && MODES.indexOf(ownerDefault) < MODES.indexOf('preguntar') ? ownerDefault : 'preguntar');

const inside = (root, dir) => Boolean(root && dir) && path.resolve(dir).toLowerCase().startsWith(path.resolve(root).toLowerCase() + path.sep);
// The text goes straight to the chat: no «@» attachments (they would read other tasks, chats and logs), and nothing in it counts as
// the owner's own words (so it can never lift the push barrier).
const deliver = (sessions, id, text) => sessions.message(id, text, { asked: [] });

// link(): () → { scheduler, sessions, call(method, params) } (the engine's pieces, looked up when used: they exist after this does)
export function createBridge({ board, link }) {
  const chatState = (id) => {
    const { sessions } = link(); const s = sessions.get(id);
    if (!s || s.kind !== 'chat') return null;
    const items = sessions.items(id, { limit: 12 });
    const said = [...items].reverse().find((i) => i.role === 'assistant' && i.kind === 'text');
    const last = said ? (typeof said.body === 'string' ? said.body : said.body?.text ?? '') : '';
    return { id, project: s.project, title: s.title, status: s.status, running: sessions.isRunning(id), pending: sessions.pendingApprovals(id).length, permission: s.permission, lastItem: items.at(-1)?.id ?? 0, last };
  };
  const owner = (id) => board.setting(OWNER_KEY(String(id))) || null;
  const chats = {
    owner, info: chatState,
    list: (who) => board.all(`SELECT key FROM settings WHERE key LIKE 'mcpext_chat:%' AND value = ?`, who)
      .map((r) => chatState(r.key.slice('mcpext_chat:'.length))).filter((c) => c && !link().sessions.get(c.id)?.archived)
      .map(({ id, project, title, status }) => ({ id, project, title, status })).slice(0, 20),
    async start({ project, agent, model, reasoning, text, title, actor }) {
      const { sessions, call } = link();
      const permission = externalChatMode();
      // its own copy of the project (a worktree), never the owner's folder; «Acceso total» is not a thing a client can ask for
      const made = await call('sessions.create', { project, agent, model, reasoning, permission, workspace: 'worktree', title: title || oneLine(text, 60) });
      board.setting(OWNER_KEY(made.id), actor);
      try { deliver(sessions, made.id, text); } catch (error) {
        board.settingJson(OWNER_KEY(made.id), null);
        try { await sessions.remove(made.id); } catch { /* a leftover empty chat is the owner's to delete */ }
        throw error;
      }
      const state = chatState(made.id);
      return { id: made.id, status: state?.status ?? 'idle', permission };
    },
    send: async (id, text) => {
      const { sessions } = link(); const s = sessions.get(id);
      // the owner may have raised the chat (Auto, Acceso total) or moved it out of its copy: it then takes nothing from outside
      const cap = MODES.indexOf(externalChatMode());
      if (!s || !['plan', 'preguntar'].includes(s.permission) || MODES.indexOf(s.permission) > cap || !inside(ctx.paths?.chatTrees, s.cwd)) throw new Error('this chat no longer takes messages from outside');
      return deliver(sessions, id, text);
    },
    stop: (id) => link().sessions.stop(id)
  };
  return {
    chats,
    createTask: ({ project, title, description, agent, actor }) => board.createTask({ project, title, description, agent, mode: 'aislada', launch: 'auto', external: true }, actor),
    createCompare: (args, actor) => link().scheduler.createCompare({ ...args, external: true }, actor),
    compareGroup: (id) => { try { return link().scheduler.compareGroup(id); } catch { return null; } },
    compareInfo: (id) => link().scheduler.compareInfo(id),
    compares: (who) => link().scheduler.listCompares().filter((g) => board.task(g.id)?.created_by === who).slice(0, 20).map(({ id, project, title, status }) => ({ id, project, title, status })),
    taskStat: async (task) => {
      const stat = await link().scheduler.attemptStat(task, board.project(task.project));
      return stat ? { files: stat.files.length, added: stat.added, removed: stat.removed } : null;
    },
    // Only stopping: a task or an attempt is cancelled (its copy is kept), a chat's turn is interrupted.
    async stop({ kind, id }, actor) {
      const { scheduler } = link();
      if (kind === 'chat') return { chat: id, stopped: chats.stop(id) };
      const ids = kind === 'task' ? [id] : scheduler.compareGroup(id).tasks;
      const stopped = [];
      for (const tid of ids) { try { scheduler.cancel(tid, actor); stopped.push(tid); } catch { /* already finished */ } }
      return { tasks: stopped };
    }
  };
}
