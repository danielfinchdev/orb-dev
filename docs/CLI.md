# The `orb` command

`orb` starts work in Orb from a terminal and reads how it goes. It is a thin client of the local MCP server that Orb offers on
`127.0.0.1`; it opens no door of its own. Tasks and comparisons it asks for run in an isolated copy and **wait for you to approve them in Orb**; a chat it opens
starts at once, also in a separate copy, in «Ask» mode and under the same guard as any task. It cannot approve, delete, pick a result or publish.

## Set up
1. In Orb: Settings › Advanced › «Control Orb from outside»: turn it on (asks for the master password), then **Create token**.
   Choose the scope (*Look only* or *Look and work*), the projects and the expiry. The token is shown **once**.
2. In the terminal, put it in the environment (never on the command line):
   `$env:ORB_TOKEN = "orbmcp_…"` (PowerShell) or `set ORB_TOKEN=orbmcp_…` (cmd).
3. The installed app carries `orb.cmd` next to its `src` folder (`resources\app\orb.cmd`); from a source checkout use `node src/cli/orb.mjs`.

The command finds Orb through `core\datos\mcp-externo.json` (port and pid, nothing secret). If it cannot, set `ORB_HOME` (Orb's folder)
or `ORB_URL` (`http://127.0.0.1:<port>/mcp`; only this PC is accepted). `--token-file <path>` reads the token from a file instead of `ORB_TOKEN`.

## Commands
```
orb projects                                  projects the token may use
orb list                                      what this token started
orb task new --project P --title T --description D [--agent A]
orb compare --project P --title T --description D --agents claude,codex[:model][,...]
orb chat --project P --agent A --text T [--title T]
orb send <chat> <text...>
orb status <ref>                              ref: 12 | task:12 | compare:12 | chat:<id>
orb wait <ref> [--timeout 1-25] [--after V]   waits for a change (repeat to keep waiting)
orb stop <ref>
```
`--stdin` reads the description, text or message from standard input; `--json` prints the raw answer. Text written by agents is
printed apart, under «untrusted text».

## Exit codes
`0` done · `1` error or bad use · `2` refused (token, scope or project) · `3` waiting for your approval in Orb · `4` Orb is not open.

## Limits
60 calls a minute, 10 creations per 10 minutes (a comparison counts one per attempt), 30 chat messages per 10 minutes, at most 20 tasks
waiting for approval, 10 open chats and 4 simultaneous waits per token. Every write is logged in Orb's Activity (nothing leaves the PC).
