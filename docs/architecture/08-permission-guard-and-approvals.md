# 8. Permission guard and approvals

Part of [How Orb works](../ARCHITECTURE.md).

**What it does.** It balances being able to do things with safety. For each agent action it decides:
- **allow** the normal stuff: reading, editing in its folder and ordinary commands;
- **ask** about risky things with an Allow, Always allow or Deny card: push, `gh`, publishing packages, download and
  run, sending data, deleting folders, changing the system, killing processes, ssh, rewriting git or Docker;
- **deny** what is never OK: touching the assistant's internal data (all of `core`, but the isolated copies).

**Permission modes.**

| Mode | What it can do |
|---|---|
| `leer` | Only look |
| `probar` | Read and run (tests, builds, a dev server); no file changes. Reviews and verifications |
| `auto` | 3.8.3, the default («Auto»). Works without questions inside the project (its folder or isolated copy, `core\preparacion` and the temporary folders): edits, deletes folders, rewrites git history there, since the task's checkpoint undoes it. Asks before publishing (unless the user's own message asked: `userAsked`), sending data, writing outside the project, the system, other processes, Docker. Wiping a disk is denied |
| `editar` | «Preguntar». Edits and runs inside the project; risky things and writing outside the project ask |
| `preguntar` | «Preguntar todo». Asks before every command |
| `total` | Almost the whole PC. Master password (5-minute unlock), dropped when Orb locks |

**3.8.3: «Auto».** The chat's switch (`src/ui/components/autonomy-switch.jsx`: «Auto» / «Preguntar», «⋯» for the rest) and
the global level (`orb.json › permissions.mode`, Ajustes › Agentes, `permissions.setMode`, also from the phone) decide a
chat's and a task's permission (`guard.mjs › globalAutonomy`, `autonomyOf`, `permissionOfAutonomy`). Inside/outside is
decided by resolved path (`projectRoots`, `resolveTarget`, `insideProject`, `writesOutside`: links, junctions, 8.3 names,
UNC paths to this PC, `..` and case). Always denied, in every mode: Orb's data (core but its open folders), the owner's
personal credentials (`defaultPersonalRoots`: SSH keys, browser profiles, the agents' logins, Windows' credential store,
Orb's app data), another project's secrets (`isSecretFile` outside the project) and raising privileges. Tasks: in «Auto»
keyword tags for credentials and deletions, high reasoning and same-project subtasks no longer wait (`board.mjs ›
createTask`); payments, emails, publishing not asked for, moved folders and other projects' tasks still do. A task's level
and what the user asked for are columns (`tasks.autonomy`, `tasks.user_asked`) and enter its signature only when set
(`approval.mjs › contentHash`). After a folder task, `scheduler/safety.mjs › deletionHold` holds it for review when it
deleted more than 50 files or more than 25 % of the project («Preguntar»: 10), without generated folders. The assistant
(Orbe) has only `mcp__orb` pre-allowed, works in its own folder outside core (`orchestrator.mjs › assistantDir`) and
never gets an extra folder that holds core (`safeAddDirs`).

**3.8.18: the agents' own modes.** The five modes a chat can have are stored with the same words: `auto` (Automatic),
`editar` (Accept edits), `preguntar` (Manual), `plan` (Plan) and `total` (Skip permissions, master password, this PC
only). `leer` and `probar` are internal (the assistant's helpers, reviews and verifications) and always use the guard
above. For Claude Code and Codex the mode is the agent's own (`src/domain/security/native-modes.mjs`): Claude runs in
`auto`, `acceptEdits`, `default`, `plan` or `bypassPermissions`; Codex runs with its approval policy, its automatic
reviewer in Automatic and one of the permission profiles Orb defines for its sandbox (`src/agents/codex-profile.mjs`).
The guard no longer judges each of their commands. Two fixed limits stay on top in every mode
(`src/domain/security/limits.mjs`): Orb's core folder (denied by exact path for file tools, and in a command when it
names it) and publishing (a card first, unless the user's own message asked). `git push` is stopped by git itself:
the agent's environment carries settings that make every push fail (`git-barrier.mjs`), also from a script, except in a
turn whose message asks to publish and in Skip permissions. In such a turn Codex also gets the network in Accept edits
and Ask (an approved command keeps the network of its profile, so a push could not connect without it); in exchange
Accept edits asks before each command there, except plain searches. The other agents (ACP, Cursor) keep the guard; `plan` is
read-only for them.

- **One process, one mode.** An agent process is started for one permission and one answer to "does the push barrier go
  in" and keeps both for its life. The engine's key for a live process carries them (`sessions.mjs › liveKey`,
  `wantsPushBarrier`), so a turn that needs anything else gets a new process and the conversation resumes. A turn never
  runs in a process that has more than its mode.
- **A change while a turn runs.** Claude follows it at once through one door (`claude.mjs › followMode`: one change at a
  time, and the PreToolUse hook waits for it before judging a call); a lower mode that cannot be set stops the turn.
  Codex keeps the sandbox its turn started with, so the turn stops when the chat now allows less.
- **What Codex must offer.** The modes are used only when Codex takes the profiles, lists Orb's hook and applies the
  profile asked for; otherwise the chat says so and works with the guard as before (`codex.mjs › modeSettings`).
- **The menu.** `src/ui/components/autonomy-switch.jsx` is the "Mode" menu: the four modes, each with what it does with
  the agent of the chat, and Skip permissions apart. Chats with and without a project share it. The mode new chats start
  in is `orb.json › permissions.chatMode` (`permissions.setMode { chatMode }`); `permissions.mode` keeps the two values
  older versions and older phone apps understand.

**Files.**
- Decision: `src/domain/security/guard.mjs` (`decide`, `RISKY` and `riskOf`).
- Each adapter calls it at its permission point: `canUseTool` in Claude, `requestApproval` in Codex and
  `request_permission` in ACP.
- Cards:
  - in conversations, `ApprovalCard` in `src/ui/views/session.jsx`;
  - in the chat, `ChatApproval` in `chat.jsx` (the tasks' ones);
  - in the sidebar, "To approve".
- Engine: `sessions.respond()`, `approvals.list` and `chat.approve`.

**How to rework it.**
- Adding or removing risky commands: the `RISKY` list in `guard.mjs`, one line per rule with its reason.
- A task waiting for permission also notifies in the chat (`sessions.onApproval` in `engine.mjs`).
