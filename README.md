# Orbit

Mission control for Claude Code. Every session — started from the terminal, VS Code/JetBrains, or the Claude Desktop app, in any folder — in one local web app, with a built-in terminal to resume them.

## Run

```bash
npm install
npm run build
npm start            # opens your browser with a one-time sign-in link
```

Or install the `orbit` command: `npm link`, then run `orbit` from anywhere. Running `orbit` again while it is up just reopens the browser.

Options: `--no-open`, `--port=4777`. Extra Claude config dirs: `ORBIT_EXTRA_CLAUDE_DIRS=/path/a:/path/b`.

## What it reads

| Source | Path | Notes |
|---|---|---|
| Prompt history | `~/.claude/history.jsonl` | Kept forever by Claude Code; survives transcript cleanup |
| Transcripts | `~/.claude/projects/*/*.jsonl` | Titles, cost, tokens, files edited, full conversation |
| Live sessions | `~/.claude/sessions/*.json` | Working / waiting status; dead PIDs ignored |
| Desktop app | `~/Library/Application Support/Claude/local-agent-mode-sessions` (mac), `%APPDATA%\Claude` (win), `~/.config/Claude` (linux) | Title, folder, model, transcript. Prompts, emails, configs never exposed |

`CLAUDE_CONFIG_DIR` is honoured. Orbit is read-only except one opt-in action: **Keep for 1 year** sets `cleanupPeriodDays: 365` in `settings.json` (backed up first, written atomically).

Transcript summaries are cached in `~/.orbit/summary-cache.json` (dir 0700, files 0600).

## Security

Orbit gives a browser tab a real shell, so:

- Binds `127.0.0.1` only. Host header pinned (DNS-rebinding defence).
- One-time sign-in token → `HttpOnly; SameSite=Strict` cookie → redirect to a clean URL. Token rotates after each use; the current link lives in `~/.orbit/link` (0600).
- Every `/api` and `/ws` call needs the cookie and a same-origin (or absent) `Origin`; `null` is rejected. Mutations need an `X-Orbit` header (forces a CORS preflight Orbit never answers).
- Strict CSP, `Referrer-Policy: no-referrer`, all transcript markdown sanitized with DOMPurify.
- Processes are spawned with argument arrays, never shell strings. Resume only accepts session ids from the index; shells only open in known folders.
- Terminals strip the parent's Claude session markers (`CLAUDE_CODE_CHILD_SESSION` etc.). Otherwise a session started from Orbit, when Orbit itself was launched from inside Claude Code, would silently not save its transcript.

## Develop

```bash
npm test                # vitest: source readers, env scrubbing, auth
npm run dev:web         # Vite on :5173, proxies to a running Orbit on :4777
```

## Roadmap

1. Session browser — Board, Workspace (tree + tabs + terminal), Timeline ✅
2. Handoff library — finds `*handoff*` notes and Claude plans in folders you choose, links them to projects and sessions, "Continue from this handoff" ✅
3. Search + timeline — SQLite FTS5 over prompts, transcripts and handoffs; per-day swimlanes
4. Auto summaries — opt-in `claude -p` summaries, cached
Then: transcript archive (with size cap), idle notifications, Windows/Linux CI, remote machines, cloud sessions.
