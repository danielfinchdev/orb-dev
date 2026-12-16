# Roadmap

Where Orb is going until 3.9. Dates are not promised; the order is. Orb stays open source (MIT), collects nothing and
works with your own agent subscriptions. Ideas and votes are welcome in the [issues](https://github.com/danielfinchdev/orb-dev/issues).

| Version | What | For whom |
| --- | --- | --- |
| 3.8.20 | **Compare agents:** send the same request to 2-3 agents, see the results side by side, optionally let a judge compare them, pick one or merge. Grok Build joins the agents. | Everyone |
| 3.8.21 | **Ready-to-use copies:** per project, choose which ignored files a copy gets (secrets come from the vault), install steps that go through the guard, a preview on its own port and a button to open the copy's website. Better diff comments: mark as resolved, keep drafts. | Non-programmers and developers |
| 3.8.22 | **Orb from outside, on this PC only:** an `orb` command line and a local MCP server (sealed pass, off by default, same limits as the app). Tasks from GitHub issues with `gh`. Hand a conversation to another agent with a history you choose. | Developers |
| 3.8.23 | **Point and ask:** click an element of the preview and send it to the agent with a capture. **Undo per message** in chats. | Non-programmers |
| 3.8.24 | **Accessibility:** a high-contrast theme, everything usable from the keyboard, screen-reader review and local dictation. A privacy section and a test that fails if a tracking library appears. A guide to translating the interface. | Everyone, including people with disabilities |
| 3.8.25 | **Agents in WSL:** the guard understands `\\wsl$` paths and blocks `git push` inside WSL too. | Windows developers |
| 3.9.0 | Fixes from the last rounds of bug hunting, UI and UX polish, a final review of the whole diff and a security review. | Everyone |

## After 3.9

- Linux and macOS (the guard, the vault and the updater need testing on each system).
- SSH to another machine.
- Native iOS.
- Free installer signing for open-source projects.
