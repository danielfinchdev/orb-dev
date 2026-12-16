// SQLite database of one assistant folder: board (projects, tasks, events, messages), the assistant's chat and the live
// sessions (direct conversations and task runs) with their items.
import fs from 'node:fs';
import path from 'node:path';
import { ctx, tr } from '../../platform/context.mjs';
import { titleFrom } from '../../shared/titles.mjs';
import { migrateTo38 } from './legacy/migrate-38.mjs';
import { brainAccount, configuredAccount } from '../usage/accounts.mjs';

// node:sqlite may print an ExperimentalWarning; it would pollute the MCP stdout/stderr and the logs.
const emitWarning = process.emitWarning;
process.emitWarning = (warning, ...rest) => {
  if (/sqlite/i.test(String(warning?.message ?? warning))) return;
  return emitWarning.call(process, warning, ...rest);
};
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  name TEXT PRIMARY KEY COLLATE NOCASE,
  path TEXT NOT NULL,
  notes TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  agent TEXT NOT NULL DEFAULT 'any',
  model TEXT,
  reasoning TEXT CHECK (reasoning IN ('low', 'medium', 'high', 'xhigh')),
  fast INTEGER CHECK (fast IN (0, 1)),
  launch TEXT NOT NULL DEFAULT 'auto',
  priority INTEGER NOT NULL DEFAULT 2,
  depends_on TEXT NOT NULL DEFAULT '[]',
  sensitivity TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL,
  approved_by TEXT,
  approval_hash TEXT,
  approval_sig TEXT,
  created_by TEXT NOT NULL,
  assigned_to TEXT,
  branch TEXT,
  workdir TEXT,
  project_path TEXT,
  mode TEXT NOT NULL DEFAULT 'carpeta',
  readonly INTEGER NOT NULL DEFAULT 0,
  pid INTEGER,
  session_id TEXT,
  account TEXT,
  run_account TEXT,
  result TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER,
  actor TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT DEFAULT '',
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_agent TEXT NOT NULL,
  to_agent TEXT NOT NULL,
  task_id INTEGER,
  body TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS message_reads (
  message_id INTEGER NOT NULL,
  agent TEXT NOT NULL,
  PRIMARY KEY (message_id, agent)
);
CREATE TABLE IF NOT EXISTS chat (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role TEXT NOT NULL,
  body TEXT NOT NULL,
  meta TEXT,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('chat', 'task')),
  agent TEXT NOT NULL,
  model TEXT,
  reasoning TEXT,
  permission TEXT NOT NULL DEFAULT 'editar',
  project TEXT,
  cwd TEXT NOT NULL,
  task_id INTEGER,
  account TEXT,
  title TEXT NOT NULL,
  cli_session TEXT,
  status TEXT NOT NULL DEFAULT 'idle',
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS session_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_seen TEXT
);
-- 3.8.8: the last notices sent to the linked phones, so a phone can ask for the ones it missed (src/domain/notes/recent.mjs).
-- Only what was delivered (text as shown, destination); never an action token.
CREATE TABLE IF NOT EXISTS mobile_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  key TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0,
  route TEXT,
  target TEXT,
  line INTEGER,
  conversation_id INTEGER
);
CREATE INDEX IF NOT EXISTS mobile_notes_at ON mobile_notes (at);
-- 2.3: messages waiting for a running turn (sent in order when it ends, or steered into it).
CREATE TABLE IF NOT EXISTS session_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  text TEXT NOT NULL,
  images TEXT NOT NULL DEFAULT '[]',
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
-- 2.3: scheduled tasks ("cada lunes a las 9 revisa las dependencias").
CREATE TABLE IF NOT EXISTS schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  agent TEXT NOT NULL DEFAULT 'any',
  model TEXT,
  readonly INTEGER NOT NULL DEFAULT 0,
  every TEXT NOT NULL,
  at_time TEXT,
  weekdays TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  approved INTEGER NOT NULL DEFAULT 0,
  next_run TEXT,
  last_run TEXT,
  last_task INTEGER,
  created_at TEXT NOT NULL
);
-- 3.2: each conversation with the assistant is its own (title, project, brain, its agent's conversation id and context),
-- listed in the sidebar and continued later. The chat lines and the tasks it asked for point to it (conversation_id).
CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  titled INTEGER NOT NULL DEFAULT 0,
  project TEXT,
  agent TEXT NOT NULL DEFAULT 'claude',
  account TEXT,
  model TEXT,
  reasoning TEXT NOT NULL DEFAULT 'medium',
  session_id TEXT,
  turns INTEGER NOT NULL DEFAULT 0,
  context TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  done_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- 3.6: what each turn spent (person_id and bot_id: 3.6-3.7 rows only, never written since 3.8; dropped in 3.9).
CREATE TABLE IF NOT EXISTS usage_ledger (
  id INTEGER PRIMARY KEY,
  at TEXT,
  day TEXT,
  person_id TEXT,
  account_id TEXT,
  bot_id INTEGER,
  conversation_id INTEGER,
  session_id TEXT,
  task_id INTEGER,
  turns INTEGER,
  tokens_in INTEGER,
  tokens_out INTEGER,
  usd REAL
);
CREATE INDEX IF NOT EXISTS usage_day ON usage_ledger (day, account_id, person_id, bot_id);
-- 3.6 (messaging lists): the marks on a chat of the lists (a conversation with Orbe or a direct one): pinned and its
-- order, the section it is in (kept while pinned: unpinning puts it back), muted, and the last chat line read (0: none
-- yet, the starting point in settings «inbox_since:<key>» counts instead). person_id: the key of the lists' owner
-- (src/domain/conversations/inbox.mjs › ME since 3.8; a person's id in 3.6-3.7, which the 3.8 migration rewrites).
CREATE TABLE IF NOT EXISTS inbox_items (
  person_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('bot', 'group', 'conversation', 'session')),
  item_id TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  pin_order INTEGER,
  section_id INTEGER,
  muted INTEGER NOT NULL DEFAULT 0,
  last_read INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (person_id, kind, item_id)
);
-- The sections made in each zone's list («Casa», «Trabajo»…).
CREATE TABLE IF NOT EXISTS inbox_sections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id TEXT NOT NULL,
  zone TEXT NOT NULL CHECK (zone IN ('bots', 'orb')),
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS inbox_sections_person ON inbox_sections (person_id, zone, position);
CREATE INDEX IF NOT EXISTS conversations_updated ON conversations (status, updated_at);
CREATE INDEX IF NOT EXISTS session_queue_session ON session_queue (session_id, position, id);
CREATE INDEX IF NOT EXISTS events_task ON events (task_id, id);
CREATE INDEX IF NOT EXISTS events_kind_at ON events (kind, at);
CREATE INDEX IF NOT EXISTS messages_to ON messages (to_agent, id);
CREATE INDEX IF NOT EXISTS tasks_status ON tasks (status, id);
CREATE INDEX IF NOT EXISTS session_items_session ON session_items (session_id, id);
CREATE INDEX IF NOT EXISTS sessions_updated ON sessions (archived, updated_at);
`;

export const REASONING = ['low', 'medium', 'high', 'xhigh'];

export function taskOptions({ reasoning, fast } = {}) {
  reasoning = reasoning ?? ctx.config?.orchestrator?.defaultTaskReasoning ?? 'medium';
  fast = fast ?? false;
  if (!REASONING.includes(reasoning)) throw new Error(tr('sys.db.badReasoning'));
  if (typeof fast !== 'boolean') throw new Error(tr('sys.db.badFast'));
  return { reasoning, fast };
}

// The user's model policy (config.policy). Returns { approval: true } when the task must wait for the user's approval.
export function checkPolicy({ model, reasoning, fast }) {
  const policy = ctx.config?.policy ?? {};
  if (fast && policy.fast === false) throw new Error(tr('msg.db.fastOff'));
  if (model && (policy.banned ?? []).includes(model)) throw new Error(tr('msg.db.modelBanned', { model }));
  if (policy.reasoning && !policy.reasoning.includes(reasoning)) throw new Error(tr('msg.db.reasoningNotAllowed', { reasoning, allowed: policy.reasoning.join(', ') }));
  return { approval: (reasoning === 'high' || reasoning === 'xhigh') && policy.highNeedsApproval !== false };
}

export function openDb(filename = ctx.paths?.db) {
  if (!filename) throw new Error(tr('sys.db.noHome'));
  if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  // The wait first: switching to WAL needs the database, and another process (a migration) may hold it for a moment.
  db.exec('PRAGMA busy_timeout = 8000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  migrate(db);
  // this home's database of 3.5–3.7 is archived and tidied once (after the older migrations above).
  if (filename !== ':memory:' && ctx.paths?.db && path.resolve(filename) === path.resolve(ctx.paths.db)) migrateTo38(db);
  return db;
}

// Columns added after a database was created (each one only if it is missing).
// tasks.account: account chosen on purpose for the task (optional); tasks.run_account: account it last ran on.
// sessions.context (how full the context is, JSON), sessions.settled (done, moved down in the menu), sessions.parent_id
// (forked from), tasks.parent_id (subtask of), tasks.limited_until (waiting for the usage limit to reset), tasks.review_of
// (a Task Review of that task), tasks.schedule_id (created by a schedule).
const ADDED = [['tasks', 'account', 'TEXT'], ['tasks', 'run_account', 'TEXT'], ['sessions', 'account', 'TEXT'], ['chat', 'meta', 'TEXT'],
  ['sessions', 'context', 'TEXT'], ['sessions', 'settled', 'INTEGER NOT NULL DEFAULT 0'], ['sessions', 'parent_id', 'TEXT'],
  ['tasks', 'parent_id', 'INTEGER'], ['tasks', 'limited_until', 'TEXT'], ['tasks', 'review_of', 'INTEGER'], ['tasks', 'schedule_id', 'INTEGER'],
  // how hard the task is (simple / normal / complejo), for Orb to choose its model and reasoning.
  ['tasks', 'level', 'TEXT'],
  // tokens an agent read from its cache in a turn (usage_ledger), apart from the ones it paid for.
  ['usage_ledger', 'tokens_cache', 'INTEGER'],
  // the running cost total Claude reported in a turn and the Claude session it belongs to: `usd` of such a row is only what
  // that turn added (src/domain/usage/budget.mjs › recordSpend). Rows without it hold the raw running total (usage_spend).
  ['usage_ledger', 'cost_total', 'REAL'], ['usage_ledger', 'cost_scope', 'TEXT'],
  // the task's permission level («auto» or «preguntar»; null = the global one) and what the user's own message asked
  // for (JSON list: ["publish"]), src/domain/tasks/board.mjs › createTask.
  ['tasks', 'autonomy', 'TEXT'], ['tasks', 'user_asked', 'TEXT'],
  // 1 when the task's creator tagged it «publish» itself (not the keyword net): only then may an approval grant a push.
  ['tasks', 'publish_tagged', 'INTEGER'],
  // the multiplatform group a project belongs to (tienda-android and tienda-ios share «tienda»).
  ['projects', 'grupo', 'TEXT'],
  // the token that proves Orb made the folder (its twin is the .orb-creada file: src/domain/projects/created-marks.mjs).
  ['projects', 'created_by_orb', 'TEXT'],
  // «Usar mi móvil Android», given to a chat with the master password (src/engine/security/grants.mjs).
  ['sessions', 'android', 'INTEGER NOT NULL DEFAULT 0'],
  // when a chat was sent to the trash (null = not in it); nothing moves, the visible lists just skip it (src/engine/api/trash.mjs).
  ['conversations', 'trashed_at', 'TEXT'], ['sessions', 'trashed_at', 'TEXT'],
  // each phone has its own key (end-to-end encryption), the way it was paired and its notifications.
  ['devices', 'public_key', 'TEXT'], ['devices', 'route', 'TEXT'], ['devices', 'push', 'TEXT'],
  // Magic Link: what was linked (phone or browser), its last address and what it told about itself (version).
  ['devices', 'kind', 'TEXT'], ['devices', 'ip', 'TEXT'], ['devices', 'meta', 'TEXT'],
  // the conversation a chat line belongs to and the one that asked for a task.
  ['chat', 'conversation_id', 'INTEGER'], ['tasks', 'conversation_id', 'INTEGER'],
  // 3.5–3.7: a bot's own conversation (bot_id) and a group's (group_id). 3.8 has none (the 3.8 migration archives them);
  // the conversations are still read with «bot_id IS NULL AND group_id IS NULL» until 3.9 drops the columns.
  ['conversations', 'bot_id', 'INTEGER'], ['conversations', 'group_id', 'INTEGER'],
  // the direct conversation (session) that claimed a manual task: only that one may work on it.
  ['tasks', 'claimed_session', 'TEXT'],
  // the direct conversation (session) whose agent created the task (orb_create_task); older tasks have none.
  ['tasks', 'origin_session', 'TEXT'],
  // the task a worker's message comes from (task_id is then the task it is for: its own, or a sibling's).
  ['messages', 'from_task', 'INTEGER'],
  // a chat snoozed until then (hidden from the list; the scheduler brings it back).
  ['inbox_items', 'snoozed_until', 'TEXT'],
  // a chat the user marked as unread by hand (it counts as one unread line until it is read again).
  ['inbox_items', 'marked_unread', 'INTEGER NOT NULL DEFAULT 0'],
  // a mute that ends at that time (ISO); none = muted until the user lifts it.
  ['inbox_items', 'muted_until', 'TEXT'],
  // a schedule whose runs all go to one chat (made on its first run, or the one that asked for it).
  ['schedules', 'same_chat', 'INTEGER NOT NULL DEFAULT 0'], ['schedules', 'conversation_id', 'INTEGER'],
  // a schedule's own zone (IANA; none = Orb's), the day of the month of «monthly», the permission level its runs take
  // (none = Ajustes') and whether the phone is told when a run ends (on, as it always was).
  ['schedules', 'tz', 'TEXT'], ['schedules', 'month_day', 'INTEGER'], ['schedules', 'autonomy', 'TEXT'], ['schedules', 'notify_mobile', 'INTEGER NOT NULL DEFAULT 1'], ['schedules', 'publish', 'INTEGER NOT NULL DEFAULT 0'],
  // The person's own notes on a chat (shown in its info panel) and the chat lines they pinned (when, null = not pinned).
  ['conversations', 'notes', 'TEXT'], ['chat', 'pinned_at', 'TEXT'],
  // 1 = the chat only ever uses its `account` (fixed); 0 = automatic: `account` is the one in use now and may change to
  // another of the same agent between turns (src/domain/usage/budget.mjs › resolveAccount).
  ['conversations', 'account_fixed', 'INTEGER NOT NULL DEFAULT 0'], ['sessions', 'account_fixed', 'INTEGER NOT NULL DEFAULT 0'],
  // a queued message that did not come from the owner's own words (an external client): sent later with asked: [].
  ['session_queue', 'external', 'INTEGER NOT NULL DEFAULT 0']];
// (3.6-3.7's person_id columns and chat.uid are no longer added: only a 3.7 database has them, emptied by the 3.8
// migration (src/domain/data/legacy/migrate-38.mjs) and dropped in 3.9.)
export function migrate(db) {
  // whether a direct conversation already has its title (Orb names a new one from its first message); the ones made
  // before keep theirs.
  // two processes may open a new or older database at the same moment (the engine and a bot's MCP server): the
  // other one adding the column first is not an error.
  const addColumn = (sql) => { try { db.exec(sql); return true; } catch (error) { if (/duplicate column name/i.test(String(error?.message))) return false; throw error; } };
  if (!db.prepare('PRAGMA table_info(sessions)').all().some((c) => c.name === 'titled')) {
    if (addColumn('ALTER TABLE sessions ADD COLUMN titled INTEGER NOT NULL DEFAULT 0')) db.exec('UPDATE sessions SET titled = 1');
  }
  // A chat without a project used to be read-only: it keeps exactly that (as «plan») now that it has the same modes as the
  // rest, so nothing it had is widened.
  const noProjectLeer = "kind = 'chat' AND permission = 'leer' AND (project IS NULL OR project = '')";
  if (db.prepare(`SELECT 1 FROM sessions WHERE ${noProjectLeer} LIMIT 1`).get()) db.exec(`UPDATE sessions SET permission = 'plan' WHERE ${noProjectLeer}`);
  for (const [table, column, type] of ADDED) {
    const has = db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
    if (!has && addColumn(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`) && column === 'account_fixed') {
      // Chats made before: one on another account than the agent's main one chose it on purpose (fixed); the rest follow
      // the automatic choice (with a single account it is the same thing). Only when the column is born, so a later
      // choice of «automática» on a non-main account is never undone.
      db.exec(`UPDATE ${table} SET account_fixed = 1 WHERE account IS NOT NULL AND account != agent`);
    }
  }
  // What each ledger row spent. Rows from before `cost_total` existed hold Claude's running total, not the turn's cost, so
  // here they are turned into differences per chat or session (a total that drops starts over); newer rows are as stored.
  db.exec(`CREATE VIEW IF NOT EXISTS usage_spend AS
    SELECT id, at, day, account_id, conversation_id, session_id, task_id, turns, tokens_in, tokens_out, tokens_cache,
      CASE WHEN raw = 0 OR prev IS NULL THEN usd WHEN usd >= prev THEN usd - prev ELSE usd END AS usd
    FROM (SELECT l.*, (cost_total IS NULL AND usd IS NOT NULL AND COALESCE(session_id, conversation_id) IS NOT NULL) AS raw,
        LAG(usd, 1, 0) OVER (PARTITION BY (cost_total IS NULL AND usd IS NOT NULL AND COALESCE(session_id, conversation_id) IS NOT NULL),
          COALESCE(session_id, 'c' || conversation_id) ORDER BY at, id) AS prev FROM usage_ledger l)`);
  // indexes for lookups that run on every refresh of an open task or at start (on columns that may have just been
  // added above, so not in SCHEMA).
  db.exec(`CREATE INDEX IF NOT EXISTS messages_task ON messages (task_id, id);
    CREATE INDEX IF NOT EXISTS tasks_parent ON tasks (parent_id);
    CREATE INDEX IF NOT EXISTS tasks_review ON tasks (review_of);
    CREATE INDEX IF NOT EXISTS session_items_approval ON session_items (id) WHERE kind = 'approval';
    CREATE INDEX IF NOT EXISTS chat_conversation ON chat (conversation_id, id);
    CREATE INDEX IF NOT EXISTS tasks_conversation ON tasks (conversation_id);
    -- 3.8.1: the assistant's questions that wait for the user (the chat list asks on every refresh; without it, the whole
    -- chat table was read each time).
    CREATE INDEX IF NOT EXISTS chat_questions ON chat (conversation_id) WHERE meta LIKE '%"kind":"question"%';`);
  // the direct conversations with an agent get marks too (pinned, muted): an inbox_items made before that only took
  // bots, groups and conversations is rebuilt with the wider check (same rows).
  // Inside a write lock and checked again there: the engine and the MCP servers may open the database at the same moment.
  const inboxSql = () => db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'inbox_items'").get()?.sql;
  if (inboxSql() && !inboxSql().includes("'session'")) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const sql = inboxSql();
      if (sql && !sql.includes("'session'")) {
        db.exec(`ALTER TABLE inbox_items RENAME TO inbox_items_old;
          ${sql.replace("'conversation')", "'conversation', 'session')")};
          INSERT INTO inbox_items SELECT * FROM inbox_items_old; DROP TABLE inbox_items_old;`);
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  migrateConversations(db);
  // the notices saved as grey system lines before 2.7 (working folder, mode, brain, new conversation…) become
  // notices too, so the old ones leave the chat like the new ones. Only system lines with those exact openings. Once
  // per database (no grey line of those is written any more), not at every start of the engine and of each MCP server.
  if (db.prepare("SELECT value FROM settings WHERE key = 'notices_migrated'").get()) return;
  const where = OLD_NOTICES.map(() => 'body LIKE ?').join(' OR ');
  db.prepare(`UPDATE chat SET role = 'notice' WHERE role = 'system' AND (${where})`).run(...OLD_NOTICES);
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('notices_migrated', '1')").run();
}
// the chat before 3.2 was one long line cut by «Nueva conversación» notices. Once per database, each piece with
// something the user wrote becomes a conversation of its own (the pieces without, such as the lines of a task that ended
// later, join the one before); the tasks the assistant created go with the conversation they were asked in, and the
// assistant's live conversation continues in the last one. Nothing is deleted.
function migrateConversations(db) {
  const get = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
  if (get('conversations_migrated')) return;
  // Inside one write lock, looked at again: the engine and the MCP servers open the database at the same time.
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!get('conversations_migrated')) splitChat(db, get);
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('conversations_migrated', '1')").run();
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
function splitChat(db, get) {
  const rows = db.prepare('SELECT id, role, body, meta, at FROM chat WHERE conversation_id IS NULL ORDER BY id').all();
  const pieces = []; let current = null;
  for (const r of rows) {
    if ((r.role === 'notice' || r.role === 'system') && /^(Nueva conversación|New conversation)/.test(r.body)) { current = null; continue; }
    if (r.role === 'notice') continue;
    if (!current) { current = { lines: [] }; pieces.push(current); }
    current.lines.push(r);
  }
  // A piece without a message of the user joins the one before it (or the next one, at the start).
  const kept = [];
  for (const p of pieces) {
    if (p.lines.some((l) => l.role === 'usuario')) kept.push(p);
    else if (kept.length) kept.at(-1).lines.push(...p.lines);
    else p.orphan = true;
  }
  const firstOrphans = pieces.filter((p) => p.orphan).flatMap((p) => p.lines);
  if (kept.length && firstOrphans.length) kept[0].lines.unshift(...firstOrphans);
  const active = get('active_project') || null;
  kept.forEach((p, i) => {
    const last = i === kept.length - 1;
    const from = p.lines[0].at; const to = kept[i + 1]?.lines[0]?.at ?? '9999';
    const tasks = db.prepare("SELECT id, project FROM tasks WHERE created_by = 'orb' AND conversation_id IS NULL AND created_at >= ? AND created_at < ?").all(from, to);
    const counts = {}; for (const t of tasks) counts[t.project] = (counts[t.project] ?? 0) + 1;
    const project = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? (last ? active : null);
    const first = p.lines.find((l) => l.role === 'usuario');
    const title = titleFrom(first.body) || 'Conversación';
    const at = p.lines.at(-1).at;
    // With the brain configured then (its account and model: the live conversation of the last one continues there).
    const o = ctx.config?.orchestrator ?? {};
    const brain = brainAccount(configuredAccount(o, o.agent || 'claude'), o.agent || 'claude');
    const { lastInsertRowid } = db.prepare(`INSERT INTO conversations (title, titled, project, agent, account, account_fixed, model, reasoning, status, done_at, created_at, updated_at, session_id, turns)
      VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(title, project, o.agent || 'claude', brain.account, brain.account_fixed, o.model || null, o.reasoning || 'medium', last ? 'open' : 'done', last ? null : at, from, at,
      last ? (get('orchestrator_session') || null) : null, last ? Number(get('orchestrator_turns') ?? 0) : 0);
    const id = Number(lastInsertRowid);
    const ids = p.lines.map((l) => l.id);
    for (let k = 0; k < ids.length; k += 400) { const part = ids.slice(k, k + 400); db.prepare(`UPDATE chat SET conversation_id = ? WHERE id IN (${part.map(() => '?').join(',')})`).run(id, ...part); }
    for (const t of tasks) db.prepare('UPDATE tasks SET conversation_id = ? WHERE id = ?').run(id, t.id);
  });
}

const OLD_NOTICES = ['Carpeta de trabajo:%', '📁 Carpeta de trabajo:%', 'Working folder:%', '📁 Working folder:%',
  'Modo orquestador:%', 'Modo libre:%', 'Orchestrator mode:%', 'Free mode:%', 'Modelo del asistente:%', 'Assistant model:%',
  '% usará % con razonamiento %', '% will use % reasoning.', 'Nueva conversación.%', 'New conversation.%', 'Detenido.', 'Stopped.',
  'La conversación se ha reiniciado%', 'The conversation has been restarted%', 'Nuevo dispositivo vinculado:%', 'New device paired:%',
  'Tarea programada «%', 'Scheduled task “%', 'Task Review: %', 'Se ha restablecido el cupo.%', 'The usage limit has been reset.%',
  '👍 Aceptad%', '👍 Accepted%', 'El modo libre requiere un proyecto.%', 'Free mode requires a project.%'];
