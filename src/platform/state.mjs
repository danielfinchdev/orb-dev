// Orb's internal state in the settings table of orb.db (not the user's settings: those are orb.json). The keys used
// across modules are named here.

// the folders of other users' projects of 3.7 that stay in the categories, which Orb no longer lists (JSON list of
// folderKey; the 3.8 migration writes it, adding one of them by hand takes it out).
export const IGNORED_PROJECTS = 'projects_ignored';
// the projects the user finished (src/domain/projects/project-close.mjs): their folders stay, Orb no longer lists them.
export const FINISHED_PROJECTS = 'projects_finished';
// the projects being deleted (between the engine's check and the end of the Recycle Bin: project-close.mjs).
export const DELETING_PROJECTS = 'projects_deleting';

// Every key of the settings table the code uses, by exact name or by prefix (the part after it names a task, an
// account or agent, a session, a conversation or a project). A key that is not here is a mistake: test/estado-claves.test.mjs
// reads the sources and fails on one. The table's format does not change: these are the keys already on disk.
export const STATE_KEYS = Object.freeze({
  exact: Object.freeze([
    'active_project', 'paused', 'ciwatch', 'agents_available', 'android_devices', 'backup_daily_day', 'backup_daily_try', 'backup_last',
    'games_suggested', 'models_rev', 'msg_delivered', 'notices_migrated', 'conversations_migrated', 'opti_retired', 'opti_session',
    'opti_pending', 'orchestrator_key_hash', 'orchestrator_pending', 'relink_38', 'remote_keys', 'sidebar_completed', 'sidebar_kept',
    'extension_requests', 'extension_edits', 'connector_rebinds', 'pending_questions', 'projects_ignored', 'projects_finished',
    'projects_deleting', 'migrated_3_8', 'migrated_3_8_at', 'migrated_3_8_notice', 'migrated_3_8_scrubbed', 'migrated_3_8_files',
    'migrated_3_8_config',
    // «Auto» turned on for this install once (src/engine/sessions.mjs › adoptAuto)
    'auto_mode_383',
    // the external MCP server (src/engine/api/mcp-ext.mjs): on/off and its port
    'mcpext_enabled', 'mcpext_port',
    // what the last look for newer agent programs found (src/engine/usage/versions.mjs)
    'agent_updates',
    // when Orb last looked for them on its own and what it tried to install (src/engine/usage/auto-update.mjs)
    'agent_auto_update',
    // assistant notices sent in the last hour (src/domain/notes/assistant-notify.mjs)
    'assistant_notify_log',
    // the optional Orb account's provider (src/domain/account/config.mjs)
    'account.issuer', 'account.clientId',
  ]),
  prefixes: Object.freeze({
    // a device's (the morning summary card shown today)
    'digest_shown:': 'device',
    // a task's (by its id)
    'accepted:': 'task', 'auto_retry:': 'task', 'budget_ok:': 'task', 'checkpoint:': 'task', 'followup:': 'task', 'integrate:': 'task',
    'integrate_error:': 'task', 'integrate_error_at:': 'task', 'isolated:': 'task', 'join_task:': 'task', 'joinpartial:': 'task', 'engine_task:': 'task', 'leftovers_pending:': 'task',
    'orphan_copy:': 'task', 'copycwd:': 'task', 'copybase:': 'task', 'pause_offer:': 'task', 'progress:': 'task', 'quiet_notice:': 'task', 'readonly_bitacora:': 'task',
    'resumed_run:': 'task', 'start_now:': 'task', 'review:': 'task', 'unblock_asked:': 'task', 'undone:': 'task', 'wait_notice:': 'task', 'verdict_held:': 'task',
    // a schedule's (the last reason it failed to start, told once)
    'schedule_failed:': 'schedule',
    // an account's or an agent's
    'cooldown:': 'account', 'cooldown_at:': 'account', 'cooldown_reason:': 'account', 'models:': 'account', 'models_at:': 'account',
    'models_try:': 'account', 'model_limit:': 'account', 'model_limit_at:': 'account', 'plan:': 'account', 'plan_try:': 'account',
    'rate:': 'account', 'rates:': 'account',
    // a session's (a direct conversation with an agent or a task's run)
    'fork_pending:': 'session', 'pending_account:': 'session', 'account_problem:': 'session', 'fork_summary:': 'session', 'handoff_summary:': 'session', 'grant_prev:': 'session', 'goal:': 'session', 'debug:': 'session',
    // a conversation's with the assistant
    'pending_questions:': 'conversation', 'report_queue:': 'conversation', 'inbox_since:': 'conversation', 'assistant_cwd:': 'conversation', 'brake_told:': 'conversation', 'pending_brain:': 'conversation',
    // a project's
    'actions:': 'project', 'wb_seen:': 'project', 'pr_review:': 'project',
    // a project's settings for its isolated copies and the commands the owner approved for them (src/engine/copy-ready.mjs)
    'projcopy:': 'project', 'projcopyok:': 'project',
    // the WSL distro a project's agent runs in (src/engine/wsl-setting.mjs)
    'projwsl:': 'project',
    // a comparison of agents: the group (by its first task's id), the group an attempt belongs to, and the one a judge task belongs to (src/domain/tasks/compare.mjs)
    'compare:': 'task', 'compareOf:': 'task', 'compareJudge:': 'task',
    // a copy already made ready (by a hash of its folder), with the files copied into it
    'copyready:': 'session',
    // a chat's own worktree (src/engine/chat-worktrees.mjs, by session id)
    // the client outside Orb that started a chat (src/engine/host/mcp-external-bridge.mjs; dropped with the chat)
    'mcpext_chat:': 'session',
    'chatwt:': 'session', 'files_note:': 'session', 'chatmoves:': 'session', 'chatcp:': 'session', 'chatres:': 'session', 'chatcopy_next:': 'session', 'folder_note:': 'session', 'chatresume:': 'session',
    // an HTML page a chat shows (src/engine/host/html-pages.mjs, by page id; the value names its session and goes with it)
    'htmlpage:': 'session',
    // older versions' (deleted when the engine starts or by the 3.8 migration)
    'orchestrator_conv:': 'legacy', 'agent_id:': 'legacy', 'secret:': 'legacy',
  }),
});
export const isStateKey = (key) => STATE_KEYS.exact.includes(key) || Object.keys(STATE_KEYS.prefixes).some((p) => String(key).startsWith(p));
