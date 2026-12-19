// Tareas on the PC as in the mock-up 03-tareas: filters are Orb's menus, the state tabs carry their counts, the rows' buttons
// are the 24 px ones, every call of an action is still there and the phone keeps its layout. Checked by reading the source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const read = (f) => readFileSync(join(ROOT, f), 'utf8');
const tasks = read('src/ui/views/tasks.jsx');
const pc = tasks.slice(tasks.indexOf('const PC_FILTERS'));
const rowActions = pc.slice(pc.indexOf('function RowActions'), pc.indexOf('// A row of the list'));

test('the project and agent filters are Orb menus, never the system select', () => {
  assert.doesNotMatch(tasks, /<select[\s>]/);
  assert.match(pc, /<Select value=\{project\}[^>]*data-testid="task-filter-project"/);
  assert.match(pc, /<Select value=\{agent\}[^>]*data-testid="task-filter-agent"/);
});

test('the state tabs are a segmented control with a counter and do not wrap', () => {
  for (const key of ['todas', 'encurso', 'aprobar', 'encola', 'incidencias', 'hechas']) assert.match(pc, new RegExp(`\\['${key}', 'tasks\\.filter\\.`), key);
  assert.match(pc, /<TabsList className="h-auto min-h-\(--ctl\) flex-nowrap [^"]*@max-\[44rem\]\/tasks:flex-wrap [^"]*" data-testid="task-filters">/);
  assert.match(pc, /<span className="n [^"]*tabular-nums">\{n\}<\/span>/);
});

test('the buttons of a row are the 24 px ones', () => {
  assert.ok((rowActions.match(/<Button size="xs"/g) ?? []).length >= 6);
  assert.match(rowActions, /<IconButton small /);
  assert.match(rowActions, /<MoreButton small /);
  assert.doesNotMatch(rowActions, /size="sm"|size="default"/);
});

test('the list and the panel use the pieces of the design system', () => {
  assert.match(pc, /<ListCard /);
  assert.match(pc, /<ListRow /);
  assert.match(pc, /<SectionLabel /);
  assert.match(pc, /<Empty /);
  assert.match(pc, /<ChatPanel /);
  assert.doesNotMatch(pc, /text-primary(?![-\w])/);
});

