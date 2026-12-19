## Download

### [Download for Windows](https://github.com/danielfinchdev/orb-dev/releases/download/v3.9.5/Orb-3.9.5-instalador.exe)

`Orb-3.9.5-instalador.exe`: installs for your user, without administrator rights, and updates itself. Windows 10/11.
It needs Microsoft Edge WebView2, which Windows 11 and an up-to-date Windows 10 already have (if it is missing, the
installer gets it). Since it isn't signed yet, SmartScreen warns you the first time: "More info" → "Run anyway".

### [Download for Android](https://github.com/danielfinchdev/orb-dev/releases/download/v3.9.5/Orb-3.9.5-android.apk)

`Orb-3.9.5-android.apk`: the native app. Open it on the phone to install it (or on top of an earlier Orb for Android:
the link with your PC is kept). How to install and link it: [`docs/ANDROID.md`](docs/ANDROID.md).

## What's new in 3.9.5

### Added

- Model picker redesigned: models are grouped by agent, with the ones you use most on top and the rest behind "Show more models". Clicking a model opens a small menu with the reasoning levels that model allows. Right click (or long press, the menu key, or the "⋯" button) adds a model to favourites, which sit in a short row at the top. Searching shows one flat list across agents.
- A failed load now says so and offers "Try again" instead of looking like an empty list: Claude plugins, extensions, backups, activity, schedules, agents, logs, devices and pairing, the changes of a turn, the PR tab, the God mode git panel and the chats themselves.

### Fixed

- A picture sent from the phone made the whole message fail with "the PC refused it": the PC keeps phone uploads inside its own protected folder and then refused to attach them. Animated GIFs sent from the phone attach too.
- Settings > Claude plugins never loaded in the desktop app: the window could not call its methods. Reading the plugin list also waits longer, since Claude Code can take over a minute to refresh its marketplaces.
- For the same reason the desktop window could not save agent keys, manage external MCP access, answer the PR and copy confirmations, watch the CI of a PR or switch the internet access of an HTML page. The window now accepts those method names; what each one may do, and which need the unlock, is still decided by the engine.
- Joining a chat copy says which files outside the project were left out and keeps the copy and its branch, instead of dropping them after 30 days. A task copy found on another branch only returns to its own branch when no work is left behind.
- Desktop tools: typed text lost or repeated characters in some applications ("hola desde Orb" came out as "hola bbb" in Notepad). Each keystroke is now sent on its own and waits for the application; a character the keyboard has a plain key for is typed with that key. Typing stops if another program takes the focus, and key combinations hold their modifiers the way a hand does.
- The permission modes menu was cut off at the top in a short window.
- Security: Claude's Monitor tool was treated as read-only, so it could run any command in the read-only and review modes; it is now judged like a shell command. Cursor can no longer run a turn without its guard rules when preparing them fails. A review asks before tools that act outside the conversation.
- Security: the live content and the pending approvals of a chat with full access no longer reach linked phones and browsers, and a phone can remove full access from a chat.
- Git: a branch name can no longer turn a push into a forced one, and the check for secrets before a push fails closed when git fails.
- Tasks: an isolated copy whose work could not be committed is kept instead of removed. "Join into my folder", undoing it and switching back work for a project kept in a subfolder of its repository, and joining after resolving a conflict no longer reverts the folder.
- Follow-up messages sent while another was waiting are joined instead of replaced; a very long chat line is no longer stored broken.
- Schedules: enabling a schedule recomputes its next run; one that keeps failing tells you why; one bound to a chat in the trash stops writing to it.
- Renaming a project keeps its actions and compare groups.
- Whiteboard: a drawing that failed to load is never saved as an empty one, and leaving the screen saves only what changed.
- Chat: a conversation shown in the second pane of the split view or in God mode now loads; pasted screenshots are attached; "Show earlier" no longer drops or duplicates messages; opening a task's chat keeps your tabs and the split view; a link to a task opens that task.
- Desktop app: a string cut inside an emoji no longer makes a whole engine message disappear; cmd and PowerShell windows opened by Orb stay open; a downloaded update is not installed while uninstalling or switching workspace; the engine is given time to stop; the main window fits small or scaled screens; a touchpad pinch zooms one step at a time.
- A settings file that is not valid is set aside and the last good copy is used; one that merely cannot be read is never replaced.
- Linked phone or browser: deleting a chat works (it goes to the trash); pasted and dropped pictures upload; the results of /side, /goal and /debug show; notices sent while the phone was reconnecting arrive; compacting no longer reports a failure after a minute; actions that only work on the PC are no longer offered.
- Android app: the app lock no longer erases the message being written; the fingerprint prompt comes back when you return to a locked app; a share is not repeated when reopening the app from recents; approval requests show their text instead of a method name.
- Settings: switches go back when saving fails; the QR and link code survive renaming a device; "Run now" cannot be pressed twice; connector arguments keep their spaces; missing texts of the master password dialog added.
- Accessibility: links in answers, project action buttons and the calendar work from the keyboard; "Arrange folders" is a real dialog; project action shortcuts no longer fire while typing.

## What's new in 3.9.4

### Added

- Settings > Claude plugins: browse the Claude Code plugin marketplaces (official and directory) and install a plugin with one click. Search, filter by marketplace and see install counts.
- Installed plugins can be turned on or off, updated and uninstalled from the same screen; expanding one shows its skills, agents, hooks, MCP servers and its always-on token cost. Plugins synced from claude.ai are marked and cannot be uninstalled there.
- When a marketplace declares a command that runs on install, Orb shows that exact command and asks before running it.
- "Your skills" lists the skills in your Claude Code skills folder.

## What's new in 3.9.3

### Added

- Full access now means the agent can do what you can do on this PC: a terminal without Orb's cuts (sudo/UAC, credentials, other projects' secrets, protected items, adb, SSH keys), GitHub publishing, your own Claude Code setup (CLAUDE.md, memory, plugins, skills, MCP, hooks) and Claude in Chrome. Codex and Cursor run in their no-sandbox mode with their own config, and the phone is included with no separate grant.
- Native desktop tools for full-access chats (screenshot, click, move, type, key, scroll), written in Rust with no third-party packages. Orb's own windows are off-limits and hidden from captures.
- "Start chats with full access" setting (master password), and a per-chat "Full access on" banner with a remove button. It is restored after unlock when the setting is on.
- Android app: streamed answers are typed like on the PC.

### Changed

- What stays closed in every mode: Orb's core, secrets, vault, guard and logs, Orb's own data and programs, and its windows. Full access ends on every lock.
- Android settings moved to Settings > Devices.

### Fixed

- Android app: chat rows were drawn twice while scrolling.
- Cursor shell commands naming Orb's core or own folders are denied, and Orb's own data and install folders are in the limits under every mode.
- Under full access, a risky project loads only your user settings.
- Text typed on the desktop is redacted from the chat history.
- Screenshot geometry is kept per chat.
- The Codex usage meter shows the window closest to stopping the account (for example the 5-hour one), and a usage-limit error from Codex now pauses the account until its reset and says so in the chat.
- The phone and a linked browser can remove full access from a chat (the banner button, and a strip in the Android app); giving it still needs the password on this PC.
- Desktop hardening: input and captures run one at a time, Orb's windows (including WebView2 popups) are checked again before every click and every few typed characters, and typing or keys are refused when no window has the focus.
- "Start chats with full access" and the chats to give it back to after an unlock are sealed in the vault; anything written to orb.json or the database while Orb was locked is ignored.
- Cursor shell commands naming the distinctive end of Orb's own folders are denied too, and under full access `adb` by hand works with Orb's own copy.
- With "Start chats with full access" on, a level you pick by hand for a new chat (read-only, for example) is kept, and the picker shows full access when that is what the chat will start with.
- When Orb starts, a chat keeps full access only if the vault says it was given: the narrower full access of an earlier version has to be given again.
- Typing on the desktop checks the focused window before every keystroke.
- A passing rate-limit error no longer pauses an account for hours: the pause needs the reset time the agent reported, and the chat names the account that is paused.
- Android app: a typed answer is not typed again after rotating the phone or scrolling it out of view.
- Help and rail descriptions say what full access opens.

## What's new in 3.9.2

### Added

- Connect a phone in one click: Settings > Android lists the phones Orb finds over Tailscale and on your Wi-Fi, each with a Connect button; accept the prompt on the phone and you are done. Typing the address by hand is still there, folded away.

### Fixed

- Orb could not reach the phone because Google removed the platform-tools release it was pinned to; it now uses r37.0.3 and, if a pinned download ever disappears again, falls back to Google's own manifest, only from dl.google.com and with size and hash checks.

## What's new in 3.9.1

### Added

- Dictation with Handy: the microphone drives Handy (free, fully local speech-to-text) and Settings can install it in one click from its pinned, hash- and signature-verified release.
- Experimental, off by default: run Claude Code inside a WSL 2 distribution for a project; Orb refuses to start it unless Windows interop is off, the user is not root and git can enforce the push block, and it has not been tried on a real distribution yet.
- Accessibility: an automated check of the main views with axe (light, dark and high contrast, 640 px reflow, keyboard focus), and fixes for accessible names, ARIA roles, focus that was hidden and text contrast.

## What's new in 3.9.0

### Added

- Compare agents: send one request to two or three agents or models, each in its own isolated copy, and see their results side by side with the files, time and cost of each; an optional judge recommends one, and you choose which to join or discard them all.
- Ready-to-use copies: an isolated copy can receive the files you list (such as `.env.local`), run setup commands and open a web preview of its own, only reachable from this PC. Commands you approved for copies before are asked again, because an approval is now tied to the exact command.
- Control Orb from outside (off until you turn it on): the `orb` command, Claude Code and Claude Desktop can start tasks, comparisons and chats from this PC with scoped tokens. Tasks and comparisons wait for your approval; a chat starts at once in a separate copy in Ask mode. Nothing they write counts as you asking to publish.
- Go back to before a message without sending it again: the files return to how they were at that point, with a preview and a rescue copy.
- Point and ask in the agents' browser describes the element you pointed at (selector, text, attributes, nearby text, box) as quoted data.
- Comments on a diff can be resolved and reopened, unsent drafts survive a reload, and the review comments of a pull request can be brought into the chat.
- When you hand a chat over to another agent you choose how much of the history passes.
- Tasks from GitHub: the project's card lists open pull requests and issues, and an issue or the comments of a PR become a new task in one click.
- A high-contrast theme that follows the system's contrast setting.
- Grok Build is detected, logged in and updated like the other agents.
- Orb understands WSL: it detects it and maps the paths of a distribution, ready for agents that run there.
- Privacy: a section in the README states what Orb sends and stores (nothing leaves the PC for telemetry, and a test keeps it that way), plus a translation guide (`docs/TRANSLATING.md`) and a roadmap.
- The phone shows comparisons and the GitHub card; choosing, discarding and approving are done from the PC.

### Changed

- The Spanish of the chat copy dialogs and other texts is plainer.
- Keyboard and screen-reader fixes from an accessibility audit: focus order, labels, landmarks and motion.
- The guard closes the whole `~/.grok` folder to agents and understands WSL paths.
- Text that comes from outside (a GitHub issue, a PR comment, an element of a web page, a message from another program) is quoted and never counts as you asking an agent to publish.

### Fixed

- A message from an outside program that waited in a chat's queue could lift the publishing barrier when it was sent; it keeps its protection now.
- A task created from a GitHub issue could start with permission to publish in Auto mode; it no longer does.
- Closing, resetting or uninstalling Orb now stops the web previews and setups of the copies.
- An attempt of a comparison could be joined from its own page and a second attempt joined afterwards; an attempt can now only be joined by choosing it, which closes the group.
- Copy setup commands and previews run with `git push` blocked, like the agents.
- A second click on a copy's web preview while it started opened the page before it answered.
- Going back to before a message could refuse a preview it had just shown when the turn had no end photo.
- Deleting a project could also delete another project's comparison with unreadable data.
- Retrying an attempt left the judge's old recommendation in place.

## What's new in 3.8.19

### Added

