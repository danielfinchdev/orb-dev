// Ajustes › Plugins de Claude in the engine's API (this PC's window only: src/domain/security/permissions.mjs). The CLI
// work is in src/engine/host/claude-plugins.mjs; here: shaping every answer as { ok } / { ok:false, error, code }.
import { createClaudePlugins, PluginError } from '../host/claude-plugins.mjs';

export function claudePluginMethods({ emit = () => {}, plugins = createClaudePlugins() } = {}) {
  const guard = (fn, { changes = false } = {}) => async (params = {}) => {
    try {
      const out = await fn(params ?? {});
      if (changes && out?.ok) { try { emit('plugins:changed', {}); } catch { /* nobody listening */ } }
      return out;
    } catch (error) {
      if (error instanceof PluginError) return { ok: false, error: error.message, code: error.code };
      return { ok: false, error: String(error?.message ?? error).slice(0, 500), code: 'failed' };
    }
  };
  // a failed read keeps the usual shape plus the reason, so the window can say why instead of showing an empty list
  const failedState = (error) => ({ available: plugins.available(), error: String(error?.message ?? error).slice(0, 500), installed: [], skills: [], marketplaces: [], counts: { installed: 0, available: 0 }, fetchedAt: null });
  return {
    'claudePlugins.state': async () => {
      try { return await plugins.state(); } catch (error) { return failedState(error); }
    },
    'claudePlugins.search': async (p = {}) => {
      try { return await plugins.search(p ?? {}); } catch (error) { return { items: [], total: 0, error: String(error?.message ?? error).slice(0, 500) }; }
    },
    'claudePlugins.refresh': async () => {
      try { return await plugins.refresh(); } catch (error) { return failedState(error); }
    },
    'claudePlugins.details': guard(async ({ id }) => ({ ok: true, ...(await plugins.details(id)) })),
    'claudePlugins.install': guard(({ id, acceptCommand }) => plugins.install(id, { acceptCommand }), { changes: true }),
    'claudePlugins.uninstall': guard(({ id }) => plugins.uninstall(id), { changes: true }),
    'claudePlugins.setEnabled': guard(({ id, enabled }) => plugins.setEnabled(id, enabled === true), { changes: true }),
    'claudePlugins.update': guard(({ id, acceptCommand }) => plugins.update(id, { acceptCommand }), { changes: true })
  };
}
