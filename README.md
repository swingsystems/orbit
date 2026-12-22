# Orbit

**Mission control for Claude Code.** Every session you've run — from the terminal, VS Code, JetBrains or the Claude Desktop app, in any folder — in one local web app. See what's running, what's waiting on you, what each session cost, and pick any of them back up in a built-in terminal.

> Orbit is an independent open-source project. It is **not made by or affiliated with Anthropic**. "Claude" and "Claude Code" are trademarks of Anthropic, PBC.

![Orbit board: live sessions, sessions to resume, latest handoffs and projects](docs/screenshots/board.jpg)

```bash
npx orbit-cc            # your sessions
npx orbit-cc --demo     # try it on sample data first
```

Requires Node 20+. Works on macOS, Windows and Linux. Nothing leaves your computer unless you turn on AI summaries.

![Orbit in 50 seconds: board, workspace, handoff note, archive, timeline, search, agents, memory, toolkit and the command palette](docs/demo.gif)

---

## Why

Claude Code saves everything locally, but scattered: transcripts per folder, a prompt history, live process files, Desktop-app sessions somewhere else, and handoff notes wherever you wrote them. After a few weeks you can't answer simple questions:

- Which sessions are running right now, and which one is waiting for me?
- Where did I work on *that* thing, and can I still resume it?
- What did Claude do this week, and what did it cost?
- Where's the handoff note I asked for before closing that session?

Orbit answers them on one screen.

## Features

### Board
Live sessions (an amber ring orbits the ones working; teal means waiting for you), the sessions you can still resume, your latest handoff notes, and every project with 30 days of activity, cost and origin.

### Workspace
A project tree on the left, tabs in the middle — full conversations with search and tool calls, or **real terminals** — and details on the right: cost, tokens, model, branch, lines changed, files edited, and copy-paste resume commands.

Built for hundreds of sessions: switch the tree between **Folders** and **Recent** (Today, Yesterday, Previous 7 days…), pin the folders you use most, and folders idle for 30+ days fold into one row. Long folders load 20 sessions at a time and keep their name pinned while you scroll.

![Workspace: project tree, conversation, session details](docs/screenshots/workspace.jpg)

