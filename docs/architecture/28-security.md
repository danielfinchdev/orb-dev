# 28. Security

Part of [How Orb works](../ARCHITECTURE.md).

- **Window:** `sandbox` and context isolation, CSP without `eval`, Markdown is rendered without HTML and every call is
  checked by the app (Rust) and the engine.
- **Approval key:** encrypted by Windows (DPAPI). The engine receives it only in memory and the MCP never has it.
- **Agent identity (`src/domain/security/agent-auth.mjs`):** who an agent's MCP process is lives only in the engine's
  memory, never in the database or a file an agent could write. `mcpServersFor` (`sessions.mjs`) gives every MCP
  server of an agent process a ticket (random, new for every process) and the engine's local pipe (`ORB_AUTH_PIPE`).
  The server trades the ticket for its grant when it starts (`src/mcp/auth-client.mjs`): who it is (agent, task,
  conversation, or the coordinator of one conversation), the assistant folder and the browser's key; it asks the engine
  again on every call. The ticket is bound to the connection that holds it (a second one waits up to 3 s for the first to
  close), so the copy in the agent's environment is worth nothing while the server runs. A ticket is traded once: the
  server acks the grant, and from then on only the reconnect secret that came with it (kept in the server's memory)
  trades it again, so a ticket set free by a dead server is no use to whoever copied it. Cursor, which starts its servers
  again every turn, gets new reusable tickets every turn (`mcpServersOf`, `mcpServersEachTurn`), released when the turn
  ends. A slow hello is retried and a check the engine does not answer in time is a retryable «busy» error, never «not
  signed»; connections that never say hello are closed after 10 s. Tickets end with their agent's process (also when it
  dies mid-turn), with `Sessions.closeLive` / `Lane.closeLive`, with the conversation and with the engine: nothing of an
  earlier run is valid (the hashes 3.8 kept in `settings` are deleted at start). There is no coordinator without a
  conversation.
- **Secrets an agent asks for (`src/engine/security/agent-secrets.mjs`, `agent-command.mjs`):** the agent never gets the
  value or anything that opens it. `orb_request_secret` names the secret, the reason and the one command that needs it (a
  program and a list of arguments, an environment variable or stdin, optionally a folder of the chat and a time limit).
  A private card in the chat on this PC only shows that command, the program found for it and the folder (`secrets.pending`
  / `secrets.answer` / `secrets.decline` are `pc` methods; the `secret:request` event is not one a phone gets; the chat
  only says which name was asked for). After the user's yes the **engine** runs it: no shell, a clean environment, 5 minutes
  by default (10 at most), a bounded output in which the value is hidden as written, as base64 / base64url (at any offset),
  hex, URL-encoded, JSON and UTF-16LE, also across chunks. The guard judges the command like any other of that chat, when
  it is asked for and again before it runs: a refusal stops it, a question is shown on the card, a read-only chat cannot
  run any, and the folder must resolve inside the chat's folder. Locking Orb, changing the password, stopping or closing
  the chat and stopping the engine cancel what waits and kill what runs. The value goes to no chat, log, database or
  phone. The card says that Orb never asks for the master password there, and the engine refuses a value that is the
  master password (`Master.isPassword`: no try counted, nothing kept, only while the data key is open).
- **Saved agent secrets (`src-tauri/vault/src/vault/agent.rs`):** `agent/<NAME>` entries open with the master password only.
  The rest of the vault also opens with this PC's DPAPI-protected key, which any program of the same Windows user can
  undo, so each value is sealed again under `K_a = HKDF(password KEK, "orb-agent-secrets:v1" + key id)`, with the name in
  the additional data. `K_a` is bound to the one-use token made right after the password check and is spent by that one
  save or use; the generic `get` / `set` / `ids` refuse or hide these entries. Windows Hello, a phone's approval and the
  recovery code do not open them. A password change (or a new data key made with the password) seals them again, with
  the old box kept beside the new one (`prev`) only until the new `maestra.json` is written: a crash before that loses
  nothing, and after a successful change the old password opens none of them (if the app stops between that write and
  the removal of `prev`, the next right password removes it). A new
  password made without the old one (forgotten, rebuilt with the phone, reset) drops them and Orb names them. Plain
  entries of earlier versions are sealed at the next right password and are never served as they were. Without a master
  password nothing is saved.
