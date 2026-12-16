# 38. Orb handled from outside (the MCP server for callers on this PC and the `orb` command)

Part of [How Orb works](../ARCHITECTURE.md).

A caller outside Orb (the `orb` command, Claude Code in a terminal, Claude Desktop) can start work in Orb and read how it goes.
It is **off by default** (Ajustes › Avanzado › «Controlar Orb desde fuera»), it never opens a second door, and it never
becomes more than "an agent with no permissions of its own": whatever it starts waits for the owner in Orb.

## Pieces

| File | What it does |
| --- | --- |
| `src/engine/host/mcp-external.mjs` | The door: HTTP on `127.0.0.1` only, `POST /mcp`, token check, size and rate limits, audit lines in `motor.log`. |
| `src/engine/host/mcp-external-tools.mjs` | The tools, by scope, with strict schemas and the cleaning of agent text. |
| `src/engine/host/mcp-external-bridge.mjs` | What the tools may ask of the engine: `board.createTask` (external), `scheduler.createCompare` (external), `sessions.create/send` for chats. |
| `src/domain/security/mcp-ext-tokens.mjs` | Tokens: `orbmcp_<id>_<secret>`, only a SHA-256 in the vault, expiry, projects, **scope** (`read` or `work`), revocation. |
| `src/engine/api/mcp-ext.mjs` | The window's methods (`mcpExt.*`, this PC only, the sensitive ones ask for the master password) and the discovery file. |
| `src/shared/control-external.mjs` | The discovery file name and the protocol number, shared with the command. |
| `src/cli/orb.mjs` | The `orb` command: a thin HTTP client of the same server (see `docs/CLI.md`). |

## The door
- `listen(…, '127.0.0.1')` and the bound address is checked afterwards; a peer that is not loopback, a `Host` that is not
  `127.0.0.1|localhost:<port>` and any `Origin` header are refused (DNS rebinding: a web page cannot reach it).
- Every call needs a live token. A wrong, expired, revoked or unknown token gets one answer (`401`, no oracle); more than 20 wrong
  tokens a minute get `429`.
- Limits: 64 KB body, 60 calls/min per token, 10 creations / 10 min (a comparison spends one per attempt), 30 chat messages /
  10 min, at most 20 tasks waiting for the owner, 10 open chats and 4 simultaneous `orb_wait` per client.
- The discovery file `<core>\datos\mcp-externo.json` (`pid`, `port`, `url`, `protocol`, `app`; **no secret**) exists only while the
  server runs. The command ignores it when the pid is dead.
- Nothing leaves the PC: the server opens no outgoing connection and sends no telemetry. Audit lines (`mcp-externo: <client> (<id>) …`)
  go to Orb's own log (Ajustes › Actividad); they never carry the token or the text of a task or message.

## Scopes and tools
| Tool | `read` | `work` | Notes |
| --- | --- | --- | --- |
| `orb_projects`, `orb_list`, `orb_status`, `orb_task_status`, `orb_wait` | yes | yes | Only things the client started; another client's id is «unknown». `orb_wait`: up to 25 s per call. |
| `orb_create_task` | | yes | Isolated copy, `Preguntar`, waits for the owner (`creada_por_agente`). |
| `orb_create_compare` | | yes | 2-3 attempts, one approval for the group, no judge (it would run in the owner's folder); the client cannot choose a winner. |
| `orb_start_chat` | | yes | Own copy (worktree) and permission `min(Preguntar, owner's default for new chats)`; no `total`, no folder, no account. |
| `orb_send_message` | | yes | Only to a chat the client started; the text cannot start with `/`; max 12 000 characters. |
| `orb_stop` | | yes | Cancels or interrupts only; never deletes, never approves. |

Never exposed: approving or rejecting, answering an agent's question, choosing or discarding a comparison, joining, deleting,
settings, the vault, guard or permission changes, publishing. Tools outside the token's scope are not listed and cannot be called.
A token made before scopes existed keeps working as `work` without chats; the window makes new ones as `read` unless told otherwise.

## What an agent wrote is data
`orb_status` and `orb_wait` return agent text only in fields named `*_untrusted`, cut (4 KB), without terminal escapes, control,
bidi or zero-width characters, with a note saying so. No tool chains a read into a write.

## Tests
`test/control-externo-3822.test.mjs` (scopes, forbidden tools, tokens, loopback, limits, guard, comparison, chats, untrusted text,
real engine and the command), `test/mcp-externo-387.test.mjs` (tokens and the door).
