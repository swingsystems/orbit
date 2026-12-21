# Security policy

Orbit gives a browser tab a real shell on your computer. We treat that seriously.

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private reporting instead:
repository → **Security** tab → **Report a vulnerability**.

Include what you found, how to reproduce it, and the Orbit, Claude Code, OS and browser versions.
You will get an acknowledgement within 7 days. Fixes for confirmed issues ship as a patch release,
and you will be credited unless you prefer not to be.

## Supported versions

Only the latest release receives security fixes.

## Threat model

Orbit assumes the person sitting at the computer is trusted, and that **web pages they visit are not**.

| Threat | Defence |
|---|---|
| Another device on the network | Server binds to `127.0.0.1` only |
| A malicious website calling `http://127.0.0.1:<port>` | Every `/api` and `/ws` request needs a session cookie (`HttpOnly`, `SameSite=Strict`); cross-site `Origin`s (including `null`) are rejected; state-changing requests need an `X-Orbit` header, which forces a CORS preflight Orbit never answers |
| DNS rebinding | `Host` header must be `127.0.0.1:<port>` or `localhost:<port>` |
| Leaked sign-in link | The link token is single-use, swapped for a cookie, and rotated. The link is stored in `~/.orbit/link` (mode 0600) |
| Script injection via transcripts or handoff files | Markdown is sanitized with DOMPurify (no images, iframes, forms, styles); strict Content-Security-Policy; `Referrer-Policy: no-referrer` |
| Command injection through session ids or paths | Processes are spawned with argument arrays, never shell strings. Resume only accepts ids from Orbit's index; shells open only in folders Orbit already knows; handoff files are opened by scanner id, never by user-supplied path |
| Prompt injection via a transcript during summaries | Summaries are off until you turn them on. They run your own `claude -p` with no tools (`--tools=`), no MCP servers, no settings or hooks, no saved session, from `~/.orbit/claude-run`, with a spending cap per call. The transcript is fenced as data, and the reply is parsed as JSON and shown as plain text, so a hostile transcript can at worst produce a misleading summary |
| Secrets in background-session state | `~/.claude/jobs/*/state.json` also holds the job's environment, launch flags and permission rules. Orbit reads an allow-list of display fields only; tests check that env values and flags never reach the page |
| Remote machines | Orbit runs your own `ssh` with `BatchMode=yes` (no password prompts) and `--` before the host; hosts are validated so they can't be read as ssh options; folders are single-quoted for the remote shell; session ids must be UUIDs. The other machine's answer is parsed as JSON and rendered like local data (sanitized markdown) |
| Orbit corrupting Claude Code config | Orbit is read-only over `~/.claude` except one opt-in action (retention), which backs up `settings.json`, writes atomically and validates |

Sign-in sessions are stored as SHA-256 hashes in `~/.orbit/sessions.json` (0600) and expire after 30 days.

## Out of scope

- Anyone who can already run code as your user (they can read `~/.claude` directly).
- Browser extensions with access to all sites.
