# Orbit 2.0: architecture, gap analysis and implementation plan

Status: **approved 2026-12-21 (see section 8). Phases 0–5 committed; 1.0 release needs approval.**
Inputs: the Orbit 2.0 product strategy (ChatGPT), the Orbit redesign brief, community research, and an audit of the current code.

---

## 0. Summary and position

I accept the strategy's core idea, **Orbit organises the work people do with Claude Code, not just the sessions**, and its release order (best Claude Code companion first, continuity second, other providers third).

I disagree with five specifics and explain why in section 3:

1. **Objectives should not be the primary unit in 1.0.** They should be derived and optional, not a structure people must maintain.
2. **Outputs should be a project tab in 1.0, not a top-level destination.** It becomes top-level only when it is reliable.
3. **"Verified" overclaims.** Orbit can show *recorded evidence* (a test command exited 0), not verification. Use Claimed / Recorded / Accepted / Needs review.
4. **The "Pro" pricing tier conflicts with an MIT-licensed local app** and should not shape the 1.0 architecture.
5. **The provider-independent foundation should be thin:** a canonical data model and an adapter interface. No speculative abstractions for providers we have not read real data from.

The plan has six phases (section 6). Phase 0 changes no screens: it builds the foundation (canonical model, provider adapters, Orbit's own local store) under the existing UI, so nothing regresses while the new experience is built on top.

---

## 1. Baseline: what exists today

**Released:** v0.5.4 on npm and GitHub.

**Uncommitted work in progress (0.6):**
- Home / Work / Library navigation and a next-step engine.
- A reply box for agents Orbit started, with permission-choice buttons.
- A project context panel, LibraryNav, ProjectContext and ReplyBox components.
- A public landing page (`docs/index.html`).
- Design-system cleanup (8 type sizes, 3 radii, contrast-safe colours).
- A Playwright UI audit (`npm run audit:ui`).
- A server guard that blocks resuming a running session.

**Code size:** about 3,400 lines of server code and 3,800 lines of web code. 47 unit tests. CI on macOS, Windows and Linux.

| Area | Module(s) | What it does |
|---|---|---|
| Sources | `server/sources/transcripts.js`, `history.js`, `live.js`, `desktop.js`, `jobs.js`, `memory.js`, `handoffs.js`, `toolkit.js`, `account.js`; `server/remote.js` | Read Claude Code data (transcripts, prompt history, live sessions, Desktop app, background agents, memory and CLAUDE.md, handoff and plan notes, MCP/plugins/skills/hooks, account) and other machines over ssh |
| Index | `server/indexer.js` (+ JSON cache) | Merges sources into sessions and projects; cost, tokens, files touched, activity |
| Search | `server/search.js` | In-memory full-text index over prompts, replies and notes |
| Summaries | `server/summarize.js` | Opt-in `claude -p` summaries: headline, summary, done, decisions, open (JSON cache) |
| Archive | `server/archive.js` | Brotli copies of every transcript, restore, size cap (manifest v2) |
| Terminals | `server/pty.js` | Real PTYs for resume, new agent, shell, attach, cloud, ssh; reply and screen endpoints |
| Export | `server/export.js` | Handoff note from a session |
| Auth and security | `server/auth.js`, `server/index.js` hooks | One-time link, then cookie; Host/Origin checks; X-Orbit header on mutations; strict CSP; 127.0.0.1 only |
| Storage | `~/.orbit/` | `config.json`, `sessions.json` (auth), `summaries.json`, `summary-cache.json`, `archive/`, server and link files |
| UI | `web/src/views/*`, `components/*` | Board/Home, Workspace, Timeline, Search, Handoffs, Agents, Memory, Toolkit, palette, panels |

**Facts verified during the audit that matter for 2.0:**
- **`~/.claude/file-history/<session>/<hash>@vN`** holds numbered earlier versions of every file Claude edited. Transcripts contain `file-history-snapshot` records linking versions to steps, but Orbit currently skips them (`server/jsonl.js`). This makes file versions and comparison feasible for Claude-edited files, from real data.
- **Summaries already extract decisions and open items,** but they are not linked to the messages they came from and are not tracked over time.
- **Orbit has no store for things the user says,** such as "accepted", "reviewed" or "this decision was replaced". Only caches and config. 2.0 needs one.
- **Node 20 reached end of life in April 2026,** but `package.json` still says `>=20` and CI tests 20 and 22.
- **Background agents have no process ID in their state files.** "Waiting" comes from `claude agents` output, which still reports months-old agents as blocked. Reliable liveness needs investigation (Phase 1).

---

## 2. Target architecture

### 2.1 Layers

```
Providers (read-only)      Claude Code · Claude Desktop · other machines (ssh) · [later] Codex · ChatGPT export
      │  adapters: discover(), read(), live(), capabilities
Canonical model            Project · Session · Event · LiveState · Agent · FileVersion · Usage · Note · Memory · Tool
      │
Derivation (pure, cached)  projects, live state, decisions, open work, outputs/versions, usage windows, changes-since
      │
Orbit store (user facts)   accepted, reviewed, pinned, corrections, superseded, objectives, exclusions, budgets
      │
API (local, authenticated) /api/v2/* alongside existing /api/*
      │
UI                         Now · Projects (Overview, Conversations, Outputs, Decisions, Knowledge, More) · History · Settings
```

**Principles:**
- Provider files are never modified, except Claude Code's retention setting, which Orbit changes only when the user asks and backs up first (as today).
- Everything derived can be rebuilt from sources.
- Only user statements live in the Orbit store.

### 2.2 Canonical model (sketch)

```ts
type Provider = 'claude-code' | 'claude-desktop' | 'remote' | 'codex' | 'chatgpt-import';
interface Capabilities { resume: boolean; reply: 'orbit-terminal' | 'none'; live: boolean; files: boolean; versions: boolean; usage: 'tokens' | 'none'; }
interface Session { key; provider; id; projectKey; title; startedAt; lastActiveAt; origin; machine?; live?: LiveState; usage: Usage; capabilities: Capabilities; }
interface Event { sessionKey; seq; ts; kind: 'user'|'assistant'|'tool_use'|'tool_result'|'snapshot'; text?; tool?; input?; ok?: boolean; fileVersions?: FileVersionRef[]; }
interface FileVersion { path; sessionKey; seq; version; size; storedAt: string /* provider path, never copied unless archived */; }
interface Decision { id; projectKey; text; sourceRefs: { sessionKey; seq }[]; origin: 'summary'|'user'; state: 'proposed'|'accepted'|'superseded'; supersededBy?; at; }
interface Claim { id; sessionKey; text; evidence: { kind: 'test'|'file'|'command'; ref; ok: boolean }[]; label: 'claimed'|'recorded'|'accepted'|'needs-review'; }
```

The existing session shape maps onto this almost one-to-one. Phase 0 adds `provider`, `capabilities` and stable `seq` numbers on events, which deep links and source references need.

### 2.3 Orbit's own store

- **Format:** append-only, versioned JSONL logs in `~/.orbit/workbook/` (`decisions.jsonl`, `reviews.jsonl`, `objectives.jsonl`, `prefs.json`). Folded in memory at start-up. File mode 0600, atomic writes, schema version and migrations.
- **Why not SQLite yet:** `node:sqlite` is still marked experimental in Node 22. A native SQLite module would add a second fragile native dependency next to `node-pty` on Windows. User-fact volume is small (thousands of rows), which JSONL handles easily.
- The store sits behind a small interface, so moving to `node:sqlite` later is a contained change.
- **Node requirement:** raise to `>=22` (20 is past end of life). CI moves to 22 and 24.

### 2.4 Provider capability matrix

| Provider | Discover | Read conversation | Live state | Reply from Orbit | Resume | File versions | Usage |
|---|---|---|---|---|---|---|---|
| Claude Code (CLI/IDE) | yes | yes | yes | only if Orbit started it | yes (never while running) | yes (file-history) | tokens |
| Claude Desktop app | yes | yes | partial | no | in the Desktop app | no | partial |
| Other machines (ssh) | yes | yes (on demand) | yes | no | yes, over ssh | no | tokens |
| Codex CLI (2.0) | to verify: local session logs | to verify | to verify | to verify | to verify | to verify | to verify |
| ChatGPT (2.0) | user-supplied export only | yes, from export | no | no | no | no | no |

The UI reads capabilities, never provider names, to decide which actions to show. That is what keeps "no unsupported replies or approvals" enforceable.

### 2.5 Invariants (carried over and enforced by tests)

- Bound to 127.0.0.1; auth on every route and WebSocket; Host/Origin checks; X-Orbit header on mutations; strict CSP; no external network calls except opt-in summaries and user-configured ssh.
- Orbit never types anything the user did not write and send. It never resumes a running session.
- Nothing is sent to an AI without consent. Per-project exclusions are honoured by search, summaries and the continuation brief.
- **Performance budget:** first paint under 1.5 s with 1,000 sessions; Now page update under 200 ms; memory under 400 MB with 1,000 sessions.

---

## 3. Where I agree and disagree with the strategy

| Strategy proposal | My position | Reason |
|---|---|---|
| Work and objectives, not sessions | **Agree with the direction; disagree on timing and shape** | Orbit's real data is folders and sessions. Inferring "objectives" is unreliable and asking users to maintain them adds admin. 1.0: a project "Where this stands" plus open work, derived from summaries and notes. 1.5: suggested objectives grouped from related sessions, confirmed with one click, never required. |
| Five destinations (add Outputs) | **Four in 1.0; Outputs as a project tab plus a History filter** | Orbit can only identify files Claude *edited*. It cannot know which are deliverables. A top-level page full of incidental edits would erode trust. The strategy itself says to ship it at project level first. |
| Reported / Verified / Accepted / Needs review | **Adopted (decision 2), with a strict Verified rule** | Verified only when a specific recorded result supports the claim; otherwise Reported. Accepted is the user's explicit word, kept in the Orbit store. |
| Decision Inbox using verified waiting | **Agree.** Replace the 3-day cutoff with liveness evidence | Phase 1 investigates what `claude agents` exposes. Without proof of life, show old agents under "Possibly stale (last activity 87 days ago)" instead of hiding them or calling them waiting. |
| What changed since last review | **Agree: the top 1.0 feature** | Needs a reviewed-at mark per item in the Orbit store. Cheap, high value, deterministic (no AI). |
| Continue with context (editable brief and preview) | **Agree** | Builds on the existing handoff export and summaries. The preview lists exactly what Orbit will send: nothing hidden, nothing extra. |
| Decision history with sources and supersession | **Agree, Phase 4** | Change the summary prompt to return message `seq` references; track accept and supersede in the store. |
| Outputs with versions and compare | **Agree, Phase 4. More feasible than the strategy assumed** | `file-history` gives real versions for Claude-edited files. Compare uses a local diff. No snapshots of our own are needed. |
| Overlapping-file warning | **Agree.** Already prototyped | Worded as "both sessions edited `rate.ts`", never "conflict". |
| Semantic "Ask" search | **Defer to 2.0, opt-in** | Needs embeddings or an AI call over private data. 1.0 uses full-text search plus summaries plus deep links to exact messages. |
| Message actions (save as decision, continue from here, compare…) | **Limit to supported actions** | 1.0: Copy, Save as note, Mark as decision, Open file. "Continue from here" only if Claude Code's fork or rewind is supported by the session's version. |
| Provider-independent foundation | **Agree, kept thin** | Canonical model plus adapter registry plus capabilities now. Codex adapter only after reading real Codex logs. ChatGPT through user-chosen export only. |
| Pro tier ($10/mo) | **Do not design for it now** | Paywalled code inside an MIT local app is trivially removed. If monetisation is wanted later, options are a separate closed add-on, sponsorship, or hosted features (sync or team), all of which conflict less with local-first. Product value first. |
| Indigo accent | **Neutral** | Choose one brand accent in the design phase. Teal (waiting) and amber (working) stay as status colours. |
| Three adaptive layouts (Focus / Overview / Monitor) | **Agree as layout patterns, not modes** | Pages choose their layout. No mode switch for users. |
| Glass frame, solid content; follow system theme | **Agree** (already decided) | Includes the reduced-transparency fallback. |

---

## 4. Feature-by-feature gap analysis

Action: **Reuse** (as is), **Refactor** (same feature, new home or internals), **Redesign** (new UX on existing logic), **New**.

| # | Capability | Today | 2.0 target | Action | Phase |
|---|---|---|---|---|---|
| 1 | Session discovery (CLI, IDE, Desktop, remote) | sources + indexer | Same, through provider adapters with capabilities | Refactor | 0 |
| 2 | Live state (working / waiting) | live.js, account | Liveness with evidence; "possibly stale" group | Refactor + New | 1 |
| 3 | Background agents | jobs.js, Agents page | In the Decision Inbox and Working on Now; Agents page kept as a History filter | Redesign | 1 |
| 4 | Decision Inbox | Home next steps (WIP) | Waiting items with Claude's question, origin, capability-aware actions | Redesign | 1 |
| 5 | What changed since last review | none | Events since the last review mark; per-item acknowledge | New | 1 |
| 6 | Start something / new agent | Home StartBox (WIP), newHere | Composer as the hero when nothing needs you; project picker; advanced options collapsed | Redesign | 1 |
| 7 | Reply to agents | ReplyBox + /reply (WIP) | Same, capability-gated; permission choices; tests | Reuse | 1 |
| 8 | Usage | per-session tokens and cost | Rolling 5-hour and weekly windows; by project and model; user thresholds (no "% remaining") | New (derivation) | 1 |
| 9 | Notifications | browser notify on waiting | Rules: decisions, failures, completions | Refactor | 3 |
| 10 | Projects list | Board tiles, Workspace tree | Projects page: current state, needs-you count, last activity, pins | Redesign | 2 |
| 11 | Project overview | ProjectPane, context panel (WIP) | Overview tab: where this stands, open work, recent changes, next step | Redesign | 2 |
| 12 | Conversation reader | SessionPane | Session page: conversation, changes, context, activity, terminal tabs; deep links to messages | Redesign | 2 |
| 13 | Terminals | pty.js, Workspace tabs | Session › Terminal tab and a quick-open; still kept mounted | Refactor | 2 |
| 14 | Files changed | filesTouched | Project › Outputs tab: files Claude edited, by session, latest version | Refactor | 2 |
| 15 | File versions and compare | none (data in file-history, skipped) | Versions from file-history; local diff; accepted version | New | 4 |
| 16 | Handoff notes and plans | handoffs.js, Handoffs page, export.js | Project › Knowledge and Notes; export from Session; "Continue from note" | Refactor | 2 |
| 17 | Continue with context | handoffPrompt, continueHandoff | Continuation brief: options (resume / note / new with context), evidence, editable preview | Redesign + New | 2 |
| 18 | AI summaries | summarize.js | Same, plus message references; feeds "where this stands" | Refactor | 2 → 4 |
| 19 | Decisions | summary.decisions (per session) | Project decision history: proposed / accepted / superseded, with sources | New | 4 |
| 20 | Memory and CLAUDE.md | memory.js, Memory page | Project › Knowledge (plain names, technical detail on demand) + History filter | Refactor | 2 |
| 21 | Toolkit (MCP, plugins, skills, hooks) | toolkit.js, Toolkit page | Project › More › Tools; global view in Settings | Refactor | 2–3 |
| 22 | Search | search.js, Search page | History › Find with categories and deep links; Ask deferred | Redesign | 3 |
| 23 | Timeline | Timeline page | History › Timeline view | Refactor | 3 |
| 24 | Archive and restore | archive.js, panel, CLI | History › Kept by Orbit; Settings › Storage | Refactor | 3 |
| 25 | Machines (ssh) | remote.js, panel | Settings › Computers; sources visible on projects | Refactor | 3 |
| 26 | Cloud sessions | Agents cloud panel | Now (start or attach) + History filter | Refactor | 3 |
| 27 | Retention fix | /api/retention | Settings › Storage; banner only when at risk | Reuse | 3 |
| 28 | Overlapping edits warning | prototyped (Bridge, discarded) | Now and Project: "both edited X" | New (re-implement) | 4 |
| 29 | Claims and evidence | none | Claimed / Recorded / Accepted / Needs review on session outcomes | New | 4 |
| 30 | Corrections, supersession, objectives | none | Orbit store; suggested objectives from related sessions | New | 4 |
| 31 | Conversation outline | none | Outline from user requests and major events | New | 4 |
| 32 | Privacy controls | summaries consent only | Per-project exclusion (search, summaries, brief); local delete of archive | New | 3 |
| 33 | Onboarding | first-run handoff setup | Zero-session and 500-session paths | New | 3 |
| 34 | Command palette ⌘K | Palette | Same, plus actions for every place | Reuse | 1 |
| 35 | CLI (archive, restore, export) | bin/orbit.js | Unchanged; `orbit export` stays the remote protocol | Reuse | — |
| 36 | Landing page | docs/index.html (WIP) | Updated to the 1.0 positioning and screenshots | Refactor | 3 |
| 37 | UI audit | scripts/ui-audit.mjs | Run in CI on every PR | Refactor | 0 |
| 38 | Codex adapter | none | Read local Codex sessions once the format is verified | New | 5 |
| 39 | ChatGPT import | none | Import from a user-chosen export file | New | 5 |
| 40 | Portable context package | handoff export | Provider-neutral continuation brief | Refactor | 5 |

**Nothing is removed.** Every 0.5 page maps to a 2.0 home (section 5). The classic board stays permanently, as a choice in Settings › Appearance (decision 8).

---

## 5. Where every existing page goes

| 0.5 page | 2.0 home |
|---|---|
| Board | Now (adaptive) |
| Workspace | Projects › Project › Session (tree becomes the project's Conversations; terminals in the Session › Terminal tab) |
| Timeline | History › Timeline |
| Search | History › Find |
| Handoffs | Project › Knowledge (notes) + History filter |
| Agents (background, cloud) | Now (Decision Inbox, Working) + History filter "Background and cloud" |
| Memory | Project › Knowledge + History filter |
| Toolkit | Project › More › Tools + Settings › Tools overview |
| Archive panel | History › Kept by Orbit + Settings › Storage |
| Machines panel | Settings › Computers |
| Summaries panel | Settings › AI summaries |

---

## 6. Phased plan with acceptance criteria

Each phase is released only when its criteria pass: unit tests, the Playwright audit (both themes, three sizes), and a real-data run.

### Phase 0: Foundation (no visible change)

- Canonical model types; provider adapter interface; Claude Code, Desktop and remote wrapped as adapters; `capabilities` on every session.
- Event `seq` numbers; parse `file-history-snapshot` records (index only, no UI).
- Orbit store (`~/.orbit/workbook`) with schema version, migrations, 0600, atomic writes.
- Node `>=22`; CI on 22 and 24; UI audit in CI.
- Feature-parity checklist test covering every 0.5 route and page.

**Acceptance:**
- All existing tests pass, plus new adapter and store tests.
- `/api/index` output is identical before and after on demo data (snapshot test).
- Existing `~/.orbit` data (config, archive manifest v2, summaries) loads unchanged.
- No measurable slowdown (index build within ±10% on 1,000 synthetic sessions).

**Status: done (2026-12-21).** Results:
- `server/providers.js`: provider and capabilities on every session. Real data: 331 sessions (112 Claude Code, 219 Desktop app); 0 running sessions offered for resume.
- `server/store.js`: workbook at `~/.orbit/workbook` (0700 folder, 0600 logs, schema 1, torn-line safe, compaction, migrations hook).
- Event `seq` and `uuid` on every conversation event. `loadFileVersions` reads `file-history-snapshot` records (real data: 225 versions of 86 files in one session, 81 ms on a 38 MB transcript). Read-only `GET /api/v2/session/versions`.
- Node `>=22` with a plain-language check at start-up; CI on 22 and 24; UI audit job (`--strict`) in CI.
- Tests: 57 passing (10 new). Parity: `/api/index` on demo data matches the 0.5 baseline (`test/fixtures/parity-0.5.json`); all 36 0.5 routes still registered.
- Speed: index of 331 real sessions in ~0.2 s; provider tagging costs 0.03 ms per 1,000 sessions. (No pre-change timing was captured, so the ±10% check was done on the only new step.)

### Phase 1: Frame and Now (1.0, part 1)

- Glass frame (sidebar: + New work, search, Now, Projects, History, pinned projects, usage, Settings); solid content; follows system theme; reduced-transparency fallback.
- Adaptive Now: Needs you → What changed → Continue → Working → Start → Recent; empty sections hidden.
- Decision Inbox with liveness evidence; "possibly stale" group; capability-aware actions.
- What changed since last review, with per-item acknowledge.
- Usage meter: rolling 5 hours and this week, by project and model, user thresholds.

**Acceptance:**
- On real data, no item marked "waiting" without live evidence; stale agents appear only under "possibly stale".
- The Answer button appears only where `capabilities.reply` allows it. A test asserts zero unsupported replies.
- "What changed" lists only events after the last review mark; acknowledging persists across restarts.
- Usage totals match a direct sum over transcript usage records (test). The label never says "remaining".
- UI audit: zero defects except documented exceptions; WCAG AA contrast in both themes.

**Status: done (2026-12-21).** Results:
- Glass frame (sidebar: New work, Search, Now, Projects, History, pinned projects, usage, Settings), solid content panel, system fonts, ink accent, theme follows the system (Settings: System/Light/Dark), reduced-transparency fallback.
- Now: Needs you (Claude's question, capability-aware Answer/Open), Waiting a long time (background agents parked over a week), While you were away / Since you last looked (per-item Seen, Mark all as seen, persisted in the workbook; first visit shows the last 24 hours), Working (plain-language activity), Continue (open items from summaries), Start (hero when quiet), Recently.
- Usage: hourly tokens per model in the index (cache v4); `/api/v2/usage` (5 hours, week, by project and model, cache reads separate, busiest-5-hours scale); thresholds in the workbook; never "% remaining".
- Fixes found on real data: long-wait line overflow; raw shell commands in activity lines; sidebar count now matches Needs you.
- Fixed a real concurrency bug: all 7 atomic writers used a fixed temp-file name, so two Orbit processes saving at once could crash one. Tests now use their own Orbit folder.
- Checks: 59 unit tests (6 consecutive green runs); 19 end-to-end checks (`npm run test:e2e`, in CI); strict UI audit 78 screens; real-data screenshots light and dark.
- Not tested: "Answer" on an agent Orbit started (would use the user's Claude account).

### Phase 2: Projects and Sessions (1.0, part 2)

- Projects list (current state, needs-you count, last activity, pins, idle folded).
- Project page tabs: Overview, Conversations, Outputs (files Claude edited), Knowledge (memory, CLAUDE.md, notes, plans), More (tools, usage, settings). Decisions shows summary decisions read-only until Phase 4.
- Session page: Conversation (deep links), Changes, Context, Activity, Terminal; reply box; handoff export.
- Continue with context: options with evidence, and an editable brief preview showing exactly what will be sent.

**Acceptance:**
- Every Workspace capability is reachable within 2 clicks of the Project page (parity test).
- Continue offers "resume" only when the session is resumable and not running (test).
- The brief preview equals the text actually sent (test).
- Usability: identify a returning project's state in under 30 seconds (scripted review of 3 projects).

**Status: done (2026-12-22).** Results:
- Projects list: what each project is doing now or last achieved, waiting/working state, sessions, cost, last activity, pins (shared with the sidebar), projects idle 30+ days folded.
- Project page with breadcrumb (Projects › project › Session): Continue, New session, Shell, Show in folder; tabs Overview (where this stands from the latest summary, labelled as reported, with source; still open; recent conversations; notes; activity), Conversations, Outputs (files Claude edited, by session), Knowledge (project rules, memory, notes and plans), Decisions (reported by summaries, with source session and date), More (tools, usage by model, folder).
- Session workbench unchanged in capability, now one click from a project; new Changes tab lists Claude Code's saved versions per file (`/api/v2/session/versions`).
- Continue with context (`server/continuation.js`): options running / resume / note / new with evidence and a recommendation; never offers to resume a running session; the editable brief is exactly what a new session receives.
- `GET /api/v2/project` serves a project page in one request.
- Fixes found by the audit: session tab row overflowing at laptop width; session view cut off on phones; reply button still teal (now ink); stray type sizes.
- Checks: 65 unit tests (6 new), 31 end-to-end checks (12 new: parity of project actions, one-click session, running-session guard, brief sent verbatim via an intercepted request), strict audit on 126 screens, real-data run (28 projects).
- Not measured: the "understand a project in under 30 seconds" target needs real users; the Context/Activity session tabs from the plan are covered by the existing summary card and tool-call toggle rather than new tabs.

### Phase 3: History, Settings, onboarding, privacy (1.0 release)

- History: Find (categories, filters, deep links), Timeline, Kept by Orbit, notes and plans, background and cloud.
- Settings: appearance, notifications, AI summaries, storage (archive, retention, exclusions, local delete), computers, tools, keyboard, about (independence statement).
- Onboarding for zero sessions and for many sessions. Landing page, README and screenshots updated.

**Acceptance:**
- Excluded projects never appear in search results, summaries or briefs (test).
- Archive delete removes only Orbit's copies and confirms first (test).
- First run with zero sessions leads to a started agent in 2 interactions.
- Release checklist: parity test, audit, real-data run, performance budget met.

**Phase 3 status (2026-12-22): built, not yet released.**
- History: Find, Timeline, Kept by Orbit (new), Notes and plans, Background and cloud, What Claude knows. 0.5 Toolkit moved to Settings › Tools (old `toolkit` page id redirects there).
- Settings page replaces the gear menu and the archive, machines and summaries dialogs (same components, shown inline): appearance (incl. classic board), notifications (rules: waiting, finished), AI summaries, storage (retention + archive), privacy, other computers, tools, keyboard, about (independence statement, version).
- Privacy: `server/privacy.js` (workbook log `exclusions`; a folder and everything inside it). Applied in search, summarizer (no new summaries, existing ones hidden, never queued) and the continuation brief (`privateBrief`). Routes `GET/POST /api/v2/privacy`.
- Delete Orbit's copies: `Archive.forget()` removes only files under `~/.orbit/archive` and records them in manifest `dropped` so sync does not copy them back. `POST /api/v2/archive/forget` requires `confirm: true`; the UI confirms inline and says what is lost.
- Onboarding: zero sessions → steps + composer in the home folder (or any folder inside it; server checks with realpath). Existing users → one-time "Orbit found N conversations in M projects" card.
- README, landing page and screenshots (`scripts/screenshots.mjs`, demo data) updated.
- Results: unit 70/70 (5 new in `test/phase3.test.js`); e2e 48/48 incl. private project out of search/summaries/brief, delete refused without confirmation, delete keeps Claude Code's transcript, first run starts an agent in 2 interactions (request intercepted, no real agent); strict audit 174 screens clean; real data 331 sessions / 28 projects, no script errors.
- Follow-up done: Find restyled to the ink accent (search marks neutral, colour only for status); demo GIF re-recorded from demo data (`scripts/demo-gif.mjs`, Chrome screencast + system ffmpeg, 45 s, 2.6 MB).

### Phase 4: Continuity (1.5)

- Decision history with message references; accept, supersede and correct, stored in the workbook.
- Claimed / Recorded / Accepted / Needs review on outcomes (evidence from tool results: exit status, files written).
- Outputs: versions from file-history, local diff, accepted version.
- Overlapping-edit warnings; conversation outline; suggested objectives (confirm with one click).

**Acceptance:**
- Every decision shown links to at least one source message.
- No outcome is labelled "Recorded" without a matching tool result.
- Version compare matches the file-history content exactly (test).

**Phase 4 status (2026-12-22): done.**
- `server/evidence.js`: checks are recognised by the program that starts a shell segment (never words elsewhere, never here-document bodies). Labels: Verified (a passing check of the claimed kind after the last file change), Needs review (the last such check failed), Reported (anything else), Accepted (you). When `|`, `;` or `||` hides the exit code, the runner's own printed summary (e.g. "Tests 70 passed", "1 failing") or an echoed `exit $?` is used; unclear output stays Reported. A file write alone never verifies a claim.
- Decisions with sources: matched to the transcript message they came from (distinctive-word overlap ≥ 50%, ≥ 2 words). Unsourced decisions are counted, not shown. Accept, correct and supersede are stored in the workbook (`decisions`); outcome verdicts in `outcomes`; accepted file versions in `accepted-versions`.
- Deep links: any source or check opens the session at that exact message (tool calls unfold, the result too).
- Version compare: Myers line diff of Claude Code's file-history copies (or the file now); accepted version per file.
- Overlapping edits: files two sessions edited within a day; on Now only when one is still running, on the project overview always.
- Conversation outline: your requests in a session, click to jump.
- Real data (196 sessions with transcripts): 128 checks recognised; 126 had their exit code hidden by a pipe, of which test runs 61 pass / 6 fail / 9 unclear, builds 63 / 3 / 3, type checks 5 / 2 / 47 unclear (tsc output mixed with other commands). Only 1 session has an AI summary, so most outcomes are Reported until summaries are run.
- Results: unit 83/83; e2e 63/63 (incl. no Verified without a matching passing result, every decision shown has a source, compare equals file-history bytes); strict audit 186 screens.
- The audit's overlap check now measures only the visible part of text (clipped by scroll boxes), which removed false positives without hiding visible overlaps.
- Suggested objectives (`server/objectives.js`): sessions in a project from the last 60 days are linked when they edited the same file, share two words used by at most a fifth of the project's sessions, or share one word used by only those two. Groups of 2–12 are offered on the project overview; one click confirms (named after the shortest title, renamable), "Not related" is remembered (workbook `objectives`). Real data: 3 suggestions across 28 projects. Unit 85/85, e2e 67/67, audit 192 screens.
- Labels use Claude Code's own terms (2026-12-22): Search, Deleted sessions, Handoffs & plans, Background agents, Memory; project tabs Sessions, Files, Memory; Settings Remote machines, Plugins & MCP.

### Phase 5: Beyond Claude Code (2.0)

- Codex adapter (after reading real Codex logs); ChatGPT import from a user-chosen export; provider-neutral continuation brief; normalised usage with per-provider caveats.

**Acceptance:**
- Capability matrix enforced per provider.
- Imported data stays local.
- No provider shows actions it cannot perform.

**Phase 5 status (2026-12-22): done.**
- Real Codex data read first (Codex Desktop, CLI 0.153–0.160; 33 rollouts, zstd-compressed). Rollouts carry `item_completed` records (UserMessage, AgentMessage, CommandExecution with the real exit code, FileChange with paths, McpToolCall) and `token_usage_record`. Older rollouts without them fall back to model-facing messages. Helper threads (`thread_source` subagent / guardian review) are hidden like Claude Code sidechains.
- `server/sources/codex.js` → the same summary and event shapes as Claude transcripts, so search, objectives, overlaps, summaries (on request) and evidence labels work unchanged. Commands become `exec_command` tool calls with "Exit code N" on failure; `apply_patch` writes count as file changes. Folder names from Codex's `local-projects` are used only for Codex's own internal folders.
- `server/sources/chatgpt*.js` + `server/zip.js`: import from a zip or `conversations.json` (upload ≤ 512 MB, zip64 refused with a clear message). Keeps the branch ChatGPT shows (`current_node`), drops hidden and thinking nodes, keeps tool calls. Stored 0600 under `~/.orbit/imports/chatgpt/`; re-import updates by id; one-click delete. Not shown as a project.
- Capabilities (`server/providers.js`): Codex and ChatGPT have resume, reply, live and versions off; summaries only on request (never in automatic runs). Enforced server-side too (resume 400, compare 404) and shown as a table in Settings › Other tools.
- Usage: Claude meter counts Claude only; Codex tokens are reported beside it (OpenAI's `input_tokens` include cached input, split out as cache reads). No cost is guessed for Codex.
- Continuation: the brief names the tool of the last session ("in Codex"); "Copy for another tool" gives a portable version that names the project folder. Resume is offered only for Claude sessions.
- Not done: resuming Codex sessions from Orbit (`codex resume`) — the CLI is not installed here, so it could not be tested; ChatGPT import tested on a synthetic export in the documented format, not a real one.
- Real data: 10 Codex sessions (22 helper threads hidden) in 4 projects; 55 checks recognised (42 pass, 13 fail), 180 file changes; index +0.6 s; Codex sessions appear in search.
- Results: unit 97/97; e2e 86/86; strict audit 210 screens.

---

## 7. Regression protection

- **Parity test:** every 0.5 route answers, and every 0.5 page's key action is reachable in the new UI.
- **Snapshot tests on demo data for `/api/index`** before and after each refactor.
- **Playwright audit in CI.** New end-to-end flows: answer (Orbit terminal), resume, continue from note, restore deleted, search deep link.
- **Data compatibility:** `~/.orbit` read without migration loss; archive manifest v2 untouched; summaries cache reused.
- **Classic board kept permanently** behind Settings › Appearance › Start page; the parity test guards it.
- **Real-data run before each release,** on your machine, with long titles, hundreds of sessions and stale agents.

---

## 8. Decisions (agreed 2026-12-21)

1. **Four destinations in 1.0** (Now, Projects, History, Settings); Outputs is a project tab plus a History filter.
2. **Labels: Reported / Verified / Accepted / Needs review.** Rule: *Verified* only when a specific recorded result supports the claim (for example a test command run after the change exited 0); its tooltip states that. Otherwise *Reported*.
3. **Minimum Node 22**; CI on 22 and 24.
4. **The uncommitted 0.6 work rolls into Phase 1.**
5. **No pricing in the 1.0 architecture.**
6. **Accent colour: Ink (neutral)**, chosen 2026-12-21 over indigo: black primary buttons in light, white in dark; colour reserved for status (teal Waiting, amber Working) and the orange logo.
7. **Background agents** have no process id in `claude agents --json`; "blocked" means parked and answerable any time. Replace the 3-day cutoff: under 7 days in Needs you, older in a collapsed "Waiting a long time" group with its age (never hidden, never called dead).

9. **Colour carries meaning** (2026-12-22, revises 6): the user found the all-ink UI flat. Three clearly separated text tones (text / secondary / details), section headings in full text colour at 15px, a grey page behind white cards; indigo (`--act`) for everything clickable that is not a primary button and for selected navigation; status colours on sections (Needs you teal, Working amber, Continue edged indigo). Primary buttons stay ink.

10. **Now adapts to the ideal user's three questions** (2026-12-22): what waits or runs, where did I leave off, what happened this week. When something waits, Needs you leads. When nothing does, Continue and Start sit side by side at the top, then "This week" (projects active in 7 days: running/waiting, sessions, tokens, last result). Parked agents move below; the welcome card hides after three visits.

11. **"Private" becomes "Don't send to AI"** (2026-12-23): Orbit is single-user and local, so hiding a project from your own search had no purpose. The switch now only controls what leaves the computer: no AI summaries, and nothing from its history in a new session's brief or its portable copy. Search covers every project.
12. **Project search by topic** (2026-12-23): name matches first (each word), then projects whose sessions, notes or summaries mention the words (whole words; titles and summaries weigh more than prompts, prompts more than replies; Claude Code's automatic recap counts lightly), each with the matching line.

8. **The classic board stays permanently** (2026-12-22), as a Start page choice in Settings › Appearance. New designs ship next to the old ones; nothing is retired without approval.

### Original questions


1. **Four destinations in 1.0** (Outputs as a project tab), or five from the start?
2. **Labels:** Claimed / Recorded / Accepted / Needs review (mine) or Reported / Verified / Accepted / Needs review (strategy)?
3. **Raise the minimum to Node 22?** (Node 20 is past end of life.)
4. **The uncommitted 0.6 work:** fold it into Phase 1 (recommended; the reply box, server guard, audit and design cleanup are reused), or release it first as 0.6?
5. **Pricing:** agree to leave monetisation out of the 1.0 architecture?
6. **Brand accent colour:** decide in Phase 1 design, with two options shown?

## 9. Main risks

| Risk | Mitigation |
|---|---|
| Claude Code changes its file formats | Adapters isolate format; compatibility checks already exist (`server/compat.js`); tests per known version |
| Liveness of background agents stays unreliable | Show evidence and a "possibly stale" group; never claim waiting without proof |
| Summaries cost money and leave the computer | Opt-in, per-project exclusions, cost shown, deterministic features first |
| Scope creep toward an IDE or project manager | Non-goals listed; every feature must reduce time-to-context (section 13 targets of the strategy) |
| Big-bang redesign regressions | Phase 0 foundation, parity test, classic UI switch, real-data runs |