- Permission modes: a single "Mode" menu under the message box with Automatic, Accept edits, Manual and Plan, and Skip permissions apart (master password, this PC only). Each mode says what it does with the agent of the chat. Claude Code and Codex now run in their own modes (Claude's automatic classifier; Codex's sandbox, with its automatic reviewer in Automatic) instead of asking Orb's guard about every command, and Orb keeps two fixed limits on top in every mode: its own core folder and publishing.
- `git push` is stopped by git itself inside an agent's environment, also from a script, unless your own message asks to publish; other publishing commands (`gh`, `npm publish`, `docker push`…) ask first.
- Chats without a project have the same modes as chats in a project and work in a folder of their own (`sin-proyecto/<chat>` in the workspace) instead of being read-only.
- The model selector has a search box at the top, shows the main models first with "More models", takes a model typed by hand, and describes each model from what its agent declares (also in a direct chat's model menu); the model guide no longer recommends the same model for everything.
- A picture opens in a full-window viewer with zoom, pan and a zone you can drag, and can be saved on this PC; a capture or a marked zone can be sent to the agent.
- Four original working marks (orbit, ink, orb and quill), picked per turn, replace the spinner while an agent works; they stand still when the system asks for less motion.
- Android: the direct chat has a "Mode" sheet with the four modes a phone may choose; in the phone's browser and in a window as narrow as a phone the "Mode" menu rises from the bottom edge too.
- The home greeting is read aloud each time you open Orb with a single voice: Piper's Spanish woman, run by a separate local program (sherpa-onnx) that Orb only looks for in `%LOCALAPPDATA%\orb-voz` (it never downloads it). It is off until you turn on Settings › Appearance › Sound › Greeting voice, and Orb only ever runs the exact kit you turned it on for: every file of the program and the voice is checked again before each phrase, and if anything changes it asks again. The clip is made on the spot (one to three seconds, below normal priority) and kept; the ball of the home moves to the real loudness of the voice. It speaks Spanish only. If the voice cannot speak, Orb stays silent; it never falls back to another voice.
- Orb keeps Claude Code, Codex, Cursor and the agents installed with npm up to date by itself: it looks twice a day, waits until the agent is not in use, installs the new version and asks it again for its models, so new ones (such as GPT-6.3 Astra, which needs a recent Codex) show up in the selector. A switch in Agents turns it off.
- A loading screen with the ORB·E wordmark in the colours of your theme while Orb starts, instead of an empty window; the wordmark also heads the start screens (unlock, link, update, offline).

### Changed

- The levels are renamed after the modes: "Auto" is Automatic, "Preguntar" is Accept edits, "Preguntar todo" is Manual and "Acceso total" is Skip permissions. Settings › Agents chooses the mode new chats start in among the four.
- An agent process serves one permission mode: changing the mode of a chat starts its agent again on the next message (the conversation goes on). While a turn runs, Claude follows the change at once and Codex stops the turn if the new mode allows less.
- The little browser window hides by itself once the turn is over, unless you opened it after the end.
- OpenCode is started told to ask Orb before each tool, whatever a project's `opencode.json` says, so "read-only" and the asking modes hold with it.
- A verification task can read the tasks it verifies and the ones it depends on.
- The dot of a project without a picture is painted like a brush stroke of a few colours, with a faint texture, and is a little bigger.
- A new chat opens on a home screen centred in the window: a painted ball that moves slowly (the big sibling of the project dots) over a short greeting that changes each time, the message box right under it and the suggestions below. Narrow windows and the phone keep the box at the bottom.
- The app icon shows the short "o•" mark up to 64 px, so the taskbar of a scaled screen no longer shows the whole word too small to read.
- Motion is shorter and smoother: dialogs and the chat panel leave faster than they arrive, tooltips appear without a bounce and follow one another without a delay, and the "minimal motion" setting is honoured by the games and by smooth scrolls too.
- A button keeps its width while it works: its label stays in place under the spinner.

### Fixed

- Passing notices (the ones closed with an X) stay in the window's bottom right corner instead of rising above the text box; they only go over it in a window too narrow for both.
- Putting on a theme with a moving backdrop no longer waits for the graphics card to prepare it.
- The moving backdrops (Orb, Vaporwave, Retro, Candy, Cristal) made the window work on every refresh of the screen to draw 30 frames a second, and kept moving while another window was in use: they now wake only for the frames they draw and stand still in the background or after a minute without touching Orb.
- Orb could delete isolated copies still in use, with their uncommitted work, when it started with a new or empty database next to existing copies. It now asks each copy's own repository first, and keeps any copy that is still registered, may hold uncommitted changes or cannot be checked. A new task whose folder name is taken by such a copy works in a folder of its own.
- The HTML page an agent shows in a chat was cut off with empty space under it, and cut in two when folded: its height was halved twice. It now reaches the message box and folds whole.
- The pages an agent showed were lost when Orb locked or was started again, while the chat still said it showed them: they are kept with their chat and come back, with internet off.
- Codex in a read-only chat could not read any file, and a command Orb refused was stored as if it had run; a refused command is now an error with its reason.
- A Codex turn that had just started could miss a stop asked for in its first moments.
- Publishing through a launcher or a shell keyword (`npx vercel --prod`, `pnpm dlx`, `python -m twine upload`, `dotnet nuget push`, `if npm publish; then …`, `sudo`) did not ask first; neither did `vercel --prod` on its own, nor a `git push` run inside WSL, which Orb's push block does not reach.
- With your own `pushInsteadOf` rules in git, a push to an explicit URL could go out without a question: Orb now asks before each `git push` in that case.
- Codex in «Manual» let a read-only search run outside its sandbox without a card; it does so only for a search that stays inside it.
- A mode changed while a message was being prepared was not the one the turn ran in, and raising the mode of an old chat without a project mid-turn let it write in the workspace folder before moving to its own.
- Saving a recording of the agents' browser always failed.
- An older phone app switching to "Preguntar" no longer makes the PC stricter than its switch says.
- A card asked by one of Orb's fixed limits (publishing) no longer offers "Allow always here", on the PC, the phone and the Android app: it asks every time, so "always" only ever meant this once.
- A folder closed to an agent whose name has brackets is denied by a pattern that matches it, and when Codex's list of closed folders would not fit Windows' command line it goes straight to Orb's guard instead of failing to start first.
- In a narrow window the title of a chat keeps its project in sight instead of cutting it to nothing.
- Very long names of projects, chats, tasks, schedules and branches no longer run out of their box or push the buttons away: they are cut with "…" or wrap.
- The phone's browser: no highlight stays stuck after a tap, screens follow the keyboard and the edges of the phone, the small buttons of the top bar are easier to hit, the system bar takes the colour of the theme, and the "+" button no longer covers the offer to turn notices on.
- The screen no longer jumps while Orb loads on a phone, when switching to Chats or when opening the new chat menu.
- With sounds turned off the greeting is no longer read aloud, and leaving a chat no longer cuts a voice it did not start.
- The model menu no longer grows out of the window: it stays inside it and scrolls.
- Tooltips never overlap: only one is shown at a time.
- The model search also finds a model by its other names, and Enter picks the match of the agent already chosen first.
- The moving logo stops when Orb opens in the background, as it does when the window loses focus.
- The chip of a chat with every permission says "Omitir permisos", the same words as the mode it stands for.

## What's new in 3.8.17

### Added

- Android: tables in a chat are drawn as tables (alignment, sideways scrolling), also while the text is still arriving.
- Android: chat and approval notices light the screen for a few seconds, with a setting to turn it off; never with Do Not Disturb, battery saver or the screen already on.

### Changed

- The chat menu has one "Continue with another agent…" entry instead of two: pick the agent and whether to carry on in this chat or in a new one (a task session only offers the new chat).
- A task's permission that nobody answers in the wait time (Settings › Waiting for your answer) is no longer denied by default: the task keeps waiting, the permission stays answerable on the PC and the phone, and you get one reminder (then at most one every 4 hours). A new setting, "When time runs out", brings back the old behaviour ("Deny"); "Wait and notify" is the default and the one old configurations get. A Codex task whose permission is still open when Codex's 24 h hook is about to end is closed as blocked, with its work kept. While a task waits, the reason of the task queued behind it says it is waiting for your permission.
- The assistant no longer has Claude Code's own push (it answered "Not sent" while the terminal was active) and no agent uses it: the assistant has an Orb tool that sends a short plain-text notice to the linked phone (at most 6 per hour, no links, secrets redacted) and says honestly whether it was handed to the phone link or why not (no phone, phone access off, muted chat, too many).
- "Fork" is now "Duplicate chat" (menu, tooltips and messages, also on the phone), and every option of the chat's ⋯ menu has a one-line hint saying what it does. Once a chat has started, the locked "Local / Separate copy" selector is gone: a plain label shows where it works and the "Move to a separate copy" button is the way to change it.
- Completing a chat no longer draws "Undo" over its time in the list: a toast at the bottom ("Chat completed · Undo", a few seconds) puts it back, also when several were completed in a row, and the row keeps its time.
- The "Support agents" panel folds to one line ("Support agents · 3 (2 working)"), starts folded once all have finished, remembers your choice per chat, can be closed until a new support agent starts, and scrolls inside a maximum height; an agent's permission request is never inside it. The HTML page card also folds, is shorter, and together they never take more than half of the chat so the text box is not cut off.

### Fixed

- The cost of a Claude session is no longer counted again on every turn: Claude reports a running total, so the usage page, the day summary and the totals now add what each turn cost (the old entries are read the same way, as differences), and Claude's input tokens now include what it wrote to its cache.
- Codex agents on Windows no longer give up or run write probes when Codex reports a read-only sandbox for a thread Orb asked to be workspace-write: the first turn of the thread (also after a resume) now starts with a short note saying that writing in the working folder is allowed and every action is still checked by Orb.
- The permission card of a long Claude command (over 400 characters) shows it whole, in a scrollable box and with secrets redacted, so you can read all of it before allowing; the chat line keeps up to 4000 characters of it for the phone.
- A prohibition or postponement such as "Nada de push", "Prohibido: git push, deploy", "Todavía no" or "El git push lo hago yo" no longer counts as the owner asking to publish, and a closed list such as "No commits, push, tags or releases" no longer raises a publish approval; approving a task whose publish tag only came from keywords no longer lets it push, and a schedule whose text pushes now asks for your OK each time.
- The guard no longer asks for two kinds of harmless commands, each matched by a closed grammar (anything else keeps its old verdict): the `>` inside the body of a quoted heredoc fed to `node -` or `python -` (or written to a plain source file with `cat >`) is not a redirection, and the words rg, grep or Select-String look for (`shutdown`, `reg add`, `setx`…) are not a system command.
- Security: a redirection after a file descriptor or a prefix (`2>f`, `1>f`, `3>f`, `&>f`, `>|f`, `>&f`, `a1>f`, PowerShell `*>f`) is judged like a plain `>`, so it no longer writes outside the project folder without asking; stream copies (`2>&1`) and the null devices still pass.
- Security and speed of the guard, after review: a heredoc's body is hidden only from the redirection rules (a body that writes into `.git` asks again), a quote inside the other kind of quote no longer counts as a search, `2>/dev/null` inside `$(…)`, quotes or `bash -c` passes, one decision asks the disk once per path (a long command no longer takes seconds), and quoted `x|y` searches and more read-only git commands pass in another folder.
- "Start anyway" now starts manual tasks too, and no longer says it did when nothing started: the answer is started, waiting with the reason (for example "Claude is busy with #34; it will start when that one ends") or an error (unmet dependency, no approval, project being deleted). It still respects the per-agent and parallel limits.
- A verification that ends with failures, or without the verdict it was asked for, no longer lets the tasks waiting for it start: they stay queued with the reason ("Verification #12 ended with failures"), Orb tells you once (chat and phone), and only you can release them by accepting that verification (or repeat it, or cancel them); your OK to the assistant's report does not accept it. Only verifications that finish with this version hold. Writing tasks that merely mention the words are not affected.
- A writing task whose agent ended without closing it and that changed no file now waits for your review (accept it in one click) instead of counting as done and letting the tasks after it start. Read-only tasks, reviews, tasks the agent closed, followups and resumes, tasks whose earlier run changed files, and runs where the files cannot be compared are unchanged.
- A manual task started with "Start anyway" that was running when Orb restarted now goes on by itself instead of waiting for ever (also when Orb puts it back in the queue after a usage limit or a followup), the "agent is busy" reason no longer says "#undefined" when something other than a task holds the agent, and the Android app shows why a task still waits instead of saying it started.
- The answer buttons of an HTML page are disabled with "You can choose when it finishes" while the agent's turn runs (the engine refuses them then) and enable themselves when it ends, without reloading the page.
- A long permission command cut at 4000 characters now ends saying how many characters are missing (in the app's language), on the card and on the phone, instead of looking complete.
- Security: the guard now judges a relative write from every folder a `cd` may have left the shell in (a `cd` can fail), asks after a `cd` it cannot place (`$VAR`, `cd -`, a substitution), reads every `>` inside quotes as a redirection (a lone `rg` or `grep` keeps a `>` in its pattern), lets git only read in another repository (after a `cd`, with `-C`, `--git-dir`, `--work-tree` or `GIT_DIR`: config writes, fetch options or paths, branch and remote changes, `--output` and `-c` ask), and reads a word like `/tmp` as a path for `rm`, `rmdir`, `mv` and `cp` under Bash.
- The assistant's questions are never cut: a question, an option or its description over the limit is refused so the assistant rewrites it, a fifth option or a fourth pending question is no longer dropped in silence, and a phone notification that cannot show the whole text only opens the chat instead of answering.
- On the phone, a single-choice question shows every option's description before you answer, and the command or details you approve are shown whole.
- The agents' browser window closes with its X and hides by itself again.
- Android: "Fork from here" is now "Duplicate chat from here".

## What's new in 3.8.16

### Fixed

- Closing the agents' browser window now keeps it closed for the rest of that request or task; it no longer pops back each time the agent opens a page, and it hides at once even while Orb is busy.
- Orb's assistant no longer refuses resources the owner may decide on, such as files under a free or permissive licence they accept; it does the work and notes the attribution.
- A task's isolated copy of a project with very long paths (Android builds) is removed by git without an error.
- After sleep, Orb's windows are repainted instead of staying black; after unlocking, they are refreshed.
- A Cursor task that fails because Cursor is not signed in now says so and where to sign in, instead of just ending blocked.
- Shutting Windows down no longer leaves a false "Orb has stopped" error in the log.

## What's new in 3.8.15

### Changed

- With Windows in its dark theme, Orb's windows cast the same soft shadow as other windows instead of a heavy dark one.

## What's new in 3.8.14

### Fixed

- Codex commands written in the quoted PowerShell form are no longer falsely refused, for example a search of one
  named file, or a search pattern containing a pipe or a bracket.
- A command Orb refuses to Codex no longer ends the turn: Codex is told no and carries on. The turn still stops if the
  command runs anyway or Codex never asks about it.
- A task whose turn Orb stopped now ends blocked, waiting for your review, instead of done, and the tasks that depend
  on it do not start.
- Installing over an earlier version removes the app files older versions left behind, also after uninstalling and
  installing again.

## What's new in 3.8.13

### Security

- **Secrets saved for agents now need the master password.** Windows Hello, a phone approval and the recovery code no
  longer open or save them. Secrets saved by an earlier version are sealed at your next correct password. If you set a
  new password without the old one (forgot or reset), they are deleted, Orb names them, and you type them again when an
  agent asks.
- **Breaking: agents no longer receive a secret handle.** An agent names one command, the private card shows it (program,
  arguments, folder and how the secret is passed), and Orb runs it itself without a shell, in a clean environment, with
  time and output limits, returning only output with the secret hidden. The command you approve receives the secret, so
  check it before you send it. A read-only chat cannot run one. `orb_request_secret` now takes the command and
  `secret-run.mjs` is gone.
- **Codex asks Orb before every command and image read**, even if your own Codex rules would allow it. Interactive
  terminal sessions are disabled for Codex, a check that fails to run stops the turn, and Orb warns in the chat when
  your Codex version or configuration cannot be checked this way.
- **Public sites cannot reach your local network through the agents' browser.** Requests from a public page to local
  addresses are refused before they are sent, and a public name that later answers from a local address closes the page
  and stays blocked.
- **Stronger rule for new master passwords.** Only spaces, hardly any different character or a run such as 1234567890
  is refused. Existing passwords keep unlocking.

### Changed

- The agents' browser sleeps when nobody needs it: pages are hidden and then suspended at the end of a turn or while
  waiting for a permission, and wake on the next use, so they stop using the processor and graphics.
- "Start test" asks you to confirm before it spends your subscription, and no longer changes your settings.
- Manual backups are no longer deleted by the daily pruning: the newest 10 are kept besides the daily, weekly and
  monthly slots.
- Clearer first-run texts: the tour, the first screen and its suggestions, and invalid project names are reported while
  you type.

### Fixed

- A restore that fails midway rolls back the database and folders completely, and names anything it could not put back
  and where it is.
- An edited message that cannot be sent leaves the chat as it was and keeps your text for another try.
- A turn ends only once the agent's output has arrived, so a usage limit printed on the way out marks the account as
  exhausted.
- An interrupted master password change no longer loses the secrets saved for agents.
- Failed image edits, terminal and tool checks, whiteboard saves and dictation now say what failed, and dictation no
  longer leaves the microphone open.
- A browser page that cannot be woken or was closed fails at once instead of waiting for a timeout.

## What's new in 3.8.12

### Added

- **Uninstall and reset from Settings › Data.** Tick what to keep (chats, settings, journals, phone link, vault,
  backups, mini-games, projects) or use a shortcut ("Keep everything", "Keep only projects", "Delete everything").
  Orb shows the reviewed plan with sizes before deleting anything, sends project folders it created to the Recycle Bin
  and never touches the backup folder you chose. A signed journal lets a cut-short deletion finish or report at the next
  start, and the installer only purges data when Orb asks for it, never on an update.
- **Ask before adopting old data.** After a reinstall Orb asks whether to recover your earlier chats and settings or
  start from scratch; starting from scratch keeps the old data aside instead of deleting it.
- **Optional uninstall survey.** Say why you leave in one line; it opens a prefilled GitHub issue that you send
  yourself.
- **Move a chat to a separate copy in the middle of a conversation, and back.** From the menu, Ctrl+K or the agent's
  own proposal card. Orb takes a photo of the folder before every turn so it knows which files belong to the chat, shows
  what it will carry, leaves your own changes where they are, and the agent continues the same conversation. Joining the
  copy back has its own undo.
- **Configurable dictation.** Choose Windows voice typing, Handy or a local Whisper for the microphone button; a missing
  engine falls back to Windows.
- **Rewritten Android texts and tutorials.** The phone app follows the same style guide as the desktop, and the desktop
  now has 24 guides covering what was added since 3.8.8.
- **Folders created by Orb are marked**, so uninstalling only offers to delete those.

### Fixed

- A stopped delete no longer restores what it had already deleted, and it is asked about before the welcome instead of
  looping.
- A move to a copy refuses to start while an earlier one is unresolved, and undoing one keeps your edits and the chat's
  work.
- Dictation detects engines by file only and skips `cmd` and `bat` shims.
- The ready timer of a move to a copy stops when the chat list opens.
- Android calls the journals "Bitácoras", like the desktop.

## What's new in 3.8.11

### Added

- **Rewritten interface texts.** Every label, message and help text follows one style guide, so wording is consistent
  across the app.
- **Settings in ten tabs.** Changes are saved as soon as you leave a field, with a "Saved" mark. The Appearance tab
  adds four new typefaces.
- **A redesigned Agents page.** Your agents are listed in collapsible cards with their tools folded away, and a gallery
  lets you add more.
- **One-click developer tools.** Install common programming tools from a fixed list through winget, and check for
  updates when you ask.
- **A fuller Usage tab.** Filters, a line chart, a limits view, a table of what spent the most and CSV export.
- **One search in the Journal**, and quick filters in Activity (All, You, Agents, Problems).

### Changed

- "God mode" is now "Expert mode", "Logs" is now "Journal" and "rails" are now "Protections".

### Fixed

- The endurance test no longer loses or duplicates events during long runs.

## What's new in 3.8.10

### Added

- **Several accounts of the same agent.** Use more than one Claude or Codex account. Each chat either keeps a
  fixed account or lets Orb choose one automatically; Orb tells you when it switches or holds a message. Every account
  has its own mark and colour in the chat box, the lists and the tasks. Before each turn Orb checks that the signed-in
  identity is the one you picked, and Usage shows each account on its own. Android shows the account mark too.
- **Windows Hello unlock.** Unlock Orb with Windows Hello instead of typing the master password, in the lock screen and
  in protected dialogs. Hello never opens agent secrets on its own: those still need the password or your phone.
- **Recovery code.** Orb can generate a recovery code that also opens your data on a new PC.
- **Approve sensitive PC actions with your phone's fingerprint.** Saving keys, connectors, restoring a backup, full
  access and answers that carry a secret can be approved from the phone.
- **"I forgot everything" recovery.** Confirm with Windows Hello and your phone, then set a new password and a new code.
- **Link a phone without the master password.** A one-time code (typed or from a QR) links a new phone; the PC shows its
  fingerprint and asks you to confirm the phone's name.
- **Android app lock bound to a Keystore key.** On Android 11 and later the lock opens only through a key kept in the
  phone's secure hardware, with your fingerprint, face or screen lock.
- **Tailscale in Settings › Devices.** A new card installs and signs in to Tailscale and lists the devices on your
  tailnet. On Android, "Find my PC on Tailscale" fills in the address once you type the PC's name.
- **Real reasoning levels for each model**, from the agent itself (Claude Low to Max, Codex Minimal to Extra high), and an
  option in Settings to hide "Recommended" and the model guide in the picker.
- **New chat in one click**, plus a search row in the sidebar. "New chat" and Ctrl+K open a project picker with search,
  arrows and Enter.
- **Undo shows what will happen.** The dialog lists how each file ends up, with a diff per file, and refuses to run if
  anything has changed since.

### Changed

- The option you chose is highlighted in menus, lists and sheets, on the PC, the phone web and Android.
- The mobile web app resumes the live stream and resends lost requests like the Android app does.

### Fixed

- Codex recovers from a lost thread instead of failing the identity check.
- A chat that switches account keeps its context.
- A newly linked phone never receives events from before it was linked.
- Going back to 3.8.9 keeps your settings readable, also with the new reasoning levels.

### Security

- Fixes from an internal security review: stricter checks around recovery codes, backup phrases and approvals, no secret
  phrase sent to the phone, undo no longer overwrites a file changed meanwhile, and a limit on link-code attempts per
  address.

## What's new in 3.8.9

**A phone link that mends itself.** If the connection between the phone and the PC drops, it comes back on its own, also
when Tailscale starts late or after the PC wakes from sleep, and the phone says what is wrong after 30 seconds instead
of staying silent. "This phone" and Settings › Devices show how each way in (Wi-Fi, Tailscale) is doing and when it last worked.
Messages are neither lost nor sent twice when the link comes back: the phone resumes the live stream where it stopped
and an answer that got lost is asked for again, not repeated.

**Safer by default.** Windsurf and Zed are only opened when they carry their own publisher's signature. Undo works on
tasks that were launched again. A scheduled task that was never approved needs what you saw to run, and "accept" only
takes the point and the run the report shows. A hand-over that stopped half-way shows what is left, and can be undone
or tried again from the PC and from the phone. A fake PC on the same Wi-Fi can no longer unlink the phone or move its
clock.

**Android.** The line that shows the agent is writing no longer overlaps the finished answer, the text box sits right
above the keyboard, the icons of the system bar are readable in the light theme, and the app declares the local network
permission that Android 16 brings.

**Starts lighter.** Orb shows its window only once the interface is drawn, so there is no black window, and it loads
the English texts only when they are used. It reaches the main screen about a tenth of a second sooner than 3.8.7.

**Smaller fixes in the app.** Tetris keeps a held direction moving while a piece turns. Places that do not fit go
behind the "more" button, and the places row has an even gap. Menu separators, repeated titles and the "Worktree"
tip are tidied up, and the chat title stays centred. The theme thumbnails are back in Settings, and "More options"
appears once in General. Mini-games are larger and the game is the main thing in each window, also full screen. The
Orchestrator icon is back in the composer, a new chat has the full permissions menu, completed chats are kept in one
place and fade out, the agent line shows only where agent or model change, and the pause-all button appears only
when several agents are working. Everywhere the app says "agent" instead of "brain".

## What's new in 3.8.8

**Adaptive music.** The background music of the Windows app can now be made by Orb itself as it plays: endless, with
no audio files and no connection, and it follows what happens. It rises while you type and while the agents work, and
it marks an error or a job well done. Four styles (Mist, Neon, Ivory and Orbit); the headphones in the sidebar turn
it on and the button next to them changes the style. In Settings › Appearance you choose the style and the volume,
turn "Music that reacts" off to keep one intensity. As before, it is off until you
turn it on, stops when Orb locks and pauses while the window is hidden.

**Music for each mini-game, made as you play.** The eight mini-games no longer download a track: Orb makes their music
the same way, each with a character of its own (a quiet piano for chess, a dark march that speeds up as the invaders
come down, fast electronic music for the runner) and following the game. It rises as the game gets harder, marks a
good move and darkens when you lose a life. The music button of the games window and the volume in Settings work as
before.

**A new interface.** Every screen of the Windows app has been redrawn. There are six themes: Default (with six
palettes: Graphite, Ocean, Forest, Grape, Ruby and Sand), Glass, Orb, Vaporwave, Candy and Retro. Glass is light only and
Retro is dark only. Unless you choose light or dark, the app follows Windows. Only the Orb theme shows the robot.

**What moved.** The technical options the new screens do not show up front are still there: they live in each row's
"⋯" menu or under "More options" at the end of each settings section. For example, the tab and shortcut settings, the
Trash, the local MCP server and the usage tables per model and project are now under "More options", and "Copy" in the
logbooks is in the header's "⋯" menu. Nothing was removed from those places.

**What is gone.** The Professional, Graphite and Palettes themes: whoever wore one now has Default (Palettes picks the
closest of the six palettes), and Cloud is now called Candy. Density, chat width and text size are gone; their values
are fixed, and the zoom of the whole app (Ctrl with + and −) is what remains to make everything bigger or smaller. The
theme built from your own colours is gone too, and the 28 palettes are now six. Code fonts and colours that no longer
exist fall back to the nearest one that does. The little arrow that opened the sidebar's footer, the list of subsections
in Settings and the Orb icon in "About" are gone as well. The free background tracks are gone: a profile that had them now plays the
adaptive music. The mini-games' free tracks and their credits in "About" are gone too; the ones already downloaded to a PC
are not deleted (`core\herramientas\musica`, safe to remove by hand).

**Chat and tasks.** The chat shows unread marks (and "Mark as unread"), the live branch of each chat and closed pull
requests. A side panel has three tabs: Details, Changes and PR. Every turn that changed files ends with a card that
lets you review them or go back. The assistant chat takes attachments and shows turns that were stopped. A task's
changes can be read unified or split, before or after, with comments on a single line.

**Projects.** A project has its own page with Summary, Tasks, Git, Logbook and Chats. You can create an empty folder as
a project, move a project to another category, filter pull requests (with their checks), sync a branch (it only fetches
and either fast-forwards or pushes, never forced and never while agents work there) and add a signed entry to the
logbook by hand.

**Schedules.** A schedule can now run monthly (a month without that day runs on its last day) and in a time zone of its
own, and one dialog creates and edits all of it, including the permission its runs have. From a phone or an agent a
schedule can only be made stricter, never looser.

**Whiteboard.** A new toolbar and a general note about the whole drawing that the assistant reads as your own words.
The drawing fonts come with the app, so the whiteboard never asks the internet for them.

**Agents and usage.** Today's spend is shown, and Orb can warn you before the usage brake stops the queue. You can sign
an account out, check which version of each agent and tool you have against the newest one, and choose whether Orb
switches to another account when one reaches its limit (it still does, unless you turn it off).

**God mode.** Full git: list, switch and create branches, save with a message and undo the last save (only when it was
not pushed, is not a merge and is not the first one). It refuses while an agent works in the project. The terminal docks
under the chat with tabs and only runs what you send with Enter. You can also create a new file, and each project has its
own skills and connectors: one can be kept for some projects only.

**Master password and lock screen.** The lock screen says when and why Orb locked (idle, by hand, Windows locked or the
PC went to sleep), lets you show the password for a moment, tells the real wait after the free tries and lets you use the
recovery code right there; that sets a new password and unlinks every phone, and the screen says so. When you create the
master password, Orb gives you the recovery code at that moment. Behind the lock there is only an outline of the app,
never what was on screen. In Settings › Data, "Start with a new key for this PC" asks for the master password, applies
when Orb restarts, keeps the old key and lets you go back to it.

**Opening an editor.** Before "Open in" starts VS Code, Cursor or a JetBrains IDE, Orb checks that the program carries a
valid signature from its maker. For Windsurf and Zed it checks that the signature is valid, not yet who signed it. It
checks the program that is started, not what the editor loads afterwards from its own folder.

**Plain words.** Activity and history no longer show internal names or JSON: every event is told in plain words, and the
original line is still there when you hover it or copy it.

**Android app.** The phone app follows the new design.

- One theme, "Default" (the former Grafito), with six palettes and a light, dark or system mode; the Órbita and Cristal themes, the wallpaper colours option and following the PC's theme are gone, and saved preferences migrate to Grafito keeping the mode.
- Orb UI 2.0 components across all six palettes (bars, buttons, switches, chips, rows, sheets, dialogs, snackbars, project dots, agent marks); titles in Outfit.
- Chat list redrawn: PC and link state in the header, search field, four filters, foldable groups, a Completed group, swipe to read or archive with Undo; search opens tasks and projects.
- Mute a chat for 1 hour, 8 hours or for good; postpone to in 1 hour, this afternoon or tomorrow; mark as unread.
- New chat is a sheet; an Orbe chat starts as a draft and is created on the PC with the first message.
- The Orbe chat and the direct chat follow the new design: delivery ticks, live task cards, context bar, a "Chat con <agent>" sheet, a stopped-session card, fork from a message (PC 3.8.8) and an editable queue.
- Attach tray, @mentions of tasks, conversations and logs, the /compact command, dictation with the system recogniser (no microphone permission) and Share with Orb as a sheet.
- A connection band with a real countdown; queued messages keep the hour they were written.
- Tasks, changes, scheduled tasks, projects, menu and This phone redrawn in Orb UI 2.0; waiting reasons name a busy folder or a usage limit with its account and time; monthly schedules are shown as such; a schedule made by an assistant is approved only from a dialog that reads it again from the PC.
- Approving a task happens only on its detail screen, where everything the approval covers is shown; accepting or undoing a task only works on the run you have seen, and the PC refuses otherwise.
- The notices centre keeps its list in the encrypted database and catches up with the PC; grouped by day, swipe to dismiss with undo, a destination for every kind; task done, task held, usage limit back and update available show as system notifications; "Marcar leído" on chat notifications; with "Mantener conectado" notices keep coming after the PC was out of sight for a long time, after a reboot and after an app update.
- This phone shows the PC, the key fingerprint and the route with latency, and the real state of notifications, camera and battery saving (reread when you come back from Settings); the notices switch is on only when a notice can arrive; three lock-screen options; each channel opens its system settings; the app lock offers on exit, 5 and 15 minutes; unlinking says everything it erases.
- First run redrawn: welcome, QR scanner (CameraX and bundled ZXing, no Google services; camera asked only when the scanner opens), a step to compare the PC's key fingerprint before the master password, linking steps and a prompt before the notifications permission.
- Full-screen "can't reach your PC" page with the last connection, a real countdown, read-only saved chats and linking with another PC; an update page that opens the download page in the browser (the app neither downloads nor installs) and opens from the version notice.
- Saved chats open as a clean read-only page when the PC is unreachable; a message that fails to send is announced inside the open chat.
- Lock screen, expired code, public address, deleted chat and unsent message redrawn.
- A test pins the exact list of permissions; the reply button of a notice works on Android 11 and earlier.
- Usage and agents redrawn: the current window and when it returns, per-account bars that turn amber from 85 %, history and model guide as sheets, detected agents with their state; history shows real spend per day with no invented percentages; the full spend card is under More options.

**Engine, for the phone.** `inbox.mute` takes an optional `until`; chat rows report what a working chat is doing; `chat.queue` and `chat.editQueued`; `sessions.fork` takes `from`; `projects.list` can report branch and uncommitted count; `notes.list` and four new phone notice kinds; the phone no longer receives a task's approval hash and signature. `tasks.undo` refuses a call from anywhere but the PC window (or with no principal) when the final snapshot is missing or the join is unfinished, and an abandoned hand join is settled when the copy was discarded first. The PC tells the linked phones once per version when it finds an update, and the texts the engine sends to the phone follow Orb's language.

**Undo says what is lost.** When a task has no snapshot of its end, the Undo dialog in the PC window now says that the folder goes back to how it was before the task and that later changes are lost too, instead of promising to keep them.

**Safer.** A task the guard holds can no longer be accepted from the phone or a linked browser without having seen its
changes, nor through the OK to a report: that is done on the PC. "Sync", "Push branch" and creating a repository never
run a transport command an agent wrote into the repository's git settings, and the guard asks before an agent changes a
remote's address, a push redirect or a proxy there. Undo leaves alone, and names, a file you copied into the folder
after the task ended, even when the copy kept an old date. Orb does not run a Java it finds inside its own folder. On
the phone, the "Orb only" lock-screen option hides a notice's text on a locked phone whatever Android is set to show,
the master password step stays out of recents and screenshots, a refusal from the PC shows as one short line, PC paths
are hidden in every activity field, and the PC's refusals are recognised when Orb is set to English.

### Before going back to 3.8.7

Pause or delete your monthly schedules first. 3.8.7 does not know "every month" and would run them far more often than
that. It also ignores what 3.8.8 added to a schedule: its own time zone (3.8.7 uses yours) and the permission chosen for
its runs (3.8.7 uses the one in Settings).

Unmute the chats you muted "for 1 hour" or "for 8 hours" from the phone as well: 3.8.7 does not know a mute that ends
and would keep them muted for good.

## What's new in 3.8.7

**Grafito and conversation marks.** A new graphite theme (also on Android, where phones can wear it). Plain themes
silence the background music. A hover trail on the chat lets you jump between messages.

**Look and feel settings.** Density, chat width and text size, plus a theme built from a few seed colours (accent
included).

**Tabs, split view and shortcuts.** Chats open in tabs and can be shown side by side. Shortcuts live in a recorder in
Settings and are stored in `keybindings.json` in the core folder.

**Changes per turn.** Each agent turn is snapshotted; a panel shows the diff of that turn and lets you leave line
comments.

**Hand a chat to another agent.** Continue the same chat with a different agent.

**Commit, push and fix a PR.** A commit dialog, PR fix actions and a CI watch that reports on the checks. A bell notice
is raised when a PR card arrives for a closed chat.

**Chat modes.** `/goal`, `/plan`, `/review` and `/debug`. A goal that cannot start is paused, and blocked turns are
counted by kind.

**Inbox.** «Te necesita» is ordered by priority, Ctrl+Alt+A jumps to the next chat that needs you, and a summary of the
day appears on the PC and on the phone.

**Worktree per chat.** Pick Local or Worktree when you open a direct chat; each worktree lives in a folder managed by
Orb and is never removed without asking. Commit and push from such a chat act on its own branch, and copies left by deleted chats
can be removed from Settings › Data.

**Comforts.** Notes and pinned messages per chat, tool calls grouped in one line, "Add to chat" on selected text, long
pastes as a collapsible card, model favourites with Alt+] / Alt+[, Ctrl+P and Ctrl+Shift+F in the palette, a cold-session
notice for Claude, more editors in "Open in", and choice buttons in HTML pages.

**Agents from outside.** An optional local MCP server (127.0.0.1 only, off by default) lets Claude Code or Claude
Desktop create tasks in Orb with per-client tokens you can revoke and a list of allowed projects.

**History and usage.** Claude Code and Codex history can be imported as read-only chats, and usage is shown per model and
project with an hours heat map.

**Subagents, side chats and suggestions.** Subagents appear as child chats you can stop, `/side` asks something apart
without touching the history, and next-message suggestions are optional and off by default.

**Edit a message and rewind.** Edit a previous message and resend from there, optionally rewinding the files, with a
rescue copy you can always return to.

**Safer undo and rewind.** Rewinding keeps files that already existed when the message was sent, files added with
`git add -f`, and letter-case renames; renames made by the agent are undone. The guard asks again before writes to
`.git` hidden behind exclude options, and quoted text no longer counts as an order to publish.

**Android (native).** The chat list shows the priority order and the summary of the day.

**More agents (not verified yet).** Grok Build, Devin, Droid, Oh My Pi, Pi and Antigravity over ACP. Pi and
Antigravity start only at full access, and the vault key is masked in ACP answers, tool inputs and outputs.

**Android.** Only http, https and mailto links open from the chat, a busy Keystore is retried when the saved link is
read at start-up, and a plain-http 401 without credentials counts as offline. The Grafito theme is available.

**Security.**
- A one-use unlock token is spent only after the action succeeds, and only rails changes defer it.
- `htmlPages.get` is PC-only; the invoke key being injected only into the main frame is now guarded by a test.
- Phone screenshots can be turned off in Settings > Mobile.

**Smoother.** Engine events are batched for a few ms before reaching the window, and the per-call read caps of
`activity.list` are lower.

**Fixes.**
- A track that finishes downloading no longer starts after a plain theme is chosen.
- Late turn snapshots are dropped, and line comments stay out of the typed text.
- Ignored agent-key state errors are logged instead of swallowed.

New tests cover attachments end to end through the encrypted link, `orb_html_show` through a real MCP process, and tabs,
split view and themes in a headless browser.

## What's new in 3.8.6

Versions 3.8.4 and 3.8.5 were never published; 3.8.6 brings everything since 3.8.3.

**New interface: Órbita.** A redesigned look for the whole app, with its tiles, cards and scenes. The Retro and
Vaporwave themes are restyled to match, and the chat, the board and Settings share the same components.

**A native Android app.** The phone app is rebuilt in Kotlin and Jetpack Compose and links to your PC over the same
sealed connection. It follows chats, tasks, notes, schedules, projects and usage; works offline with an encrypted local
database; and shows pull requests, the PC screen (captured natively and sent sealed) and the HTML pages of a chat.
Deleting a chat or a session from the phone moves it to the trash, and the PC can undo it. Phones only send pictures;
the PC announces what it accepts.

**HTML pages in the chat.** Agents can show a page (a chart, a form, a small tool) inside the chat. It runs in a sandbox
with the internet off; «Permitir internet» turns it on for that page only. Known limit: a page with internet on can
still use WebRTC through TURN over TCP.

**Agents.** Hermes joins as an agent over ACP (off by default). Agents get tools to read, comment on and merge pull
requests, and a merge always needs your explicit confirmation on the card.

**Pull requests inside Orb.** List, read, comment on and merge a project's pull requests without leaving Orb; the merge
only applies to the commit you saw.

**Logs, Activity and Rules.** «Bitácoras» and «Actividad» read Orb's, the agents', the user's and the app's logs on
demand, and record your own actions with before and after. «Normas» lists the persona, brief and briefing texts (now
loaded from `core/normas` and included in backups) and the safety rails, with cards, a rule editor and a «removed» group.
A paused rail lifts only its own block.

**Safer rails.** Changing a rail value or a shipped rule asks for the master password every time, and cancelling undoes
the control.

**Smoother.** The engine sends its events to the window in batches from a thread, the projects API loads GitHub lazily
and the task board shows from a cache first. Several load-sensitive tests were relaxed so the suite fails less by chance.

**Fixes.**
- The guard keeps asking about `git clean -x` and keeps password vaults closed when a rail is paused.
- `activity.list` rejects forged cursors, and PC paths stay off the phone.
- Usage history counts days by calendar date.
- Scheduling a task lets you pick agent, model, date and time.

## What's new in 3.8.3

A stability release: no lag, smoother animations, fewer interruptions.

**No more lag.** The engine no longer blocks while idle (a background check started a PowerShell process every 1.5 s
for each finished task). Your messages show at once, answers start sooner and typing stays smooth while an answer
streams.

**Answers type themselves.** Orbe's and the agents' answers appear as if typed, at a pace that follows the stream,
without cutting words, accents or emoji. Old chats open complete; «menos movimiento» shows text at once.

**«Auto» mode.** A new «Auto / Preguntar» switch. In Auto, agents work freely inside the project (edit, delete,
install, local git), with a snapshot first so «Deshacer» brings everything back. Orb still asks before publishing or
pushing (unless your message asks for it), writing outside the project, sending data out or changing the system, and
always blocks Orb's own data, your credentials and other projects' secrets. Tasks no longer wait for approval just
because they mention words like «token».

**Queue and approvals explain themselves.** Queued tasks say why they wait («En pausa · Reanudar», «Espera a #3»),
held tasks show what they did with «Aceptar» and «Deshacer», and «Iniciar de todos modos» works while paused.

**Smoother animations.** Clouds, the robot's eyes, Retro, Nube and Vaporwave scenes now run on the compositor: same
look, much less work for the window. No animation was removed.

**Fixes.**
- Updating from the app never hangs on the pre-update backup.
- Music plays again, and the attachment viewer plays audio and video.
- Orb checks whether Flutter, the Android SDK and Java are really installed and says so.
- Cursor is no longer relaunched on every start; the chat no longer switches project by itself.
- Logs keep long lines whole; journals are read by whole entries.
- A corrupted secrets file is reported instead of being overwritten.
- Many fixes for stuck tasks, lanes and joins, and for agents' instructions that contradicted each other.
- Security hardening of the guard (Windows path tricks, hidden pushes, git hooks and filters).

**Under the hood.** The code is reorganised into clear layers (`docs/ARCHITECTURE.md`), with tests that keep the
structure and every public method in place.

## What's new in 3.8.2

**Full PC access, with your password.** In a chat without a project, the permission selector offers «Acceso total al
PC»: the agent can work outside `C:\Orb`, use the terminal and Orb's browser. It asks for the master password, lasts
until you set the chat back to «Solo lectura» and goes away when Orb locks. Orb's data, its secrets and your protected
items stay closed. «Acceso total» in project chats now works the same way.

**Test Android apps from Orb.** Orb brings its own adb (downloaded and checked the first time it is needed). Pair your
phone over wireless debugging with a QR code in Settings › Android, or start an emulator already installed on the PC.
In a chat with «Usar mi móvil Android», agents can install an APK, take screenshots, tap and type, read logcat and open
the app.

**Attach any file.** «Adjuntar» takes pictures, videos, PDFs, documents and more (up to 10 files of 100 MB each), and
every agent can use them: videos arrive as frames, documents as their text. «Capturar ventana» attaches a picture of
any window, and attached PDFs and pictures open inside Orb.

**Dictation.** A microphone next to «Enviar» opens Windows voice typing.

**Usage.** Reload your plans' usage from the usage panel, and open the new «Uso» page: cost and tokens by day, agent and
model for the last 7, 30 or 90 days, and each plan's limits with an even-pace mark.

**Chats.** Snooze a chat until a time, rename it from the list's ⋯ menu, continue a direct conversation with another
agent, and type `/clear` or `/compact`. The chat bar keeps the bell and pause, and everything else moves to its ⋯ menu.
Messages show their time on hover and the cost line can be hidden (Settings › Appearance). Formulas and Mermaid
diagrams render in messages, and Claude and Codex subagents show as folding rows.

**Tasks and schedules.** A finished task lists the files it changed, each with its diff. Schedules can run once at a
date and time, or always in the same chat.

**Search and Ctrl+K.** The sidebar search also finds tasks by what they say, and Ctrl+K opens a palette to jump to
chats, tasks, projects and Orb's screens.

**A terminal under the chat.** A direct conversation's ⋯ menu docks your own terminal under it, in its folder. Command
blocks in the chat get «Pegar en el terminal», which fills the line and never runs it for you. Ctrl+J still opens your
usual terminal.

**The agents' browser.** Point at an element of the page to add it to your message, and record what the agent does as a
video saved with the chat's attachments. Every agent, Codex included, uses Orb's browser, which keeps away from your
protected sites; Claude in Chrome is no longer started.

**Secrets on a private card.** An agent can ask for a token or a password. You type it on a card that only this PC
shows; it reaches one command and never the chat, the logs or your phone, and you can keep it in the vault. Orb never
asks for your master password there and refuses it if you type it.

**«Cristal» theme and music.** A new glass theme built on Profesional, with no animations. On Windows, optional
background music for studying or coding and music in each mini-game, off by default and downloaded the first time you
press play.

**Settings.** Clearer, shorter texts everywhere. GitHub, the version and the licence are back at the foot of the
settings list. Linking a device now chooses phone or browser and Tailscale or local network inside the QR dialog.

**Smaller things.** F5 reloads Orb. The first-run welcome opens maximised and without scroll bars. Dragging and resizing
the window is smoother. Linked phones say «El PC necesita atención» when updating Orb's data failed on the PC instead of
showing it offline. Tooltips stay whole at the window's edge, and chat avatars with four or more agents fit.

**Fixes.** No more «(2)» copies of project logs, and a `BITACORA.md` that a project brings is merged once into its Orb
log. Stronger permission guard (local network shares, drive aliases, elevation and copies of a protected folder's
parent are blocked) and adb checked before every use.

## What's new in 3.8.1

3.8.1 is the first public release of Orb 3.8: it includes everything listed under 3.8.0 below, compared with 3.7.

**Breaking changes.**
- **Backups made before 3.8.1 can't be restored**, including those made by Orb 3.7. Make a new backup after installing.
- Key files from Orb 3.8.0 test builds are not opened: Orb offers «Empezar con una clave nueva» and deletes nothing.
- **A clean install is recommended**: install 3.8.1, create your master password and link your phone again.

**A lighter desktop app.** Orb no longer runs on Electron: it is built with Tauri 2 and uses Windows' own WebView2.
The download is smaller and the agents' browser runs in hidden WebView2 pages.

**The Android app, rebuilt.** Built with Tauri 2 as well, about half the size. From a notification you can reply,
approve or reject without opening the app, also when it is closed (only with the phone unlocked). Links open in the
phone's browser.

**Secrets guarded by Orb itself.** The master password, Orb's secrets and this PC's key are opened in a separate,
locked-down vault inside the Orb program, not in the engine that runs your agents. Connector keys go straight to the
connector that needs them, and the phone's link check happens in the vault too.

**Lock when idle.** Orb locks its window after a time without use (5, 10, 15, 30 or 60 minutes; 15 by default, in
Settings › Data) or with «Bloquear ahora», and asks for the master password to come back. Agents, schedules and the
phone keep working, and notifications hide the agents' text while Orb is locked.

**Core data guarded by the master password.** Agents can't read or change `core` (including its data) or your
`personal` folder without your password; only the tool folders stay open to them.

**Smoother and lighter.** The robot only floats when something is happening, the animated backgrounds cost much less
GPU (the «orb» clouds run at 30 fps, Vaporwave's floor moves on the compositor), live task bars stop polling when the
window is hidden, and screens with many chats, tasks and projects are faster. Chat avatars show the agents working in
them.

**Fixes.** Restoring a backup on another PC keeps your recovery code working; starting with a new key never deletes
an unused key file; the agents' browser blocks Orb's own ports whatever host name points to this PC; skills and MCP
servers are checked before they are used; deleting a project is safer.

**Gone for now.** Orb Light (the portable version) and the Linux desktop app. Linux will come back in a later version.

## What's new in 3.8.0

**Orb is a multi-agent coding app again.** 3.8 goes back to what Orb is for: one app on your PC that coordinates the
AI coding agents of your own subscriptions (Claude Code, Codex, Cursor, Gemini CLI, OpenCode, Qwen Code, GitHub
Copilot), with the orchestrator, manual mode and God mode. One PC has one owner, and your phone links straight to it.

**Removed.** These features are gone: bots, bot groups and their memories, reminders, Casa (Home Assistant),
Optimus and the Open Control Edge bridge, Orb Server (and its browser, password vault and administration), links
between Orbs, Orb Terminal, bot replicas, the Connections panel, several users per Orb (Admin / Users, PINs and the
phone lock), lending accounts, sharing projects, «Mover a otro PC» and the «Orb | Bots» switch. The God mode terminal
(Ctrl+J) stays. To move to a new PC, restore a backup there with your recovery code.

**What happens to your 3.7 data.** The first time 3.8 opens, before changing anything, Orb makes a full copy of the
3.7 database (`core\datos\orb-pre-3.8.db`) and an archive you can read (`core\archivo-3.7\`): your bots with their
conversations, memories and reminders, and each other user with their conversations, tasks, projects and devices.
Then it removes them from the live data. Your own chats, tasks, projects, schedules and accounts stay as they were.
If the update cannot finish, Orb does not run on half-updated data: it shows what happened, where the copy is, and a
«Reintentar» button. Other users' signed-in agent sessions are deleted (they sign in again on their own Orb); the
archive and the copy are included in your backups. Settings › Data › «Datos de Orb 3.7» shows how much they take and
deletes them when you no longer need them. If you used Home Assistant, revoke the token you gave Orb.

**A new workspace: `C:\Orb` with `core`.**
- The workspace is `C:\Orb` by default: a hidden `core\` folder with everything Orb needs (settings, database, logs,
  MCP servers, tools such as adb, sealed secrets) and the categories `windows`, `linux`, `ios`, `android`, `web` and
  the new **`multi`**: a multiplatform project in one repository, with a folder per platform and `compartido\`.
- Updating from 3.7, Orb's own data (`.orb`, `orb.json`) moves into `core` by itself. For your folders (`bitacora`,
  `android\adb-tools`, each folder of `mcp-servers`) a new «Ordenar carpetas» screen shows what it would do and moves
  nothing until you choose; an MCP server you wrote becomes a project, never part of `core`.
- Agents are kept out of `core` (a `bitacora` moved there can still be read by them). If it is deleted, Orb restores what is missing from the latest backup (only `core`,
  never your projects); if there is no backup, a screen explains your options.
- Backups now live outside the workspace, in `%LOCALAPPDATA%\Orb\copias` (or a folder you choose, never inside the
  workspace). The ones 3.7 made are moved there.

**Master password.**
- New installs create one in the welcome; an updated Orb asks for it once. At least 10 characters, with a strength
  meter and a clear warning: **it cannot be recovered**.
- It seals Orb's secrets (MCP connectors' keys, the keys for your phones) in `core\secretos`; they no longer sit in
  clear in `orb.json` or the database. On this PC they open on their own; on another PC or Windows user, Orb asks for
  the password.
- Opening `core`, restoring a backup, making a new recovery code, signing a device out and changing protected settings
  ask for it. Settings › Data › «Contraseña maestra» changes it; «He olvidado la contraseña» needs your backups'
  recovery code, or starts the secrets from scratch (your backups are not touched).
- Wrong attempts make Orb wait longer each time, and the app tells you after 5 in a row.

**Magic Link, phone only.**
- Magic Link links your phone (the Android app, or a phone browser over Tailscale's secure address) with this PC and
  nothing else. The phone checks the PC's fingerprint and asks for your master password; it proves it knows it without
  ever sending it, and the PC proves it is really your PC.
- **Re-link your phones:** phones linked in 3.7 are unlinked once when 3.8 starts. The 3.7 Android app cannot link
  with 3.8 («Actualiza la app»): install the 3.8 APK, then link again.
- The password is never typed on a page without encryption: a phone browser over plain home Wi-Fi does not link (use
  the Android app or Tailscale).

**On the phone.**
- The status bar no longer covers the top of the screen, the tab bar no longer hides the end of lists, and it hides
  while the keyboard is up.
- The Android back button works: it closes sheets and menus, goes back to the list and, on Chats, leaves after a
  second press.
- When your PC is off or unreachable, the app says so, shows when it last connected and retries on its own; a saved
  screen that no longer exists opens the chats instead of a blank page.
- Tasks and projects read better at phone size: filters that wrap, two-line titles, details on their own screen and no
  Windows paths.

**Security.**
- A single, small permissions module for one owner: the PC window can do everything; the phone has a closed list of
  actions (no settings, accounts, backups or `core`); agents act only on their own conversation and tasks.
- Each agent process gets its identity from the engine by a one-use ticket over a local pipe. Agents never see Orb's
  keys or the connectors' keys in their command line, environment or logs.
- Project settings can no longer weaken the guard: Claude ignores a project's permission rules and its hooks, risky
  `.claude/settings*.json` keys mean Claude starts without them (with a notice), and writing those files asks you
  first. Cursor's project hooks and allow lists are paused during Orb's turns.
- Connectors launched through Orb on Windows get their arguments exactly as written (no `cmd.exe` quoting tricks).
- The phone never receives paths of your PC.

**Other.**
- Projects: linked folders that no longer exist drop off the list, and same-name projects in two categories read
  «name (web)» instead of «name (2)».
- «Cosas que nadie toca» asks before removing a default entry and can restore the defaults.

**Upgrading from 3.7.**
1. Update the PC app as usual (Orb makes a backup first). On first start it migrates your data and may show
   «Ordenar carpetas»; then create your master password.
2. Install the 3.8 Android app and link your phone again with Magic Link.
3. Optional, later: delete the Orb 3.7 data from Settings › Data once you have checked everything.
4. If you ran Orb Server or Orb Terminal, uninstall them: 3.8 does not use them.

## What's new in 3.7.0

**Orb Server.** The always-on side of Orb is now **Orb Server**: a small, separate Linux product that keeps your bots running around
the clock, while projects and coding agents stay in the app on your PC. How it works: `docs/SERVER.md`.

- **Add it with one command:** Magic Link › «Añadir Orb Server» shows one line to paste in the server's terminal. It
  checks what it downloads, installs a service that starts with the machine, and links the server with your app. A guide
  then walks you through the rest: the server's Claude or ChatGPT sign-in, where each bot runs, who is who, passwords and
  the browser.
- **Small and on demand:** a ~50 MB download and one process when idle. Claude and Codex are fetched from their official
  packages the first time a bot needs them, and the browser only while a bot is using it.
- **Upgrading from 3.6 or earlier:** the installer makes a backup and moves everything to `~/orb-server` in place; your bots,
  linked phones and Orbs stay as they were.
- **One home per bot:** every bot lives either on your PC or on the Server, with a read-only live copy on the other
  side. «Pasar al PC» / «Pasar al Server» moves it with its memory, routines and reminders. If the Server is off, the PC
  can take over and catches up when it is back.
- **Phones follow the Server:** once the Server is linked, your phones talk to it directly and come back to the PC if
  you unlink it. Unlinking asks what to do with the bots that live there.
- **The Server's browser:** bots on the Server can browse with a real browser, one profile per user. «Ver navegador del
  Server» shows it live, and when a page needs a person (a CAPTCHA, a code) the bot asks you with «Necesito que lo
  hagas tú». Bots browse at a human pace and ask before repeating the same risky action many times. Password and
  one-time-code fields never reach the AI.
- **Password vault:** connect a Bitwarden or Vaultwarden account made for Orb (Magic Link › Orb Server ›
  Contraseñas). Bots with the «Contraseñas» tool sign in to websites without ever seeing a password: Orb Server types
  it only into the matching site and asks you the first time.
- **Server administration:** a short list of actions (restart a container or service, clean logs or the package cache)
  that bots can only propose and run after you approve the card.
- **Self-updates:** Orb Server updates itself within 3.7.x from signed releases, with a backup first and an automatic
  return to the previous version if the new one is not healthy.

**Everything else.**

- **Conexiones:** one list of everything linked to your Orb (Server, other Orbs, phones, browsers, terminals, SSH tunnels,
  Android over Wi-Fi, the vault, Tailscale, accounts and live browser views), each with a status dot and actions.
- **Orb for Linux desktops:** the same app as on Windows, as an AppImage (updates itself) or a `.deb` (tells you about
  new versions), for x64 and arm64. Ctrl+J opens your system's terminal or the one you choose, and «Abrir en» finds
  Cursor and VS Code. How to install, update and uninstall: `docs/LINUX.md`.
- **PC Monitoring and Opti Bot are now a bot's tools:** the "Monitoring" screen is gone. Give any bot the new
  "Computer" tools (or create one from the "PC maintenance" template) to check the PC's health, temperatures, network,
  startup programs, antivirus and Orb's backups; scans, cleaning, closing a program or removing it from startup are
  still proposed on a card and only run if you approve (Windows asks for administrator rights for that action alone).
  Opti Bot's old conversation stays, archived.
- **Open Control Edge and Optimus:** if Open Control Edge is installed on a Windows PC, Orb creates the «Optimus» bot
  once, with read-only access to its readings on every linked PC and alerts when a limit is crossed. Delete it and it
  doesn't come back; turn it off in Settings › Advanced › Tools.
- **The 3.5.1 welcome is back:** the assistant's name, what to call you, the install folder and «Preparando tu PC»
  with each agent's official installer. Templates ("My business", "My home", "Development", "PC maintenance") move to
  «Nuevo bot».
- **Security:** linked Orbs only touch the bots of the users they serve; a shared bot browses with the profile of the
  person talking to it and only its owner's passwords can fill it; agents on Linux run without the ability to gain
  privileges.

**Before the first signed release:** the release key must exist (`npm run release:keygen`, once, on the maintainer's
PC). Until it is built into Orb Server, Orb Server doesn't update itself: update it with the app's install command or
`npm run servidor:instalar`.

## What's new in 3.6.0

**Users.** One Orb for the whole household or a small team: each user has their own conversations, bots, projects,
reminders and accounts, and sees only their own things and what others share with them. If only you use your Orb,
nothing changes and there is nothing to set up.

- **Two kinds of user:** the **Admin** (manages the Orb) and **Users**. The admin sees everyone's name and how much
  they used, never what they wrote or what their bots do.
- **Welcome wizard:** three questions, one per screen: your name, whether anyone else will use it, and what for
  ("Coding", "Business", "Home" or "Later", each with its starting bots). Backups are on from the start; the recovery
  code is suggested later in the app, and using Orb away from home is explained when linking a phone.
- **Switch user and lock:** with two or more users, the bottom of the sidebar shows who is at the PC (on the phone,
  the top of "More"). Switching asks for that user's PIN, and you can lock the window. The phone and the Android app can ask for the PIN too (or the fingerprint).
- **Settings › Magic Link › Users** (admin): add users, rename them, choose what they may do, reset a PIN, pause their
  bots, sign out their devices. **My profile** (from the user menu): name, language, time zone, PIN, what notifications
  show, your accounts, your devices, and exporting or deleting your data.
- **Simpler Settings:** six sections — General (with Appearance and Updates), Magic Link (Users, Devices, Linked Orbs),
  Agents and usage, Data, Advanced (Tools, God mode, Monitoring) and About.
- **Message box:** the project picker with one suggestion next to it at a time ("Compact" when the conversation is
  getting full, "Start test" on the day's first new chat); the reasoning is a brain button (Low, Medium, High and, for
  models that support it, Extra), and the orchestrator is an icon with a small switch. On the phone it fits on one line.
- **Compact:** a long conversation can be summarised to continue with more room, with the agent's own compaction
  (Claude Code and Codex); the history in Orb is kept.
- **Magic Link asks "For which user?"**: a phone or browser is linked to one user, and the list of devices is grouped
  by user.
- **Sharing:** share a bot, a group or a project with someone to view, to talk or to edit. What others share with you is
  under "Shared with me".
- **Own accounts:** each user signs in to their own Claude or Codex account by default. The owner of an account can
  lend it to someone with daily caps, a reserve, an end date, and for bots, Orb mode or both. Personal subscriptions
  may not allow serving other people: check your plan's terms before lending.
- **Usage:** "Who spent what" shows the admin each user's totals for today and the last 30 days.
- **Settings › Data:** encrypted backups every day (and before every update), the recovery code, restoring a backup,
  and moving your Orb to another computer.
- **Time zones:** reminders and scheduled tasks ring at the wall-clock time of each user's zone, also across summer
  time changes; a late one says how late it is.
- **Android app:** speaks the new protocol and asks you to update when the Orb needs a newer app, shows who it is
  signed in as, can lock with your PIN or fingerprint, and schedules notifications for your upcoming reminders on the
  phone itself.
- **Security:** every request is checked against the user who makes it, on every channel (window, phone, browser,
  terminal, linked Orbs and agents' tools); notifications and live updates reach only the users they are for.
  Update every Orb, the Android app and the terminal: older ones keep working only for the admin.

## What's new in 3.5.1

A security update. Update every Orb, the Android app and the terminal.

- **Security hardening of linking, approvals and bot tools.** When you make a link code you now choose what it is for
  (your phone, a browser, another Orb of yours or a terminal) and whether that device may approve what the bots ask
  for. Each card shows who answered it.
- Linking by short code shows the Orb's fingerprint on both screens. For browsers, use the Tailscale (https) address;
  plain Wi-Fi is for the Android app and the terminal unless you allow it in Settings.
- If you had linked another Orb before, confirm it once in Settings › Magic Link.
- On the server: `orb-nucleo dispositivos`, `orb-nucleo quitar <id>` and `orb-nucleo enlazar --admin`.
- Deleting a bot also removes its memory. Notifications can hide their text on the lock screen (by default, the bots').

## What's new in 3.5.0

One Orb of your own and many windows: the laptop writes code, the home server runs your bots around the clock, and the
phone or terminal lets you talk to all of it from anywhere.

- **Bots mode:** at the top of the menu you choose between **Orb** (coding) and **Bots** (your daily life). Create as
  many bots as you like, each with its own role, brain (the agent and model you choose), tools, routines and memory. You
  can mark one as the boss so it shares out the work among the others, and set up groups. Orb ships no ready-made bots:
  you create them.
- **Nothing is sent, bought or booked without your OK:** bots prepare, and you approve with a card. You write the golden
  rules yourself in Bot settings.
- **Reminders, email, calendar, web, home (Home Assistant) and server:** tools you turn on per bot.
- **Magic Link:** link your phone, another computer, the terminal or another Orb by scanning a QR code, like WhatsApp
  Web. Everything is end-to-end encrypted over your home network or Tailscale, with no cloud. In "Linked devices" you see
  each one and can sign it out.
- **Orb on the server (Orb Núcleo, Orb Core):** windowless Orb for Linux, installed with one command and always on.
  From the laptop, Bots mode uses the server's bots. From the phone you also see your laptop, and if it's off you can
  wake it up or queue the job for it.
- **Android app:** linking with the camera, voice dictation and "Share with Orb" from other apps.
- **Orb in the terminal:** `orb` to talk to Orbe or your bots, approve cards and see tasks from any linked terminal.
- **Just Orb:** sign in to Claude and Codex without opening consoles or their apps, and install or update them with one
  button.
## What's new in 3.2.1

A bug-fix release after a full day of testing as a user, with real agents.

- **No message gets lost:** if you write to Orbe while it's replying, your message is added to the previous one and both
  are handled. Clicking "New chat" right after sending no longer puts the next message in the previous conversation.
- **Commits without secrets:** "Save changes", copy merges and publishing scan the content for keys and passwords before
  saving or uploading anything. New projects ignore `*.env` and `dist/`.
- **Fairer limits:** if a specific model runs out (for example, another provider's model inside Cursor), only that model
  is set aside and the agent keeps working. The pause ends at the actual time the plan states, a task that succeeds lifts
  it, and you can clear it by hand in Agents › Usage per account. The picker dims models with no usage left.
- **Everything a task starts is closed with it:** test servers, the agents' browser tabs, isolated copies and the agent
  itself. Stopping a program that the same task started no longer asks for permission.
- **Truly read-only:** reviews and verifications can't write files, not even logs.
- **After Orb closes abruptly,** a resumed task is no longer marked finished without having done anything.
- **The agents' browser** accepts or dismisses page dialogs and reads the page console, so verifications check those
  parts too.
- **Tasks:** "Undo" marks the task as undone; "Reject" is announced in the conversation; you can approve or reject right
  from the chat notice; the OK on the report resolves whatever was waiting for review. A single rule for deletions: if
  you name what gets deleted, it doesn't need separate approval.
- **Projects:** they can now be renamed, and names with characters a folder doesn't allow are flagged as you type them.
- **Clearer:** commands and tools with readable names, Activity in plain words and in your language, account names
  (Codex Go, Codex Pro) in notices, local times in copies and the whiteboard, up-to-date tutorials and no truncated text.
- **Codex images:** one per request, saved with a readable name, and the link to the edited image opens it.
- **Opti Bot, God mode and whiteboard:** rejecting a card no longer causes an internal error; God mode follows the chosen
  project and shows images; the whiteboard ships its own fonts without fetching anything from the internet.

## What's new in 3.2

- **Conversations of their own:** each "New chat" is a conversation with its title (set by Orb), its project and its
  status. They're all in the menu and you can go back to any of them; Orbe remembers what was said and, if you pick it up
  days later, carries on from the logs. Your old chat is split into conversations without losing anything.
- **Several at once:** Orbe replies in several conversations at the same time (3 by default, adjustable in Settings ›
  Tasks and usage). Each task belongs to the conversation that asked for it, and its report goes back there.
- **You're in charge:** with "Orchestrator" off, the new conversation is directly with the agent you choose, in the
  chosen project, and you can open as many at once as you like.
- **New side menu:** search (also inside messages) with filters by type, status and agent; "To approve"; Projects, each
  with its conversations and active tasks; Conversations; and Completed, where only finished items go. Hovering over a
  conversation shows its project, who's replying, the branch, how its tasks are going and its latest activity.
- **Project icons:** each project shows its favicon or its app icon and, if it has none, its initials in a color of its
  own.
- **Top bar:** the conversation title and its project in the center, between the clock and the buttons.
- **Notifications:** a bell with the history and a dot when there are new ones. Only one on-screen notice at a time, and
  no duplicates.
- **Fairer usage warning:** the "Careful" bubble only appears when the account's real usage is high, lasts a few seconds
  and doesn't repeat for a while.
- **Compact menu footer:** Settings, Agents, Memories and Tutorials as icons (they expand with the arrow), with
  "Send feedback" and the Orb version close at hand.
- **Memories:** Logs and Activity, together on one screen.
- **Orbe does what you ask, no more, no less:** it doesn't add features nobody asked for (they used up usage and asked
  for too many permissions).
- **Visual polish in every theme:** centered menu logo, clock with tabular figures and no box on hover, and everything
  new styled to match each theme.
- **Plans:** Codex's Pro Lite plan is recognized.

## What's new in 3.1

Orb's core (from request to report) has been rebuilt so agents work at the same time, without bottlenecks and with a
verified result.

- **Real parallel work:** if a task is already writing to the project folder, the next one works in its own copy and Orb
  merges both pieces of work at the end. If both change the same thing, a task merges them by hand. If you prefer the
  previous mode, there's "One task at a time" in Settings › Tasks and usage.
- **Better planning:** for something small, one task and its verification. For something big, a short groundwork with the
  contract between pieces, then several pieces at once with different agents or accounts. It always ends with a
  verification that starts the project and tests it in the browser.
- **Only available agents:** Orb never assigns work to an agent that isn't installed or has no account. If one
  disappears, its pending tasks move to another.
- **Your plan, your usage:** Orb reads each account's plan (Claude, Codex and Cursor) and adjusts how much work it gives
  it while it doesn't know its real usage. Tasks that write code never use the lightest model.
- **No task stalls without you knowing:**
  - The time limit only counts work, not time a task spends waiting for your permission.
  - An unanswered permission is denied after 10 minutes (adjustable) and the agent takes another route.
  - A task that runs out of time keeps its work and is left for review.
  - If an agent goes quiet, Orb asks it. If it closes its task and its program doesn't exit, Orb frees it.
  - When a task finishes, the test servers it left running are stopped.
- **Orb connects the agents:** messages between agents reach them while they work, and those addressed to Orbe reach it
  as a notice. Each job includes which files the previous tasks changed and who is working at the same time.
- **Cursor, fully integrated:** it uses Orb's tools (reports on its task, messages, browser) and follows Orb's safety
  rules during its turn.
- **Reviews that test:** reviews and verifications can run tests, start the project and open the website, without being
  able to change files.
- **Clear notices in the chat:** permission requests explain in plain words what the agent wants to do, with the command
  under "See details". Each finished task takes one line, with what it did folded underneath, plus its time and usage.
- **Reports that don't get lost:** if Orbe can't review finished work (for example, on hitting the usage limit), it tries
  again and, if it still can't, leaves you the summary with the OK buttons.
- **Multiple accounts in the picker:** with two accounts for one agent (Codex Go and Codex Pro), each appears separately
  with its models.
- **Security:** finer checks so it doesn't ask permission for testing an API on your own machine, detects encoded
  commands in any of their forms, and doesn't ask again for approval of what you requested in your own words (only for
  deleting, and only in your current request).
- **Tables in the chat:** replies with tables, strikethrough and checkbox lists display properly.
- **Usage, not quota:** the app's text talks about each account's usage.
## What's new in 3.0

- **A single "New chat":** "Orbe" is gone from the menu. "New chat" opens a clean conversation with Orbe, with no
  folder, and the folder is chosen in the message box. To go back to the ongoing conversation, click the robot at the
  top left. Earlier ones aren't lost: "See previous conversation", above the chat. Also fixed: since 2.7, the old
  messages were still visible after restarting the conversation.
- **New task (you're in charge):** with the Orchestrator off, the button splits into "New chat" and "New task". In
  "New task" each message is a task for the agent and model you choose, and you can launch several at once; each shows
  its progress, status and result. It's also available from the "New task" button on the Tasks screen.
- **Security Review** in every project, next to Task Review: an agent looks for vulnerabilities and exposed secrets
  without touching anything and delivers the findings by severity. Both buttons explain what they do in a tooltip.
- **Start test:** the first time you open Orb each day, above the folder picker, a button asks Orbe (with the
  Orchestrator) for a test website built with several models and opens it so you can try it. It's always in Settings ›
  General.
- **The corner robot** stays hidden until you move the mouse near it, and never overlaps the notification robot.
- **Each account, its own models:** with two subscriptions to the same agent (Codex Go and Codex Pro), each sees and uses
  its own models; before, they got mixed up and a task could get a model its account doesn't have.
- **Safer accounts:** the same session folder can't be added twice, an account whose folder has disappeared stops
  receiving work, "Find and add" compares all accounts and doesn't add on its own a folder Codex couldn't verify, and
  switching the assistant to another account starts a new conversation instead of failing.
- **Open Control Edge bridge:** turning it off cuts the data in both directions, it only writes when OCE is open, shares
  each account's shortest usage window (5 h) with its short name and when it was measured, and never shows made-up VRAM.
- **Faster and lighter:** the live reply no longer redraws the whole window on every word, each part of the window
  updates only when its own content changes, nothing refreshes while the window is minimized, task lists weigh much
  less, there are new database indexes and logs no longer write every word to disk.
- **Fixes:** a task report Orbe was writing is no longer lost when starting a new chat or clicking "Stop"; a very active
  phone no longer unlinks itself; the "OK" on a report also works in earlier conversations; a task canceled while
  starting no longer becomes "blocked"; Security Review is also available from the phone.
- **Cleanup:** removed code, text and features that were no longer used.

## What's new in 2.7.3

- **Orb Light:** the portable becomes a lightweight version with the essentials, like the phone one: no minigames, God
  mode, PC Status or themes (always the default theme). The installer is still the full app, which updates itself. The
  zip, which duplicated the portable, is gone.
- **Old notices leave the chat:** the gray "Working folder" lines (and the mode, brain or new-conversation ones) saved
  before 2.7 become notices, like the new ones, which show briefly in green.
- **A non-installed copy knows it:** Orb Light, or the program folder copied elsewhere, announces new versions and opens
  the download instead of trying to install itself.

## What's new in 2.7.2

- **The Open Control Edge bridge never stops:** if a PC reading doesn't respond, it's retried a few seconds later and the
  failure is logged only once.
- **Tests no longer touch your bridge data:** a copy of Orb opened by the tests doesn't write to
  `%LOCALAPPDATA%\OrbPuente`, so Open Control Edge only sees your real Orb.

## What's new in 2.7.1

- **Text reviewed across the whole app**, in Spanish and English: clearer, shorter and with the same names on every
  screen (for example, "Settings › Tasks and usage"). Whiteboard notes use the name you gave the assistant.
- **18-step guided tour with no repetition:** "The chat with me" and "Write to me here" were the same step and are now
  one; "New chat" no longer repeats the Orchestrator part, and there's a new step for the Whiteboard.
- **New tutorials:** Whiteboard and PC Status; they also explain multi-platform projects and automatic model selection.
  The "Orb" theme now appears as "Default".

## What's new in 2.7

- **Orb picks each task's model:** you no longer need to know what Haiku, Sonnet or Opus are. Orbe says whether a task
  is simple, normal or hard, and Orb gives it the most efficient model and reasoning for your spending level: the fast
  one for simple things, the balanced one for everyday work and the most powerful only for the hard stuff. Each task's
  history records which model was chosen and why. In Settings › Tasks and usage, a guide shows what Orb uses for what.
- **Whiteboard:** each project has its own, like Excalidraw: draw screens and flows, write, connect with arrows and attach
  photos, videos and documents with a note. It saves itself in the project folder and Orbe reads it when planning. If you
  ask for something very big, it suggests defining it on the whiteboard first.
- **PC Status:** turned on in Settings. Opti Bot, with the brain you choose, checks the PC's health, what starts with
  Windows, the antivirus, that Orb is fine and its backups. It only looks: whatever it wants to change it proposes on a
  card, and if administrator rights are needed, Windows asks you at that moment.
- **Network:** Wi-Fi and its security, nearby networks, the devices on your network (with the names you give them),
  Remote Desktop or SSH to other computers, and the status of your phones and Android TV via adb.
- **Open Control Edge and Orb understand each other:** if you have Open Control Edge 2.3, the two apps share their real
  PC data within the machine itself (temperatures, GPU, AI usage). If one isn't open, nothing made-up is shown.
- **Multi-platform projects:** when creating a project you choose Windows, iOS, Android or Web. With several, Orb creates
  one per platform, linked together and with a shared folder for the API, design and copy. You can also ask Orbe for it
  in the chat.
- **Images:** images Codex creates show up in the conversation. Mark an area with the mouse to change just that part,
  and save them to the project folder.
- **In the chat:** a line shows live what Orbe is doing ("Reading app.jsx · 1 min 3 s"). When you need to choose, it
  asks you with options you tick with a click. Purely informational notices appear as a notification and no longer fill
  up the chat. The greeting changes every time.
- **Clock and calendar:** on hover, the clock shows seconds; a click opens the month's calendar.
- **Accounts without folders:** "Add another account" only asks for a name and opens the sign-in. "Find and add" finds
  the sessions you already have on the PC, without repeating the same account. Each agent's settings are collapsible.
- **GitHub:** under your account, in Projects, your contribution graph for the last year.
- **The phone, simpler:** tabs at the bottom (Orbe, Chats, Tasks, Projects and More), without what only makes sense on
  the PC.
- **Themes:** "Orb" is renamed "Default" and each theme is chosen from an accurate thumbnail. Expert mode is now called
  God mode.
- **Fixes:** chess can no longer freeze the window; the phone receives all images from the app; the project name is no
  longer cut off in the menu.

## What's new in 2.6

- **Orbe:** the assistant is now called Orbe (if you gave it another name, yours stays). At the top of the menu you see it
  with its ORB·E logo, drawn to match each theme.
- **A window of its own:** no title bar or Windows buttons. Minimize, maximize and close belong to Orb and are styled
  like the rest of the theme. You move the window by dragging the top area, and a double click maximizes it.
- **New chat, no pop-ups:** "New chat" opens a clean chat. Below the message you choose the project (or "No folder"),
  the brain, the reasoning and, if you're talking directly to an agent, the permissions. With the "Orchestrator" switch,
  Orbe coordinates the agents; without it, you talk to the chosen agent.
- **Any brain, with its real models:** Orbe no longer depends on Claude. Choose any installed agent and its model: Orb
  asks each agent which models it has (without using up usage) and shows them by name, grouped and collapsed, with
  "Recommended" at the top.
- **Context and usage of your plans:** next to the send button, a circle fills up with the conversation's context.
  Clicking it shows the tokens used and the real usage of each account that's working: session limit, weekly and weekly
  per model, with when each one resets.
- **Saving or power:** in Settings › Tasks and usage, a slider goes from "Max. saving" to "Max. use". It sets all the
  limits at once and how cautious Orbe is when spending. The parameters are still in "Advanced options" for anyone who
  wants to tweak them.
- **Usage warning:** when you choose high reasoning, one of the hungriest models or an account with little usage left, a
  bubble warns you that it may use up usage quickly.
- **Clean top bar:** date and time on the left and only icons on the right (pause tasks, restart conversation and
  minigames), with tooltips explaining what each one does. Every chat message shows its time.
- **Projects in the menu:** a click on a project opens a new chat in it; a double click expands it with its tasks and
  conversations. Hover over one and mark it as completed: it goes to "Completed", collapsed at the end of the menu. Drag
  the menu's edge to adjust its width, and a button collapses it completely.
- **Minigames while you wait:** Snake, Tetris, Chess against the computer, Jumper (Geometry Dash style), 2048, Bricks,
  Space Invaders and Pac-Man, in easy, normal or hard, with high scores and 8-bit sounds that take up no space. When Orbe
  hands out the work, it offers you a game right from the chat.
- **Robot notifications:** when the report is ready or something needs your attention, the robot appears with a bubble,
  smaller and only when needed. Without animations (or in the Professional theme), the notice shows at the top: green
  if everything went well and orange if you need to look at something.
- **Refreshed themes:** Candy (formerly Cloud) with 3D sweets, Vaporwave with Win95 stickers by day and a synthwave sunset
  by night, and Retro with the 70s by day and arcade space invaders by night. The background blurs behind messages so
  they're easy to read, stays still when the window is in the background, and each theme brings its own font.
- **Custom tooltips** throughout the app, instead of the Windows ones, and tidier Settings: the "Model" section is gone
  because everything is chosen in the chat.
- **Assistant reports are no longer lost** if you close the app while it's preparing one: they come back when you open
  it.
- **More security:** internal keys no longer travel in plain sight on the command line, model names sent by agents are
  sanitized before reaching the assistant, and a brain in coordinator mode can never change anything.
- **Guided tour:** the first time the app opens, the robot walks you through it step by step (the chat, the brain, the
  Orchestrator, projects, tasks, agents, logs, settings…), pointing at each control with a bubble. Skip it whenever you
  like (Esc) and it won't show up on its own again.
- **Tutorials:** a new screen in the menu explaining how each part of the app works, keyboard shortcuts and FAQs, with
  search and buttons that take you to each screen. The guided tour can be replayed from there.

## What's new in 2.5

The stable release: more reliable in everyday use.

- **Stop and continue:** if you stop Orb·e and write to it right away, your message waits for it to finish stopping and
  gets answered. Before, you could get "can't reply: the agent is still working".
- **The phone doesn't unlink because of the clock:** if the phone's clock is fast or slow, Orb uses the PC's time and
  everything keeps working. Before, the phone got unlinked and you had to scan the QR code again.
- **More security between agents:** each agent identifies itself to Orb with a signature only Orb issues. An agent can't
  impersonate another or close a task that isn't its own.
- **Logs in your language:** new logs and their entries are written in the Settings language (Spanish or English). When
  you change language, the ones that are still empty change too.
- **Closing Orb with tasks running:** when you reopen it, they carry on where they were. Before, on a normal close, some
  were left half-done but marked "done".
- **Nothing gets stuck after a crash:** if Orb closes abruptly just as an agent finishes its task, it's completed when
  Orb comes back (changes saved, log and report) and the tasks that depended on it start.
- **"Undo this task", safer:** it restores each file exactly as it was (including Windows line endings) and, if one can't
  be recovered, leaves it as is and tells you; it never deletes it.
- **Freshly created git projects:** a folder with `git init` and no commits now works (before, all its tasks got
  blocked).
- **Less disk space:** copies for "Undo" are no longer duplicated on every follow-up, and they delete themselves 30 days
  after the task finishes.
- **"Restart and update":** if the downloaded installer is no longer there (for example, the antivirus removed it), Orb
  keeps working and offers to download it again.
- **More fixes:** phone conversations no longer lose messages when opened; Cursor no longer leaves
  `orb-encargo-*.md` files in the project; a manually deleted isolated copy is recreated; an ACP agent stopped while
  starting doesn't go on to do the job; "Stop" in the chat no longer drops reports from finished tasks; and a follow-up
  whose images no longer exist is sent without them instead of blocking the task.

## What's new in 2.4.2

- **Finds your agents wherever they are:** if you moved programs from `C:` to another drive to free up space (for example
  to `D:\ComputerApps\AppData`), Orb finds Claude Code, Codex, Cursor and the other agents there, even if the Windows
  PATH still points to the old folder. It doesn't reinstall them.

## What's new in 2.4.1

- **Uses your Orb folder:** when installing Orb on a PC that already has an Orb folder (for example `D:\Orb`), it detects
  it and uses it as is, skipping the welcome screen and without creating or overwriting anything.
- **More reliable agent installation:** it no longer opens a separate PowerShell window, which on some PCs closed without
  installing anything. Installation runs in the background and Orb shows the progress.
- **Orb icon in the taskbar** instead of Electron's.
- **First launch:** if a program is already on the PC but doesn't respond at that moment, it no longer shows as
  "Not installed"; and when installing Codex or another npm agent, Node.js isn't reinstalled if it was already there.
- **Contribute → "Capture the window":** the screenshot shows the app, not the Settings window itself.
- **Settings in narrow windows:** sections are no longer cut off on the right (terminal picker, long Tools paths, More
  apps buttons).

## What's new in 2.4.0

### Orb·e: Your pocket director

- **The robot is called Orb·e.** It plans your project in phases, prepares precise instructions for each agent and
  optimizes token usage. It delivers verified results to you. If you had given it another name, it keeps it.
- **The program is called Orb** (`Orb.exe`) in the window, the installer, shortcuts and Windows notifications.
  Updating from 2.3.3 loses nothing: same folder, same settings, same projects.
- **Text reviewed** across the whole app, in Spanish and English: clearer, shorter and more professional.

### Settings, renewed

- **Settings opens as a window** over the app, with its sections on the left: General, Appearance, Model, Tasks and
  usage, Phone, Tools, Expert mode, Updates, Contribute and More apps.
- **Appearance:** light, dark or system mode; five themes (Orb, Vaporwave, Retro arcade, Professional and Candy);
  interface and code fonts; and colors for code in the chat and in expert mode. The Professional theme doesn't show the
  robot or its animations and sounds.
- **Windows menu bar hidden** by default. Show it from Appearance or, temporarily, with Alt.
- **Contribute:** support development with PayPal and send feedback, with window screenshots, no account needed.
- **More apps:** Open Control Edge, with its latest version and the button to download it.

### Tasks and first launch

- **Task filters:** In progress (working or queued), To approve, Completed, Issues and All. The side menu separates what's
  waiting for your approval from issues.
- **Getting your PC ready:** agent installation shows a progress bar.

## What's new in 2.3.3

### Orb gets a new look

- **The new robot** is all over the app: a lively head with animated eyes and gestures, and four full-body poses
  (waving, thinking, pointing, standing). It looks worried when something fails and falls asleep when there's nothing to
  do.
- **Robot sounds:** short beeps when it talks, finishes something or you pat its head (never while you're typing). Turn
  them on, mute them and adjust the volume in Settings.
- **Animated robot:** in Settings you can keep full animations or just the minimal ones (blinking and changing faces).
- **New app icon**, taken from the same design.

### The phone, without Tailscale and end-to-end encrypted

- **Over your home Wi-Fi:** turn on "Phone" in Settings, click "Link over Wi-Fi" and scan the QR code with the phone
  connected to the same Wi-Fi. Nothing needs to be installed on the phone.
- **Via Tailscale, also away from home:** if your Tailscale has HTTPS, Orb uses it automatically. That way the website
  installs on the phone as a real app.
- **Everything end-to-end encrypted:** when you scan the QR code, the phone creates its own key. From then on everything
  the phone and the PC say to each other is encrypted: neither the Wi-Fi nor anyone along the way can read or change it.
  A copied QR code doesn't work, and removing the phone in Settings disconnects it instantly.
- **Phone notifications:** in the phone menu, "This phone" → "Notifications on this phone". It notifies you of tasks
  waiting for your approval, finished or failed ones, and Orb's replies when you don't have the app open. Requires the
  secure connection (Tailscale with HTTPS); on iPhone, with Orb added to the home screen. Free: your own PC sends them.
- Phones linked with 2.3.2 or earlier need to be **linked again** (once).

## What's new in 2.3.2

### Orb updates itself

- On launch and every 4 hours, Orb checks GitHub for a new version. If there is one, a card appears at the top right:
  **Update** downloads it in the background and **Restart and update** installs it and reopens Orb.
- "Later": it installs itself the next time you close Orb. If tasks are running, it warns you before restarting.
- **Changelog** opens the release notes for that version.
- In **Settings → Updates** you see the installed version and can **Check for updates** whenever you want.
- The portable version can't replace itself: it still notifies you, and its button opens the download page.
- Works from this version on: 2.3.1 didn't have the notice, so 2.3.2 has to be installed by hand one last time.

## What's new in 2.3.1

### The Orb folder, the same for everyone

Whatever folder you choose on first launch, Orb creates `Orb` inside it with the same structure:

```
<chosen folder>\Orb\
  windows\  ios\  android\  web\   your projects, each in its category
  bitacora\                          Orb configuration: the logs (a single folder)
  mcp-servers\                       Orb configuration: the MCP servers
```

- **Projects by category:** when creating or cloning a project you choose Windows, iOS, Android or Web, and the Projects
  list is grouped that way. Folders you create by hand inside a category appear automatically.
- **`bitacora` and `mcp-servers` belong to Orb:** they don't show up as projects and can't be linked. MCP servers are
  managed only from Settings, which lists the ones in the folder and enables them with a click.
- **Android ready:** Orb downloads Google's adb and fastboot to `android\adb-tools` the first time and makes them
  available to the agents. The status is shown in Settings → Android.
- **A single logs folder:** if you came from 2.3.0, `bitacoras` becomes `bitacora` automatically without losing anything,
  and the categories and configuration folders that slipped in as projects disappear from the list.
- **Installer:** besides the portable, an installer that puts Orb in the Start menu, on the desktop and in search.

## What's new in 2.3.0

The same idea as always: you tell Orb what you want and it writes optimized jobs, hands them out among agents from
several providers working at the same time, reviews what they do and asks for your OK. 2.3 rebuilds how it talks to agents.

### Live agents

- **One live process per conversation** instead of one per message:
  - Claude Code with the official Claude Agent SDK;
  - Codex with `codex app-server`;
  - Cursor with its streaming CLI.
  - Replies arrive **as they're being written** and the second message takes seconds.
- **More agents** with the ACP standard: **Gemini CLI, OpenCode, Qwen Code and GitHub Copilot**.
- **Uses your sessions:** if you've already signed in to an agent's program (for example Codex with ChatGPT), there's
  nothing more to do in the app.
- **Correct on the fly** (Enter while it works) or **queue** (Ctrl+Enter). The queue can be edited, reordered and
  cleared.
- **Fork** a conversation to try another idea without losing the original.
- **Continue** what was left half-done, **details** of each conversation (folder, git, PR, task…), **context meter**
  and paginated history.

### More work, fewer brakes (and without burning tokens)

- **Balanced permissions:** normal actions go through on their own; risky ones (push, download and run, delete folders…)
  ask you with an **Allow / Always allow / Deny** card, in the conversation, the chat, the inbox and on the phone.
  There's a new mode, "Ask first", for keeping a close eye.
- **Real usage:** Claude and Codex report how much of your usage you've used and when it resets. Orb stops at 92 %
  (adjustable) and spreads the work across accounts. The fixed caps go up to 20 tasks and 6 with expensive models per
  window, only as a safety net.
- **Tasks that wait for usage:** when the limit is reached, the task doesn't fail; it waits and **resumes on its own**
  when usage resets.
- **They carry on after closing the app.**
- **The assistant renews itself based on how full its context is**, not by message count, and reads the project to write
  more precise, shorter jobs.

### Agent team

- **Delegation:** an agent can hand part of its task to another agent or model and wait for the result. Subtasks hang
  from their task.
- **Task Review:** another model, from another provider if available, audits the work read-only and gives its verdict:
  correct or with issues, plus the list of problems. It can be requested for a task or a whole project, or turned on
  automatically.
- **Scheduled tasks:** "every Monday at 9, check the dependencies".
- **"@"** in any message box to attach another task, conversation or log as context (an excerpt, not the whole thing).

### Interface

- **Inbox** in the sidebar: "Waiting for you" and "Working".
- Real agent logos.
- Checkboxes visible in night mode.
- No more cut-off robot on first launch.
- Sharp icon in the `.exe` and the taskbar.
- **Spanish (Spain) and English.**

### For developers

- 79 tests that also pass on Windows, and test CI on Windows and Linux.
- `docs/ARCHITECTURE.md` explains each feature and which files to touch.

## What's new in 2.1.0

- **Checkboxes and switches that didn't respond**: the floating robot covered the ones on the right and stole the click.
  Now it doesn't appear over Settings or conversations, switches apply instantly (before they waited for "Save") and the
  whole row is clickable.
- **Interface size**: Settings → Interface (Small / Normal / Large) or `Ctrl +`, `Ctrl -`, `Ctrl 0` and `Ctrl` +
  scroll wheel. "Normal" is larger than before.
- **`Ctrl J` opens a terminal** in the project folder: Warp if you have it; otherwise Windows Terminal or PowerShell.
- **Folder menu**: each project is a collapsible folder with the tasks you've sent it.
- **Live tasks**: time, steps, what it's doing now and the percentage, in Tasks and above the chat. A warning if a task
  goes 10 minutes without a sign of life.
- **Failures explained**: if an agent can't work (for example Cursor on the free plan, or with no session), the task
  says why and what to do, and if it was for "any agent" it moves to another.
- The assistant's folder is named whatever you call it (or "Orb"), and the start screen shows exactly that path.
- Cleanup: removed every trace of the old name; security audit with no private data or keys in the code.