- **What this does not cover:** the command is the agent's choice and it receives the value. The user approves the line
  on the card, but the agent may have written, or may change between the approval and the run, the scripts that line
  starts (`package.json` scripts, a project's build files, hooks, a program it put on the PATH), and a command can send
  the value anywhere or print it transformed in a way no masking recognises. Backups and copies made by earlier versions
  still hold saved values that this PC's key opens. A program of the same user that can read Orb's memory, or that
  replaces `maestra.json` and waits for the user to type the password into it, is outside this protection.
- **The user's connectors:** an agent gets `src/mcp/launch.mjs` and a ticket instead of the connector; the
  launcher gets the real command, arguments and keys from the engine and starts it (and stops its whole tree when the
  ticket is taken back). On Windows (`src/platform/proc-win.mjs`) an npm shim (`npx.cmd`, a global package's cmd-shim) runs
  as its script with node and an `.exe` directly, so arguments such as `C:\dir\`, `%VAR%` or quotes arrive intact; any
  other batch file goes through cmd.exe with MSVCRT and double cmd escaping. A program is looked up only in the PATH
  (never the current folder, the project): not found is an error. Connector names that would share an environment
  variable (`git-hub` / `git_hub`, case) are refused. So no connector key is on a command line, in the agent's environment (its shell) or in a session
  log. What is in an agent's environment (tickets, the pipe) is handed by name: Claude's `--mcp-config` names
  `${VAR}` (`mcpEnvByRef` in `common.mjs`), Cursor's `.cursor/mcp.json` `${env:VAR}`, Codex `env_vars` with a name per
  server (`mcpSecrets` in `codex.mjs`, and `shell_environment_policy.exclude=["ORB_*"]` keeps them out of its commands),
  and the ACP agents get them over stdin (`session/new`), with every value hidden in `registro.jsonl`
  (`hidingEnvValues` in `live.mjs`). Residual: an agent that kills its own launcher can redeem that ticket from its shell and read
  that connector's keys (the connector is one the user enabled for that agent). In coordinator mode Codex uses
  `untrusted` + `read-only`, so every command goes through the guard, which denies it in `leer`.
- **Codex asks before every command (`codex-gate.mjs`, `codex-hook.mjs`):** an `allow` rule in the user's
  `$CODEX_HOME/rules` runs a command with no approval request and outside the sandbox, and `view_image` never asks.
  Each live session adds a `PreToolUse` hook through `-c` (nothing written to disk), trusted by its hash in that
  thread's config only. It talks to the engine over a per-session pipe whose answers the engine signs with a per-session
  Ed25519 key (the command line carries the public half only): the hook denies anything unsigned, signed for another
  question, or a command without the no-op. Through that pipe it puts a no-op in front of each command so no
  rule matches and Codex asks as `untrusted` says (Orb removes it before judging or showing the command), and asks the
  guard before `view_image`. TTY sessions are off (`features.unified_exec_tty=false`): input typed into one is never
  asked about. The hook denies on any error of its own; Codex goes ahead if the hook cannot run or times out, so Orb
  then stops the turn, and warns in the chat if the hook cannot be trusted. Residual: Codex versions or managed
  settings without hooks, and tools outside the matcher (image generation's referenced files, the user's MCP tools).
- **Pending assistant notices:** `orchestrator_pending` stores the engine notices not yet answered
  (`keep`/`resume` in `orchestrator.mjs`); when the app closes, the one in progress is repeated when it is reopened, and
  "New chat" does not discard them.
- **Worker identity:** the MCP takes agent, task and conversation from its grant (above), never from `ORB_AGENT` or
  `ORB_TASK_ID`: an agent that starts the MCP on its own cannot impersonate another or close someone else's task
  (`identity()` in `src/mcp/server.mjs`). An unsigned process gets every tool refused, and a signed one acts only on
  its own conversation or task (section 34). The grant also names the conversation (session) it runs in, so two direct
  conversations of one agent are two identities. Workers of one conversation may message each other's tasks by number;
  read marks are per task (`claude#3`).
- **Agents:** clean environment (without the app's secret variables), permission guard, internal data off limits and
  warnings for pushes or mass deletions.
- **Orb's data folder (`isOrbData` in `guard.mjs`):** matched by RESOLVED path (against the agent's folder, any case
  or separator, symlinks followed), not by names: a project may have its own `orb.db` or talk about `ORB_HOME`. Denied,
  also in «total» (3.8.2: it asked before). Isolated copies (`core/copias/aisladas`) and the tools (`core/herramientas`)
  stay open; the logs moved into core (`core/bitacora`) are open to reading tools only (the user's rules for
  agents may point there; they are written through Orb's own tools, and a write or a command there is denied with a
  reason that names `orb_write_log`). 3.8.1: the skills (`core/skills`) are open to reading tools too; a command that
  only runs one of their scripts asks (anything else there is denied), and `core/preparacion` (what an agent makes for
  the user to turn on) is open like the isolated copies (section 25). A path is resolved to where it really is, also for
  a file not made yet (its nearest existing parent, and a link whose target is missing, are followed), so a junction
  made earlier cannot send a write into core; and a command that makes a link (`mklink`, `New-Item -ItemType
  Junction|SymbolicLink|HardLink`, `fsutil hardlink|reparsepoint`, `ln`, .NET `CreateSymbolicLink`, Node
  `fs.symlink`/`fs.link`, Python `os.symlink`/`os.link`…) that names core, runs inside it or points into it is denied.
  The `cd`s of a compound command are followed (`workDirs`: `cd`, `chdir`, `pushd`/`popd`, `Set-Location`/`sl`,
  `Push-Location`/`Pop-Location`, `cd..`, `cd /d`, through `;`, `&&`, `||`, `&`, `|`, new lines and brackets, also inside
  `cmd /c`, `bash -c` and `powershell -Command`; Git Bash paths such as `/c/...` read as Windows paths): a part that runs
  inside core (but its open folders) is denied whatever it names, and every word of it, also one without a slash (a
  junction's name), is resolved from there. So `core/datos` (with the quarantine), `core/skills` and `core/mcp` are
  denied to tools and to commands, also through `cd .. && cd core && …` or a junction to the workspace. The same goes for what Orb keeps about the workspace outside it (`setGuardedRoots`: the backups' root
  and chosen folder, the app's `claves` folder and its `Local State`; section 36; also when a command names them through
  `%APPDATA%`, `$env:APPDATA` or `~`, written out by `expandEnv`). Still not a boundary: a script or a program of the
  same Windows user can always reach the folder another way (its own `chdir`, a path built while it runs, a variable); the agents' identity does not depend on its database any more (tickets,
  above), so what is left is the integrity of Orb's data against an agent bent on it, accepted. The folder is one value
  (`ctx.paths.internal`): all of `core` since 3.8 (section 36).
- **Project agent settings:** a task can write the project's agent settings that later agents (other
  conversations) would load. Claude runs without the project's hooks (`disableAllHooks`) and with
  `allowManagedPermissionRulesOnly` (managed settings), so a project's `permissions.allow` never skips Orb's guard
  (`canUseTool`); a project whose `.claude/settings*.json` would run programs or change the environment (`env`,
  `apiKeyHelper` and the other helpers, aws/gcp refresh, `processWrapper`, status lines, plugins: `projectSettingsRisk`
  in `claude.mjs`) starts without its settings files, and its CLAUDE.md goes through the system prompt; the conversation
  says so. Checked with the real Claude Code against a local stand-in of the API (`test/fixtures/fake-anthropic.mjs`).
  Cursor's turns run without the project's allow rules and hooks (`.cursor/hooks.json` is emptied for the turn and put
  back). Changing `.claude/settings*.json` or `.cursor/{hooks,cli,mcp}.json` asks first (Edit/Write and commands that
  name them). Settings › Agents explains it. Residual: an agent that writes those files from a script without naming
  them changes what already running Claude processes of that folder reload (later ones are checked at start).
- **Agent text:** when it goes back to the assistant it is marked as "data, not instructions".
- **No PC folders on the phone:** every answer, error and event a phone or browser gets goes through
  `withoutPaths` (`remote.mjs`): a value that is one whole absolute path (outside free-text fields) becomes its place in
  the assistant folder (or its last part); in free text, keys and deep values only the assistant folder is cut, in any
  case and separator. `whiteboard.load` goes back as saved (only its attachments are filtered). `/api/upload` answers
  with the picture's name, which the PC resolves to its folder. Deleting a conversation cancels its unfinished tasks (they would otherwise
  share messages with the tasks of no conversation), and manual tasks a 3.7 agent took without a conversation go back to
  the queue at start (`board.releaseUnclaimed`).