- **Resume** any session that still has a transcript, in the right folder, in one click.
- **New session here**, **Shell here**, or **New session with this context** (starts Claude with a summary of the old session).
- **Handoff note**: turn any session into a markdown handoff (summary, done, decided, still open, files changed, recent prompts, Claude's last reply). Copy it, download it, or save it into the project; it shows up in Handoffs right away.
- Terminals keep running while you look at other pages, and survive page reloads.

![Handoff note: a session written up with done, decided, still open and files changed](docs/screenshots/handoff-note.jpg)

### Timeline
One lane per project. A thin line shows each session's span; beads mark the hours you were actually active.

![Timeline: one lane per project, beads for active hours](docs/screenshots/timeline.jpg)

### Search
Full-text search across every prompt you wrote, every Claude reply, session titles, handoff notes and plans — including old sessions whose transcripts were cleaned up (their prompts survive in your history). Filter by kind, folder and date; `"exact phrase"` and `-exclude` work. Pick a result and the session opens filtered to the matches, highlighted. Press `/` from anywhere, or hand a ⌘K query over with one keystroke.

![Search: results grouped by session, with highlighted snippets](docs/screenshots/search.jpg)

Tool output is left out on purpose: it is most of the bytes and almost none of the meaning. Search runs in memory with no database to install; on a heavy user's machine (300+ sessions) it indexes in about a second and answers in a few milliseconds.

### Summaries
Optional. Claude reads a session and writes what it was about, what got done, what was decided and what's still open. It sits at the top of the session, its headline shows on session cards, and it is searchable. Summarize one session, or every session that lacks one, from the ✦ button.

![A session with its summary: done, decided, left open](docs/screenshots/summary.jpg)

Summaries are **off until you turn them on**, because the session's prompts and Claude's replies (no tool output, at most ~15k tokens) go to Anthropic. They run through your own `claude` command with your login and plan, with Haiku by default (Sonnet optional), no tools, no MCP servers, no hooks and no saved session. A typical session costs well under a cent with Haiku. Summaries are stored in `~/.orbit/summaries.json` and marked *Outdated* when the session continues.

### Handoffs
Finds your handoff notes (`session_handoff.md`, `HANDOFF.md`, `SESSION-HANDOFF-2026-10-01.md`, `session notes.txt` …) and Claude plans, links each one to its project and the session that wrote it, and warns you when newer sessions may have made it stale. **Continue from this handoff** starts Claude in the right folder, reading the note.

![Handoffs: notes grouped by project with freshness badges](docs/screenshots/handoffs.jpg)

### Toolkit
Everything Claude Code can use on this computer, in one place: **claude.ai connectors** (Gmail, Drive, Notion…), **MCP servers** (yours, per folder, and from plugins), **plugins**, **skills** (yours, synced from claude.ai, from plugins, per folder) and **hooks**. Connections show live status — *Connected*, *Needs sign-in*, *Failed* — from your own `claude mcp list`. Each folder's view lists what that folder adds on top. Read-only: change things in Claude Code with `/plugin`, `/mcp` and `/hooks`.

![Toolkit: connectors, MCP servers, plugins, skills and hooks with live status](docs/screenshots/toolkit.jpg)

Only names, descriptions, a server's host or program name reach the page — never env values, headers, tokens or full commands.

### Agents
**Background sessions** (`claude --bg`): what each one is doing, which ones need you and why, a timeline of what they did, and their recent output. Start a new one in any folder; **Attach**, **Stop** or **Delete** in one click. Live state comes from your own `claude agents`.

![Agents: background sessions with what they need from you, and cloud sessions](docs/screenshots/agents.jpg)

**Cloud sessions** (claude.ai/code): start one with a task description, attach to one by link or id to watch and steer it, or **Teleport** it to this computer and continue locally. Claude Code keeps no local list of cloud sessions, so Orbit remembers the ones you open from it and links to claude.ai/code for the rest.

### Memory
What Claude remembers between sessions, per folder: auto-memory notes (with their type: about you, how to work, project, reference), the `MEMORY.md` index, and the `CLAUDE.md` instruction files it loads (global and per project). Read-only; filter, read, copy a path, or open the folder.

![Memory: CLAUDE.md and saved memories per folder, tagged by type](docs/screenshots/memory.jpg)

### Machines
Sessions from your other computers (a dev server, a second laptop) appear next to yours, tagged with the machine name. Orbit reads them over your own `ssh` by running `orbit export` there: install Orbit on that machine, make sure `ssh <host>` works with a key, then add it on the Board. **Resume** opens `ssh -t host` straight into `claude --resume` in the right folder. No server or open port on the other machine.

### Archive
Claude Code deletes transcripts after 30 days by default. Orbit keeps a compressed copy of every transcript, with its subagent and tool-result files, in `~/.orbit/archive` (Brotli, typically 3–5× smaller). Sessions Claude Code deleted stay readable and searchable in Orbit, marked *deleted by Claude Code, kept here*.

![A session Claude Code deleted, still readable from Orbit's archive, with Restore and resume](docs/screenshots/archive.jpg)

**Restoring** puts the original files back where Claude Code looks, so `claude --resume` works again:

- **Resume** any session, deleted or not. Orbit restores it first.
- **Restore to Claude Code** in a session, or **Restore all** in the archive panel (Board → Archive → Manage).
- From a terminal: `orbit restore <session-id>` or `orbit restore --all`.
- On a new computer: copy `~/.orbit/archive` over, then run `orbit restore --all`.

A restore never overwrites a file Claude Code already has. Backups run every 10 minutes while Orbit is open (or `orbit archive` any time), skip sessions you're actively typing in for a few minutes, and stay under a size limit you pick (default 2 GB; oldest sessions go first). Nothing leaves your computer.

### Everywhere
- **⌘K** — jump to any session, folder, handoff or page. Live sessions first, matches highlighted. One more ↵ searches inside every conversation.
- **ⓘ** on every session — hover for a quick card, click for everything.
- **Notifications** when a session starts waiting for you (while Orbit is open).
- **Your account** — who Claude Code is signed in as, your plan, and an estimate of the next billing date.
- **Retention warning** — Claude Code deletes transcripts after 30 days by default. Orbit tells you and can raise it to a year (with a backup of your settings).
- Dark and light themes, keyboard shortcuts (`/` search, `G B` board, `G W` workspace, `G T` timeline, `G S` search, `G H` handoffs, `G A` agents, `G M` memory, `G K` toolkit).

## Install

```bash
npx orbit-cc
```

or install the `orbit` command:

```bash
npm install -g orbit-cc
orbit
```

Orbit opens your browser with a one-time sign-in link. Run `orbit` again any time to reopen it.

| Option | |
|---|---|
| `--demo` | Generated sample data. Your real sessions are not read. Great for screenshots. |
| `--no-open` | Don't open a browser; print the sign-in link instead. |
| `--port=N` | Preferred port (default 4777). |
| `orbit archive` | Back up new and changed transcripts now and show the archive. |
| `orbit restore <id>` / `--all` | Put archived sessions back so `claude --resume` works. |
| `orbit export` | Print this computer's sessions as JSON. Another Orbit runs it over ssh to show this machine. |

**Linux:** the built-in terminal needs a C++ toolchain to build (`build-essential` and `python3` on Debian/Ubuntu). Without it, Orbit still runs; resume buttons fall back to copyable commands.

## What Orbit reads

| Source | Where | |
|---|---|---|
| Prompt history | `~/.claude/history.jsonl` | Kept long after transcripts are cleaned up |
| Transcripts | `~/.claude/projects/*/*.jsonl` | Titles, conversation, cost, tokens, files edited |
| Live sessions | `~/.claude/sessions/*.json` | Working / waiting; stale entries ignored |
| Claude Desktop | macOS `~/Library/Application Support/Claude`, Windows `%APPDATA%\Claude`, Linux `~/.config/Claude` | Title, folder, model, transcript only — never prompts, emails or configs |
| Handoff notes | Folders **you choose** on first visit | Filenames containing *handoff*, *session summary* or *session notes* (`.md`, `.txt`) |
| Plans | `~/.claude/plans/*.md` | |
| Background sessions | `~/.claude/jobs/*/state.json`, `timeline.jsonl` | Name, task, state, what it needs, timeline. Never its environment or launch flags |
| Memory | `~/.claude/projects/*/memory/*.md`, `CLAUDE.md` files | |

`CLAUDE_CONFIG_DIR` is respected; add more config dirs with `ORBIT_EXTRA_CLAUDE_DIRS` (path-list).

Orbit is **read-only** over Claude's files, with two exceptions you trigger yourself: the retention setting, and restoring a deleted transcript from the archive (never overwriting an existing file). Starting, stopping or deleting background and cloud sessions goes through your own `claude` command. Its own state lives in `~/.orbit/`.

> Claude Code's files are not a public API and can change in any release. If you run a newer Claude Code than Orbit was tested with, Orbit tells you on the Board instead of showing wrong data.

## Security

Orbit runs a local server that can open terminals, so it is locked down: localhost only, one-time sign-in link exchanged for an `HttpOnly; SameSite=Strict` cookie, Host and Origin pinning, a custom header on every change, a strict Content-Security-Policy, sanitized markdown, and argument-array process spawning (no shell strings). Details and how to report issues: [SECURITY.md](SECURITY.md).

## Develop

```bash
git clone https://github.com/swingsystems/orbit && cd orbit
npm install && npm run build
npm run demo
```

`npm test` runs the readers, scanner, auth and demo tests. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Roadmap

- [x] Sessions from terminal, IDE and Claude Desktop — Board, Workspace, Timeline
- [x] Built-in terminal: resume, new session, shell
- [x] Handoff library
- [x] Full-text search across every prompt, conversation and handoff
- [x] Opt-in AI summaries per session (runs through your own `claude`)
- [x] Transcript archive so nothing is lost to cleanup, with one-click restore
- [x] Background sessions, cloud sessions and memory
- [x] Other computers over ssh
- [x] Session → handoff note

## License

[MIT](LICENSE)
