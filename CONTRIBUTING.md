# Contributing to Orbit

Thanks for helping. Orbit is small on purpose: one local server, one web UI, no cloud.

## Setup

```bash
git clone https://github.com/swingsystems/orbit && cd orbit
npm install
npm run build
npm run demo        # sample data, safe for screenshots
npm start           # your real sessions
```

UI work with hot reload: run `npm start` in one terminal and `npm run dev:web` in another, then open http://localhost:5173.

## Before you open a PR

```bash
npm run typecheck && npm test && npm run build
```

- Keep PRs focused. One feature or fix per PR.
- Add a test for every bug fix and every new data source (`test/`, using fixture files, never real `~/.claude` data).
- UI changes: include a before/after screenshot taken with `npm run demo`, never with your own sessions.

## How Orbit reads Claude Code data

Claude Code's files are **not a public API** and change between releases. Rules for readers in `server/sources/`:

1. Never throw on unknown or malformed data. Skip the line, keep going.
2. Never write to `~/.claude` or the Desktop app's folder.
3. Expose only fields the UI needs. Never pass through system prompts, account emails, tokens or config.
4. When you confirm Orbit works with a newer Claude Code release, bump `TESTED_UP_TO` in `server/compat.js` in the same PR.

## Security-sensitive areas

Changes to `server/auth.js`, `server/pty.js`, `server/index.js` routes or markdown rendering need a clear explanation of why they are safe. See [SECURITY.md](SECURITY.md).

## Code of conduct

Be kind and assume good intent. See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
