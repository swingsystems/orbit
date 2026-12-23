# Orbit

**Mission control for Claude Code.** Every session you've run — from the terminal, VS Code, JetBrains or the Claude Desktop app, in any folder — in one local web app. See what's running, what's waiting on you, what each session cost, and pick any of them back up in a built-in terminal.

> Orbit is an independent open-source project. It is **not made by or affiliated with Anthropic**. "Claude" and "Claude Code" are trademarks of Anthropic, PBC.

![Orbit's Now page: what needs you, what is working, and where to continue](docs/screenshots/now.jpg)

```bash
npx orbit-cc            # your sessions
npx orbit-cc --demo     # try it on sample data first
```

Requires Node 22+. Works on macOS, Windows and Linux. Nothing leaves your computer unless you turn on AI summaries.

![Orbit in 45 seconds: Now, a project page, Continue with context, Search, Deleted sessions, Privacy and the command palette](docs/demo.gif)

---

## Why

Claude Code saves everything locally, but scattered: transcripts per folder, a prompt history, live process files, Desktop-app sessions somewhere else, and handoff notes wherever you wrote them. After a few weeks you can't answer simple questions:

- Which sessions are running right now, and which one is waiting for me?
- Where did I work on *that* thing, and can I still resume it?
- What did Claude do this week, and what did it cost?
- Where's the handoff note I asked for before closing that session?

Orbit answers them on one screen.

## Four places

Orbit has four places. Everything 0.5 did is still there, under plainer names.

### Now
What needs you, what is working, and what to pick up next. Agents waiting for an answer come first, with Claude's question; background agents parked for more than a week fold into "Waiting a long time". "While you were away" lists what finished since you last looked. When nothing needs you, the page is a box: describe the work, pick a project, press Start. The sidebar shows your token use for the last 5 hours and the week (what you used, never a guess at what is left).

### Projects
Every folder Claude Code has worked in, with what it is doing now or last achieved. **Find a project** by name or by topic: type "finance" and you get projects named for it, then every project whose sessions, notes or summaries mention it, ranked, each with the line that matched. Each project has a page:

- **Overview:** where it stands (from the latest AI summary, labelled as reported, with its source), what is still open, recent sessions, notes.
- **Sessions, Files** (files Claude edited, by session), **Memory** (CLAUDE.md, saved memories, handoffs and plans), **Decisions** (each with its source message), **More** (plugins and MCP, usage, folder).
- **Continue:** Orbit recommends how to carry on, with its reasons: answer the running session, resume the last one, continue from your note, or start fresh with a summary. The summary is shown in full and editable; exactly that text is sent.

A session opens in the workbench: the conversation, a **Changes** tab with the earlier file versions Claude Code saved, and the built-in terminal.

![A project page: where it stands, what is open, recent sessions](docs/screenshots/project.jpg)

![Continue: a recommendation with reasons, and the exact text a new session receives](docs/screenshots/continue.jpg)

### History
- **Search:** every prompt, reply, note and plan, filtered by kind, folder and date; results open at the matching message.
- **Timeline:** one lane per project.
- **Deleted sessions:** sessions Claude Code deleted after its cleanup period. Read them, restore them so `claude --resume` works, or delete Orbit's copy.
- **Handoffs & plans, Background agents** agents, **Memory** (memory and CLAUDE.md).

![Search: results across sessions, handoffs and plans](docs/screenshots/history.jpg)

### Settings
Appearance, notifications (waiting for you, finished), AI summaries, storage (how long Claude Code keeps sessions, Orbit's archive), privacy, other tools (Codex, ChatGPT import), remote machines over ssh, plugins & MCP (MCP servers, plugins, skills, hooks, connectors), keyboard, about.

**Privacy:** switch a project to **Don't send to AI** and Orbit never sends its sessions to Claude for summaries, and leaves its history out of the text it writes to start a new session. Search still covers everything: it runs on your computer. You can also delete Orbit's copies of a project's sessions; Claude Code's own files are never touched.

![Settings › Privacy](docs/screenshots/settings.jpg)

**Other tools:** Orbit also reads your **Codex** sessions (from Codex's own files, on by default when Codex is installed) and **ChatGPT** conversations you import from a ChatGPT data export. Both are read-only: you can read, search and continue from them with a new Claude session, but Orbit never offers to resume, answer or watch them, and a table in Settings says exactly what works for each. Codex tokens are shown beside your Claude usage, never added to it. Imported conversations stay in `~/.orbit/imports/` and can be deleted there with one click.

### Everywhere
- **⌘K:** jump to any project, session, note or setting. One more ↵ searches inside every conversation.
- **Keyboard:** `G N` Now, `G P` Projects, `G H` History, `G T` Timeline, `G ,` Settings, `/` Search.
- **Light and dark,** following your computer unless you pick one.
- **The classic 0.5 board** stays available in Settings › Appearance until 1.0 is final.

### Archive
Claude Code deletes transcripts after `cleanupPeriodDays` (30 by default). Orbit keeps a Brotli-compressed copy of each one in `~/.orbit/archive`.

**Restoring** puts the original files back where Claude Code looks, so `claude --resume` works again:

- **Resume** any session, deleted or not. Orbit restores it first.
- **Restore** in History › Deleted sessions, or **Restore all** in Settings › Storage.
- From a terminal: `orbit restore <session-id>` or `orbit restore --all`.
- On a new computer: copy `~/.orbit/archive` over, then run `orbit restore --all`.

A restore never overwrites a file Claude Code already has. Backups run every 10 minutes while Orbit is open (or `orbit archive` any time) and stay under a size limit you pick (default 2 GB; oldest sessions go first). Nothing leaves your computer.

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
| Codex (optional) | `~/.codex/sessions/**/rollout-*.jsonl[.zst]`, `session_index.jsonl` (or `CODEX_HOME`) | Prompts, replies, commands with exit codes, changed files, tokens. Switch off in Settings › Other tools. Compressed sessions need Node 22.15+ |
| ChatGPT (only if you import) | The export zip or `conversations.json` you choose | Kept as plain text in `~/.orbit/imports/chatgpt/`; nothing is fetched from OpenAI |

`CLAUDE_CONFIG_DIR` is respected; add more config dirs with `ORBIT_EXTRA_CLAUDE_DIRS` (path-list).

Orbit is **read-only** over Claude's files, with two exceptions you trigger yourself: the retention setting, and restoring a deleted transcript from the archive (never overwriting an existing file). Deleting Orbit's copies removes files only under `~/.orbit/archive`. Starting, stopping or deleting background and cloud sessions goes through your own `claude` command. Its own state lives in `~/.orbit/`.

> Claude Code's files are not a public API and can change in any release. If you run a newer Claude Code than Orbit was tested with, Orbit tells you instead of showing wrong data.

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
- [x] Remote machines over ssh
- [x] Session → handoff note
- [x] 2.0: Now, Projects, History, Settings; continue with context; usage windows; "Don't send to AI" per project
- [x] Decisions with sources, evidence labels, file version compare
- [x] Other tools: Codex sessions (read-only) and ChatGPT export import

## License

[MIT](LICENSE)
