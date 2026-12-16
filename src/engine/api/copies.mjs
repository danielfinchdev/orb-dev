// What a project says its isolated copies need (files git does not keep, setup commands, a web preview) and the window's
// calls about one copy (its state, its preview). Only the owner's window calls these (permissions.mjs: 'pc').
import fs from 'node:fs';
import path from 'node:path';
import { tr } from '../../platform/context.mjs';
import { hostCall } from '../host/host.mjs';
import { fail, str } from './common.mjs';
import { readSettings, saveSettings, suggestSettings, verdicts, approveCommand, stateOf, retrySetup, startPreview, stopPreview } from '../copy-ready.mjs';

export function copyMethods({ board, chatTrees, project, emit, log }) {
  // The folder a chat works in inside its copy, from Orb's record only.
  const copyOf = (id, taskId = null) => {
    // a task's own isolated copy (a «compare agents» attempt): the folder Orb recorded when it launched the task
    if (taskId != null && taskId !== '') {
      const t = board.task(Number(taskId));
      if (!t?.workdir || !t.branch || !fs.existsSync(t.workdir)) fail(tr('msg.chatWt.noCopy'));
      const p = board.project(t.project) ?? fail(tr('msg.api.noProject', { name: t.project }));
      // the folder the agent works in (a project in a subfolder of its repository has the same subfolder in the copy)
      const at = board.setting(`copycwd:${t.id}`);
      return { project: p, copyPath: at && fs.existsSync(at) ? at : t.workdir };
    }
    const sid = str(id, 'conversación', 64);
    const info = chatTrees.info(sid);
    if (!info?.path || info.removed) fail(tr('msg.chatWt.noCopy'));
    const p = board.project(info.project) ?? fail(tr('msg.api.noProject', { name: info.project }));
    return { project: p, copyPath: info.prefix ? path.join(info.path, info.prefix) : info.path };
  };
  const view = (p) => ({ settings: readSettings(board, p.name), verdicts: verdicts(board, p) });
  return {
    'projects.copySettings': ({ name }) => view(project(name)),
    'projects.setCopySettings': ({ name, settings }) => { const p = project(name); saveSettings(board, p.name, settings); return view(p); },
    // only a proposal: nothing is saved until the owner confirms it.
    'projects.copySuggest': ({ name }) => suggestSettings(project(name).path),
    'projects.copyApprove': ({ name, command }) => { const p = project(name); approveCommand(board, p, str(command, 'comando', 500)); return view(p); },
    // the state of the copy of chat `session` (or of task `task`'s own copy): { status: 'none'|'preparing'|'ready'|'failed'|'approval', message, preview, hasPreview }
    'copies.state': ({ session, task }) => {
      let c; try { c = copyOf(session, task); } catch { return { status: 'none', hasPreview: false }; }
      const { log: _log, ...state } = stateOf(c.copyPath);
      return { ...state, hasPreview: Boolean(readSettings(board, c.project.name).preview.command) };
    },
    // starts (or finds) the copy's web and opens it in the PC's browser
    'copies.preview': async ({ session, task }) => {
      const c = copyOf(session, task);
      const out = await startPreview({ board, project: c.project, copyPath: c.copyPath });
      hostCall('host.openUrl', { url: out.url }).catch((error) => log?.(`vista previa: ${error.message}`));
      emit?.('copy:ready', { path: c.copyPath, status: 'preview' });
      return { url: out.url, port: out.port };
    },
    'copies.stopPreview': ({ session, task }) => ({ stopped: stopPreview(copyOf(session, task).copyPath) }),
    // the setup again, after the owner approved a command or fixed the cause
    'copies.retry': ({ session, task }) => { const c = copyOf(session, task); retrySetup({ board, project: c.project, copyPath: c.copyPath, emit }).catch((error) => log?.(`copia lista: ${error.message}`)); return { started: true }; }
  };
}