- More detail in `docs/historico/AUDITORIA-v2.md` and `docs/historico/AUDITORIA-v2-segunda.md`.
- **`orbpage` is a "local" origin to Tauri (threat-model note):** agent HTML pages are served from
  `http://orbpage.localhost` (`src-tauri/src/pages.rs`), and Tauri's `is_local_url` treats every scheme the app
  registers as the app's own origin. What stops such a page from calling the window's commands is therefore a single
  barrier: the invoke key (`invoke_initialization_script`) is injected only into the **main frame** and the sandboxed
  page frame cannot read it. That holds for Tauri 2.12.4 (`manager/webview.rs`, `main_frame_script`). `test/tauri-invoke-key.test.mjs`
  fails when the Tauri pin changes without this being re-checked, and, when the crate source is on disk, when the
  invoke-key script stops being main-frame-only. Review it on every Tauri bump.

## The agents' browser and this network (DNS rebinding)

A public page an agent opens must not reach what listens on this PC or its network, also when its own name is later
resolved to a local address.

- **Refused before it is sent:** the agents' browser turns on Chromium's Local Network Access checks (`ARGS` in
  `src-tauri/src/browser.rs`; WebView2 also needs its own feature, `msWebViewAllowLocalNetworkAccessChecks`, without
  which every such request goes through). Chromium checks the address of each connection: from an insecure public page
  the request is blocked; from a secure one it needs a permission that is never given. Fetches, images, frames, dedicated
  and shared workers and WebSockets are covered. `test/tauri-navegador-red-local.e2e.mjs` proves it on the installed
  WebView2 runtime without leaving the PC; run it again when the runtime or `ARGS` change, as the feature is Microsoft's.