test('every action keeps its call, its parameters and its confirmation', () => {
  const actions = tasks.slice(tasks.indexOf('function taskActions'), tasks.indexOf('// A task read whole'));
  for (const piece of [
    "call('tasks.accept', { id: t.id })", "call('tasks.launchAnyway', { id: t.id })", "call('tasks.retry', { id: t.id })", 
    "call('projects.merge', { name: t.project, branch: t.branch })", "call('tasks.discardBranch', { id: t.id })", "call('tasks.cancel', { id: t.id })",
    "call('tasks.reassign', { id: t.id, agent: v.agent,", "call('projects.createPr', { name: t.project, branch: t.branch, title: v.title, body: v.body })",
    "undoTask(tr, t)","{ ok: tr('tasks.merge.ok'), danger: true }", "{ ok: tr('tasks.discard.ok'), danger: true }",
    "{ ok: tr('tasks.cancel.title'), cancel: tr('tasks.cancel.back'), danger: true }"
  ]) assert.ok(actions.includes(piece), piece);
  // approving and rejecting still go through the one place that signs exactly what is shown
  assert.match(pc, /onClick=\{run\(\(\) => approveTask\(t\)\)\}/);
  assert.match(pc, /onClick=\{run\(\(\) => rejectTask\(t\)\)\}/);
  const approval = read('src/ui/components/task-approval.jsx');
  assert.match(approval, /call\('tasks\.approve', \{ id: full\.id, decision: 'approved', hash: full\.previewHash \}\)/);
  assert.match(approval, /call\('tasks\.approve', \{ id: full\.id, decision: 'rejected', hash: full\.previewHash \}\)/);
  // «Deshacer» of a held task: the same dialog, now with the preview of the files (3.8.10)
  const state = read('src/ui/components/task-state.jsx');
  assert.match(state, /form\(t\('tasks\.undo\.title'\), \{/);
  assert.match(state, /call\('tasks\.undo', \{ id: task\.id, \.\.\.\(v\.hash \? \{ hash: v\.hash \} : \{\}\) \}\)/);
  // the buttons behind the dialog are not dimmed; the per-task lock stops a second click instead
  assert.match(state, /undoing\.has\(task\.id\)/);
  assert.doesNotMatch(tasks, /run\(undo\)/);
});

test('the phone and a linked browser keep their layout', () => {
  assert.match(tasks, /return fullPc\(\) \? <TasksPc route=\{route\} \/> : <TasksLegacy route=\{route\} \/>;/);
  assert.match(tasks, /if \(phone && route\.id != null\) return/);
  assert.match(tasks, /const FILTERS = \[/);
});

test('every data-testid the files had before is still there', () => {
  const retired = new Set(['live-strip']); // the block above the message box: its tasks are lines of the conversation now
  const files = ['src/ui/views/tasks.jsx', 'src/ui/components/task-approval.jsx', 'src/ui/components/task-changes.jsx', 'src/ui/components/task-state.jsx', 'src/ui/components/live-tasks.jsx'];
  for (const f of files) {
    let old; try { old = execFileSync('git', ['show', `d3324046:${f}`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { continue; } // not a git checkout
    const now = read(f);
    for (const id of new Set([...old.matchAll(/data-testid="([^"]+)"/g)].map((m) => m[1]))) if (!retired.has(id)) assert.ok(now.includes(`testid="${id}"`), `${f}: ${id}`);
  }
});

test('the texts the board adds exist in Spanish and in English', async () => {
  const { default: es } = await import('../src/shared/locales/es/tasks.mjs');
  const { default: en } = await import('../src/shared/locales/en/tasks.mjs');
  const used = new Set([...(tasks + read('src/ui/components/task-changes.jsx')).matchAll(/tr?\('((?:tasks|panel)\.[\w.]+)'/g)].map((m) => m[1]));
  for (const key of used) { assert.ok(key in es, `es ${key}`); assert.ok(key in en, `en ${key}`); }
});

test('step 7C-b: a held task is accepted from its row only after a confirmation that shows why the guard held it', () => {
  assert.match(rowActions, /acceptHeld\(tr, t\)[^\n]*task-row-accept"/);
  const state = read('src/ui/components/task-state.jsx');
  const accept = state.slice(state.indexOf('export async function acceptHeld'), state.indexOf('// What «Deshacer» says'));
  assert.match(accept, /await confirm\(t\('tasks\.held\.acceptTitle', \{ id: task\.id \}\), t\('tasks\.held\.acceptBody', \{ title: task\.title, why \}\)/);
  assert.match(accept, /h\.reasons/, 'the reason the guard held it is in the question');
  assert.ok(accept.indexOf('await confirm(') < accept.indexOf("call('tasks.accept', { id: task.id })"), 'the call comes after the confirmation');
  assert.match(accept, /return undefined;/, 'cancelling does not accept');
});

test('step 7C-b: a finished task offers «Aceptar resultado» in its row (the same tasks.accept call as the panel), once and never if undone', () => {
  assert.match(rowActions, /!t\.accepted \? <Button size="xs" disabled=\{busy\} onClick=\{run\(a\.accept\)\} data-testid="task-row-accept-result">\{tr\('tasks\.giveOk'\)\}/);
  assert.match(rowActions, /if \(t\.undone\) \{[\s\S]*?return \(/, 'an undone task keeps its menu only');
  const work = read('src/engine/api/work.mjs');
  assert.match(work, /if \(accepted\.has\(task\.id\)\) task\.accepted = true;/);
});

test('step 7C-b: the panel of a task that waits for approval says so in prose before its buttons', () => {
  const detail = pc.slice(pc.indexOf('function TaskPanelDetail'), pc.indexOf('// The Cambios tab'));
  assert.ok(detail.indexOf('data-testid="task-summary"') > 0 && detail.indexOf('data-testid="task-summary"') < detail.indexOf('className="acts-r'), 'summary, then buttons');
  assert.match(detail, /tr\('tasks\.summary\.approval/);
});

test('step 7C-b: the progress of a running row is the 84 px accent bar with no text, and a held reason is cut with an ellipsis', () => {
  const row = pc.slice(pc.indexOf('function TaskRow'), pc.indexOf('// The queue'));
  assert.match(row, /w-\[84px\][^\n]*role="progressbar"/);
  assert.doesNotMatch(row, /bg-primary-text\/70/);
  assert.doesNotMatch(row, /tr\('tasks\.steps'/);
  assert.match(row, /<span className="truncate">\{why\.text\}<\/span>/);
});

test('step 6D: the rows do not retry rejected or sensitive tasks', () => {
  assert.match(rowActions, /undoHeld\(tr, t, \(fn\) => run\(fn\)\(\)\)/);
  assert.match(rowActions, /if \(canRetryFromRow\(t\)\) return <Button[^\n]*task-row-retry/);
  assert.match(tasks, /export const canRetryFromRow = \(t\) => \['failed', 'blocked', 'limited'\]\.includes\(t\?\.status\) && !t\?\.sensitivity\?\.length;/);
  assert.doesNotMatch(rowActions, /'cancelled'/);
});

test('step 6D: the panel of a held task keeps Retry, Reassign and Cancel, and its accept stays in the panel', () => {
  const detail = pc.slice(pc.indexOf('function TaskPanelDetail'), pc.indexOf('// The Cambios tab'));
  const held = detail.slice(detail.indexOf('{t.held ? (<>'), detail.indexOf('{!approval && !t.held'));
  assert.match(held, /<MoreActions items=\{more\}/);
  assert.match(held, /retryable \? <Button onClick=\{run\(retry\)\} data-testid="task-retry"/);
  assert.match(held, /acceptHeld\(tr, t\)[^\n]*task-held-accept/);
  assert.match(detail, /key: 'reassign'/);
  assert.match(detail, /key: 'cancel'/);
});

test('step 6D: the buttons of a list or panel are disabled while their action runs, so a double click cannot confirm twice', () => {
  assert.match(pc, /function useBusy\(\)/);
  assert.match(pc, /if \(lock\.current\) return undefined;/);
  assert.match(pc, /<TaskRow [^\n]*busy=\{busy\} run=\{run\} \/>/);
  const detail = pc.slice(pc.indexOf('function TaskPanelDetail'), pc.indexOf('// What a row of the list'));
  for (const piece of ['disabled={busy} onClick={run(merge)}', 'disabled={busy} onClick={run(discard)}', 'disabled={busy} onClick={() => undoTask(tr, t, (fn) => run(fn)())}', 'disabled={busy} onClick={run(cancel)}',
    'disabled={busy} onClick={run(() => approveTask(t))}', 'disabled={busy} onClick={run(() => rejectTask(t))}']) assert.ok(detail.includes(piece), piece);
  for (const piece of ['disabled={busy} onClick={() => undoHeld(tr, t, (fn) => run(fn)())}', 'disabled={busy} onClick={run(() => approveTask(t))}', 'disabled={busy} onClick={run(() => rejectTask(t))}', 'disabled={busy} onClick={run(a.cancel)}']) assert.ok(rowActions.includes(piece), piece);
  // the confirmed calls are awaited so the lock lasts until they end
  for (const name of ['projects.merge', 'tasks.discardBranch', 'tasks.cancel']) assert.ok(tasks.includes("await act(call('" + name + "'"), name);
});

test('step 7C2: the filters are one group that sits beside the tabs or takes the next line whole, and the search is what gives way', () => {
  assert.doesNotMatch(pc, /<span className="grow" \/>/);
  assert.match(pc, /<div className="flex min-w-0 flex-\[1_1_440px\] items-center gap-1\.5 overflow-x-auto /);
  assert.match(pc, /<SearchInput className="w-auto min-w-24 flex-\[0_1_220px\][ "]/);
});

test('step 7C2: every tab but «Todas» carries its number, also 0, in the mock-up order', () => {
  const keys = [...pc.slice(0, pc.indexOf('];')).matchAll(/\['(\w+)', 'tasks\.filter/g)].map((m) => m[1]);
  assert.deepEqual(keys, ['todas', 'encurso', 'aprobar', 'encola', 'incidencias', 'hechas']);
  assert.match(pc, /key !== 'todas' \? <span className="n /);
});

test('step 7C2: the row marked is the task the panel shows, and while it loads the panel waits instead of asking to select one', () => {
  assert.match(pc, /const current = asked \|\| rows\.some\(\(x\) => x\.id === selected\) \? selected : panelOpen && rows\.length \? rows\[0\]\.id : selected;/);
  assert.match(pc, /selected=\{panelOpen && current === x\.id\}/);
  assert.match(pc, /loadingSel \? <div aria-busy="true" data-testid="task-panel-loading" \/>/);
  assert.match(tasks, /function useTaskDetailState\(id\)/);
});

test('step 7C2: what the mock-up draws and Orb already had is connected: +N −M and who reviewed in the rows, photo, request changes and line comments in Cambios', () => {
  const changes = read('src/ui/components/task-changes.jsx');
  assert.match(changes, /call\('tasks\.diff', \{ id: task\.id, stat: true \}\)/);
  assert.match(pc, /const \[stat, statRef\] = useDiffStat\(t, \(t\.status === 'done' \|\| t\.status === 'awaiting_approval'\) && !t\.held && !t\.undone && !t\.review_of\);/);
  assert.match(pc, /tr\('tasks\.reviewedBy', \{ agent:/);
  assert.match(pc, /e\.kind === 'checkpoint'/);
  assert.match(pc, /data-testid="task-request-changes"/);
  assert.match(pc, /go\(\{ view: 'session', id: t\.session_id \}\)/);
  assert.match(changes, /<Writer chatId=\{sessionId\} at=\{\{ path: f\.path, line: r\.line, side: r\.side \}\}/);
  assert.match(read('src/ui/components/diff-comments.jsx'), /addComment\(chatId, \{ \.\.\.at, text \}\)/);
  assert.match(changes, /data-testid="task-change-seen"/);
  // cancelling a running task: the row's button and the panel's, and «Más acciones» for the rest
  assert.match(pc, /data-testid="task-row-cancel"/);
  assert.match(pc, /data-testid="task-cancel-running"/);
  assert.match(pc, /key: 'cancel'/);
});

test('the undo dialog says what is lost when the task has no final snapshot', async () => {
  const { default: es } = await import('../src/shared/locales/es.mjs');
  const { default: en } = await import('../src/shared/locales/en.mjs');
  assert.match(es['tasks.undo.bodyNoFinal'], /se pierde también lo que se haya cambiado después/);
  assert.match(en['tasks.undo.bodyNoFinal'], /loses anything changed afterwards/);
  const state = read('src/ui/components/task-state.jsx');
  assert.match(state, /task\.finalPhoto === false\) return t\('tasks\.undo\.bodyNoFinal'/);
  assert.match(state, /call\('tasks\.get', \{ id: task\.id \}\)/);
});
