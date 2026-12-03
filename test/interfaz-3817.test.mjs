// 3.8.17, step 5 (desktop UI): the chat's ⋯ menu, «Deshacer» of a completed chat, the support agents panel, the HTML page
// card and the length of a permission card. The JSX is read as text; chat-done.js and clipCounted run for real.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers.mjs';
import { pageCsp } from '../src/engine/host/html-pages.mjs';
import { approvalTitle } from '../src/agents/claude.mjs';
import { clipCounted } from '../src/agents/common.mjs';

const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const ui = (...p) => read('src', 'ui', ...p);
const locales = async (file) => ({ es: (await import(`../src/shared/locales/es/${file}.mjs`)).default, en: (await import(`../src/shared/locales/en/${file}.mjs`)).default });

test('7: «Bifurcar» is «Duplicar chat» everywhere the user reads it, and every option of the ⋯ menu says what it does', async () => {
  const sess = await locales('session'); const msg = await locales('msg'); const chat = await locales('chat'); const copia = await locales('copia');
  assert.equal(sess.es['session.fork'], 'Duplicar chat');
  assert.equal(sess.en['session.fork'], 'Duplicate chat');
  for (const lang of ['es', 'en']) {
    for (const all of [sess[lang], msg[lang]]) for (const [k, v] of Object.entries(all)) if (/fork|bifurc/i.test(k)) assert.doesNotMatch(v, /bifurc|\bfork/i, `${lang} ${k}: ${v}`);
  }
  const jsx = ui('views', 'session.jsx');
  const menu = jsx.slice(jsx.indexOf('data-testid="session-more"'), jsx.indexOf('</DropdownMenuContent>'));
  assert.match(menu, /data-testid="fork"><GitFork \/><MenuText label=\{t\('session\.fork'\)\}/);
  const hints = [...new Set([...menu.matchAll(/session\.hint\.\w+|copy\.moveTip/g)].map((m) => m[0]))];
  assert.ok(hints.length >= 10, `one hint per option (${hints.length})`);
  for (const h of hints) for (const lang of ['es', 'en']) assert.ok(chat[lang][h] || copia[lang][h], `${lang} ${h}`);
  assert.match(ui('components', 'commit-dialog.jsx'), /<MenuText label=\{t\('commit\.button'\)\} hint=\{t\('commit\.tip'\)\}/);
  assert.match(read('android', 'app', 'src', 'main', 'java', 'dev', 'orb', 'app', 'ui', 'chats', 'ChatTexts.kt'), /const val FORK = "Duplicar chat"/);
});

test('7: once the chat started there is no «Local / Copia aparte» selector, only the button; the menu entry stays', () => {
  const pills = ui('components', 'workspace-pills.jsx');
  const started = pills.slice(pills.indexOf('if (chat != null) {'), pills.indexOf('const git ='));
  assert.doesNotMatch(started, /<Button|aria-pressed|disabled|workspace\.locked/);
  const jsx = ui('views', 'session.jsx');
  assert.match(jsx, /<MoveToCopyButton s=\{s\} running=\{running\} \/>/);
  // the button sits in a row that does not wrap on a narrow window, so the menu entry is kept for it
  assert.match(jsx, /data-testid="copy-move-menu"/);
});

test('8: «Deshacer» of a completed chat is a toast, not a button over the row', () => {
  const inbox = ui('views', 'orb', 'inbox.jsx');
  assert.doesNotMatch(inbox, /UndoDone|orb-undo-done/);
  assert.match(inbox, /run: \(\) => completeChat\(item\)/);
  assert.match(ui('views', 'orb', 'info.jsx'), /completeChat\(\{ kind: 'conversation', id: conv\.id \}\)/);
});