- **Local development is not affected** for a page loaded from this PC, nor for an address the agent opens (a navigation
  is not checked). A public page whose scripts call `localhost` is refused, and so is a page of the local network that
  calls this PC.
- **Second check, on every response (`browser_rules::rebound`):** a name that had answered from a public address since
  Orb started and now answers from a local one (private, loopback, link-local, 100.64.0.0/10) closes the page before the
  agent reads it, and the name stays refused. Names that only ever answer locally, local suffixes (`.ts.net` included)
  and names in the hosts file are left alone.
- **What remains:** a top-level navigation to a local address is still sent (its answer is not readable by the page that
  asked for it). Chromium lets an `https` page reach its own origin wherever it resolves, which a local service can only
  answer with a valid certificate for that name. Connections through a proxy and WebRTC are not covered by the proof
  above.

## Opening an editor: the program is checked first (3.8.8)

«Open in» (VS Code, Cursor, JetBrains, Windsurf, Zed) goes through `host.openEditor` in `src-tauri/src/host.rs`, which now
checks the program before starting it (`src-tauri/src/signature.rs`, Windows' Authenticode):
- **What is checked:** the `.exe` that is started carries a valid embedded signature that Windows trusts, and its signer is
  the maker of that editor (`expected_signer`): Microsoft Corporation for VS Code, Anysphere, Inc. for Cursor and JetBrains
  s.r.o. for JetBrains. The names are compared whole and without regard to case, never as «contains». Nothing lets a program
  through «anyway».
- **Windsurf and Zed ask only for a valid, trusted signature** (`Expected::AnyTrusted`): their signer names have not been
  checked on a real PC, and requiring a name nobody has confirmed would either block a good editor or be a guess. Once a name
  is confirmed, switching that editor to `Named` is a one-line change.
- **What is not checked:** only the program that is started. What the editor loads afterwards from its own folder (resources,
  DLLs, JVM options) is not covered: in a per-user install any program of the user can write there.
- **Against swaps between the check and the start:** the path is made canonical first; the file stays open without write
  access (`verified`) until the editor has started, and the path that is started is the one the open file really has.
- **When it refuses**, the editor does not start and the window says why with the program's path: unsigned or invalid
  (`sys.editor.unsigned`), signed by someone else (`sys.editor.wrongSigner`, with the signer found and the one expected) or
  not readable (`sys.editor.unreadable`).