// chat-done.js with its imports replaced by fakes, so the real logic runs without a window.
async function loadDone() {
  const calls = []; const toasts = [];
  globalThis.__done = { calls, toasts, fail: null };
  const src = ui('lib', 'chat-done.js').replace(/^import .*$/gm, '');
  const fakes = `const D = globalThis.__done;
const call = async (m, a) => { D.calls.push([m, a]); if (D.fail) throw new Error(D.fail); };
const refreshSoon = () => {};
const notify = (n, o) => D.toasts.push({ ...n, o });
const notifyError = (e) => D.toasts.push({ error: String(e.message) });
const t = (k, v) => (v ? k + JSON.stringify(v) : k);
`;
  const m = await import(`data:text/javascript,${encodeURIComponent(`${fakes}${src}
// ${Math.random()}`)}`);
  return { ...m, calls, toasts, D: globalThis.__done };
}

test('8: the toast puts back the right chat, also with several in a row and after the list changed', async () => {
  const m = await loadDone();
  await m.completeChat({ kind: 'session', id: 7 });
  assert.deepEqual(m.calls.at(-1), ['sidebar.complete', { key: 's7', done: true }]);
  assert.equal(m.toasts.at(-1).body, 'orbchats.doneToast');
  assert.equal(m.toasts.at(-1).action.label, 'orbchats.undoDone');
  assert.equal(m.toasts.at(-1).o.record, false, 'not kept in the bell');
  assert.ok(m.toasts.at(-1).o.ms >= 5000 && m.toasts.at(-1).o.ms <= 15000, 'a few seconds');
  await m.completeChat({ kind: 'conversation', id: 3 });
  assert.equal(m.toasts.at(-1).body, 'orbchats.doneMany{"n":2}');
  await m.toasts.at(-1).action.onClick();
  assert.deepEqual(m.calls.at(-1), ['conversations.update', { id: 3, done: false }], 'the latest one first');
  assert.equal(m.toasts.at(-1).body, 'orbchats.doneToast', 'then the toast offers the one before');
  await m.toasts.at(-1).action.onClick();
  assert.deepEqual(m.calls.at(-1), ['sidebar.complete', { key: 's7', done: false }]);
  const n = m.calls.length;
  await m.undoLast();
  assert.equal(m.calls.length, n, 'nothing left to put back');
});

test('8: a failed completion offers no undo; an old one is not undone', async () => {
  const m = await loadDone();
  m.D.fail = 'boom';
  await m.completeChat({ kind: 'session', id: 1 });
  assert.equal(m.toasts.at(-1).error, 'boom');
  assert.equal(m.toasts.filter((x) => x.action).length, 0);
  m.D.fail = null;
  await m.completeChat({ kind: 'session', id: 2 });
  const undo = m.toasts.at(-1).action.onClick;
  const realNow = Date.now;
  Date.now = () => realNow() + m.UNDO_MS + 1000;
  try { const n = m.calls.length; await undo(); assert.equal(m.calls.length, n); } finally { Date.now = realNow; }
});

test('27: the support agents panel folds to one line, remembers the choice, closes until a new one starts and scrolls', async () => {
  const jsx = ui('components', 'subagents.jsx');
  assert.match(jsx, /const folded = mine\.folded \?\? running === 0;/, 'folded by default once all finished');
  assert.match(jsx, /aria-expanded=\{!folded\}/);
  assert.match(jsx, /choices = new Map\(\)/, 'the choice is kept per chat while the app is open');
  assert.match(jsx, /mine\.hidden && list\.every\(\(b\) => mine\.hidden\.has\(b\.key\)\)\) return null/, 'closed until a subagent that was not there shows up');
  assert.match(jsx, /data-testid="subagent-hide"/);
  assert.match(jsx, /max-h-40[^"]*overflow-y-auto" data-testid="subagent-rows"/);
  assert.match(jsx, /max-h-60 overflow-y-auto" data-testid="subagent-view"/);
  // permission requests are cards of the conversation itself: the panel neither draws nor hides them
  assert.doesNotMatch(jsx, /approval/i);
  assert.match(ui('views', 'session.jsx'), /<SubagentList key=\{s\.id\} /);
  const modos = await locales('modos');
  assert.equal(modos.es['session.subagents.working'], '{n} trabajando');
  assert.match(modos.en['session.subagents.working'], /\{n\}/);
});

test('29: the HTML page folds, is smaller, shares half the height with the support agents, and its choices wait for the turn', async () => {
  const jsx = ui('components', 'html-page.jsx');
  assert.match(jsx, /data-testid="html-fold"/);
  assert.match(jsx, /h-\[30dvh\] max-h-96 min-h-32/);
  assert.doesNotMatch(jsx, /h-\[320px\]/);
  assert.match(jsx, /folded && 'hidden'/, 'folded by CSS: the frame is not unmounted');
  // The list keeps to half of the height only where nothing around it does. Under a chat it sits inside aux-panels, already
  // capped to half: a second half there left the page a quarter of the height, cut in two when folded.
  assert.match(jsx, /capped && 'max-h-1\/2 overflow-y-auto'/);
  assert.doesNotMatch(jsx, /className="[^"]*max-h-1\/2/, 'never capped unconditionally');
  assert.match(ui('views', 'session.jsx'), /<HtmlPages sessionId=\{s\.id\} \/>/, 'not capped again inside aux-panels');
  assert.match(ui('views', 'chat.jsx'), /<HtmlPages sessionIds=\{list\} choices=\{false\} capped \/>/, 'capped where it stands alone');
  const sess = ui('views', 'session.jsx');
  const aux = sess.slice(sess.indexOf('data-testid="aux-panels"'), sess.indexOf('<SideChats'));
  assert.match(sess, /max-h-1\/2[^"]*" data-testid="aux-panels"/);
  assert.match(aux, /<SubagentList[\s\S]*<HtmlPages sessionId=\{s\.id\} \/>/, 'both inside the capped block');
  assert.equal((sess.match(/<HtmlPages /g) ?? []).length, 1);
  const choices = jsx.slice(jsx.indexOf('function Choices'), jsx.indexOf('// Folded or not'));
  assert.match(choices, /x\.status === 'running'/);
  assert.match(choices, /disabled=\{sent !== null \|\| working\}/);
  assert.match(choices, /data-testid="html-choices-wait"/);
  assert.doesNotMatch(choices, /key=\{[^}]*working/, 'the state of the turn never remounts anything');
  const f = await locales('comodidad');
  assert.equal(f.es['htmlpage.choicesWait'], 'Podrás elegir cuando termine');
  assert.ok(f.en['htmlpage.choicesWait']);
  // the engine still refuses an answer while the turn runs
  assert.match(read('src', 'engine', 'api', 'index.mjs'), /if \(sessions\.running\.has\(s\.id\)\) fail\(tr\('msg\.sessions\.stillWorking'\)\)/);
});

test('29c: what a page may do: scripts and inline handlers run; forms, modals, storage and links are closed on purpose; no bridge to Orb', () => {
  const csp = pageCsp(false);
  assert.match(csp, /^sandbox allow-scripts;/);
  assert.match(csp, /script-src 'unsafe-inline'/, 'inline <script> and onclick="" run');
  assert.doesNotMatch(csp, /script-src-attr/);
  assert.match(csp, /form-action 'none'/);
  const jsx = ui('components', 'html-page.jsx');
  assert.match(jsx, /sandbox="allow-scripts"/);
  assert.doesNotMatch(jsx, /allow-same-origin|allow-forms|allow-modals|allow-popups/);
});

test('E: a permission title cut at 4000 ends saying how many characters are missing, in the app language', () => {
  for (const [lang, word] of [['en', /\[(\d+) more characters not shown\]$/], ['es', /\[faltan (\d+) caracteres\]$/]]) {
    const shown = approvalTitle({ tool: 'Bash', command: 'a'.repeat(8000), paths: [], lang });
    assert.ok(shown.length <= 4000, 'never more than the 4000 the chat meta keeps');
    const m = shown.match(word);
    assert.ok(m, shown.slice(-60));
    const head = shown.slice(0, shown.lastIndexOf('\n… ['));
    assert.equal(head.length + Number(m[1]), 8000, 'the count is exactly what was left out');
  }
  const exact = 'b'.repeat(4000);
  assert.equal(approvalTitle({ tool: 'Bash', command: exact, paths: [], lang: 'en' }), exact, 'not cut, nothing added');
  assert.equal(clipCounted('short', 10, 'en'), 'short');
  // a tall menu scrolls inside the window instead of being cut, and a long hint does not squeeze its icon
  const overlay = read('src', 'ui', 'components', 'ui', 'overlay.jsx');
  assert.match(overlay, /max-h-\(--radix-dropdown-menu-content-available-height\) overflow-x-hidden overflow-y-auto/);
  assert.match(overlay, /\[&_svg\]:shrink-0 \[&_svg\]:text-muted-foreground", variant === 'destructive'/);
  // what goes to the phone (the chat meta's detail) is cut the same way, saying how many characters are missing
  assert.match(read('src', 'engine', 'engine.mjs'), /detail: clipCounted\(item\.body\?\.title \?\? '', 4000, ctx\.config\.language\)/);
});
