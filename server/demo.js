import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * `orbit --demo`: build a believable, entirely fake Claude Code footprint in a temp dir and point Orbit at it.
 * Used for screenshots, docs and trying Orbit without exposing real sessions.
 */
const HOUR = 3600000, DAY = 24 * HOUR;

// Pre-written summaries so the demo shows them without calling Claude.
const SUMMARIES = {
  'Orders endpoint latency': {
    headline: 'Cut /v2/orders p95 from 900 ms to 140 ms with a covering index and batched lookups',
    summary: 'Profiled the orders endpoint and found an N+1 query on line items plus a sequential scan on orders.created_at. Added a covering index and batched the item lookups; p95 dropped to about 140 ms on the staging dataset.',
    done: ['Added covering index orders(tenant_id, created_at) INCLUDE (status, total)', 'Replaced per-order item queries with one batched query', 'Added a latency regression test with a 250 ms budget'],
    decisions: ['Kept pagination keyset-based instead of OFFSET'],
    open: ['Run the index migration on production during the low-traffic window', 'Check whether the CSV export endpoint has the same N+1'],
  },
  'Webhook retry tests': {
    headline: 'Integration tests for the webhook retry queue, including backoff and dead-lettering',
    summary: 'Wrote integration tests for the retry queue against a local Redis. Covered exponential backoff, the 5-attempt cap and dead-lettering; found and fixed an off-by-one that allowed a sixth attempt.',
    done: ['12 integration tests in test/webhooks/retry.test.ts', 'Fixed attempt counter off-by-one in src/webhooks/queue.ts', 'Fake clock helper for deterministic backoff timing'],
    decisions: ['Tests use a real Redis container, not a mock'],
    open: ['CI needs a Redis service added to the workflow'],
  },
  'DST double counting': {
    headline: 'Fixed nightly job double-counting events after the DST change',
    summary: 'The nightly aggregation used local midnight boundaries, so the 25-hour day after the DST change overlapped the next window. Switched windows to UTC and added a guard that refuses overlapping ranges.',
    done: ['Aggregation windows now computed in UTC', 'Overlap guard in jobs/nightly.py', 'Re-ran Nov 2–4 and corrected 18,204 duplicate rows'],
    decisions: ['Report dates stay in the tenant time zone; only the windows moved to UTC'],
    open: [],
  },
};

const PROJECTS = [
  { dir: 'acme-api', branch: 'feat/rate-limits', sessions: [
    ['Add per-tenant rate limiting to the public API', 'Rate limits for tenants', 0.02, 41, 6.84, true],
    ['Why is /v2/orders p95 at 900ms? Profile it', 'Orders endpoint latency', 2.3, 18, 3.12],
    ['Write integration tests for the webhook retry queue', 'Webhook retry tests', 6.1, 25, 4.4],
    ['Migrate auth middleware to the new session store', 'Session store migration', 12.4, 33, 7.9],
  ] },
  { dir: 'design-system', branch: 'main', sessions: [
    ['Audit Button and Input for keyboard focus and contrast', 'Focus + contrast audit', 0.15, 12, 1.92, 'idle'],
    ['Port the color tokens to CSS custom properties with dark mode', 'Tokens to CSS variables', 3.2, 21, 2.75],
    ['Document the Tooltip component with usage examples', 'Tooltip docs', 9.5, 7, 0.88],
  ] },
  { dir: 'data-pipeline', branch: 'fix/dedupe', sessions: [
    ['Nightly job double-counts events after the DST change. Find and fix', 'DST double counting', 1.1, 29, 5.31],
    ['Backfill March events into the warehouse in 1-day chunks', 'March backfill', 4.8, 15, 2.2],
    ['Add a data-quality check that fails the run on null user_ids', 'Null user_id check', 15.2, 9, 1.1],
  ] },
  { dir: 'marketing-site', branch: 'main', sessions: [
    ['Rewrite the pricing page hero and make it responsive', 'Pricing page hero', 1.9, 14, 1.65],
    ['Fix layout shift on the blog index (CLS 0.31)', 'Blog CLS fix', 7.7, 6, 0.7],
  ] },
  { dir: 'ml-experiments', branch: 'exp/distill', sessions: [
    ['Compare the distilled model against baseline on the eval set and chart it', 'Distillation eval', 2.9, 22, 8.4],
    ['Clean up the training notebook into a script with CLI flags', 'Notebook to CLI', 18.5, 11, 1.4],
  ] },
];

const DESKTOP = [
  ['Draft the Q3 roadmap memo from these notes', 'Q3 roadmap memo', 1.4],
  ['Summarize the customer interview transcripts by theme', 'Interview themes', 5.2],
  ['Turn this spreadsheet into a weekly KPI summary', 'Weekly KPI summary', 8.9],
];

const HANDOFFS = [
  ['acme-api', 'docs/session_handoff.md', 0.3, `# Session Handoff — Tenant rate limits

## Where things stand
- Token-bucket limiter in \`src/limits/bucket.ts\`, wired into the gateway middleware.
- Limits come from \`tenants.plan\`; defaults: free 60/min, pro 600/min, enterprise configurable.
- 38 of 41 integration tests pass. The 3 failures are the burst tests: Redis TTL rounding.

## Next steps
1. Fix TTL rounding (use PX, not EX) and re-run \`npm run test:int\`.
2. Add the \`X-RateLimit-*\` headers to the OpenAPI spec.
3. Load-test with k6 at 2x peak before enabling for all tenants.

## Decisions
- Per-tenant, not per-key: support asked for it and it matches billing.
`],
  ['data-pipeline', 'HANDOFF.md', 1.2, `# Handoff: DST double counting

Root cause: the nightly window used local midnight; on the DST change the window was 25h.
Fixed by computing windows in UTC. Backfill for the two affected days is **not** run yet.

Next: run \`make backfill DAYS=2026-03-08,2026-03-09\` and compare totals with the finance export.
`],
  ['design-system', 'SESSION-HANDOFF-2026-12-10.md', 7, `# Session Handoff — Tokens to CSS variables

All color tokens are now CSS custom properties. Dark mode works for Button, Input, Card.
Still on hex values: Tooltip, Toast. Storybook theme switcher added.
`],
  ['ml-experiments', 'session-notes.md', 3, `# Distillation eval notes

Distilled model: 96.1% of baseline accuracy at 38% of the latency. Charts in \`reports/eval.png\`.
Open question: rerun with the long-context split before deciding.
`],
];

export function makeDemo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-demo-'));
  const home = path.join(root, 'home');
  const claude = path.join(home, '.claude');
  const desktop = path.join(home, '.config', 'Claude');
  const orbitHome = path.join(home, '.orbit');
  const now = Date.now();
  const summaries = {};
  const w = (p, data) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };
  const jl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
  const uuid = () => crypto.randomUUID();

  const history = [];
  for (const p of PROJECTS) {
    const cwd = path.join(home, 'Projects', p.dir);
    fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
    w(path.join(cwd, 'README.md'), `# ${p.dir}\n`);
    for (const [prompt, title, daysAgo, turns, cost, live] of p.sessions) {
      const id = uuid();
      const end = now - daysAgo * DAY;
      const start = end - Math.min(turns * 6 * 60000, 10 * HOUR);
      const rows = [{ type: 'ai-title', aiTitle: title, sessionId: id }];
      const step = (end - start) / turns;
      const followups = ['Looks good, keep going', 'Run the tests', 'Can you explain that change?', 'Ship it', 'Try a simpler approach'];
      for (let i = 0; i < turns; i++) {
        const t = new Date(start + i * step).toISOString();
        const text = i === 0 ? prompt : followups[i % followups.length];
        history.push({ display: text, pastedContents: {}, timestamp: start + i * step, project: cwd, sessionId: id });
        rows.push({ type: 'user', sessionId: id, cwd, gitBranch: p.branch, version: '2.1.300', entrypoint: 'cli', timestamp: t, message: { role: 'user', content: text } });
        rows.push({ type: 'assistant', sessionId: id, cwd, gitBranch: p.branch, version: '2.1.300', timestamp: t, message: {
          role: 'assistant', model: 'claude-opus-5-5',
          usage: { input_tokens: 1200, output_tokens: 640, cache_read_input_tokens: 42000, cache_creation_input_tokens: 3000 },
          content: [
            { type: 'text', text: i === 0 ? `I'll start by reading the relevant code in \`src/\`, then propose a plan.\n\n**Plan**\n1. Find the current implementation\n2. Make the change with tests\n3. Run the suite` : 'Done. Tests pass locally. Next I would tidy the edge cases.' },
            ...(i % 3 === 1 ? [{ type: 'tool_use', id: uuid(), name: 'Edit', input: { file_path: path.join(cwd, 'src', `${title.split(' ')[0].toLowerCase()}.ts`) } }] : []),
          ],
        } });
      }
      rows.push({ type: 'cost-state', sessionId: id, totalCostUSD: cost, totalLinesAdded: turns * 9, totalLinesRemoved: turns * 3 });
      const enc = cwd.replace(/[^A-Za-z0-9]/g, '-');
      const tfile = path.join(claude, 'projects', enc, `${id}.jsonl`);
      w(tfile, jl(rows));
      if (SUMMARIES[title]) {
        const st = fs.statSync(tfile);
        summaries[id] = { ...SUMMARIES[title], model: 'haiku', at: end + HOUR, sig: `t:${st.size}:${Math.floor(st.mtimeMs)}`, costUSD: 0.004, partial: false };
      }
      if (live) {
        const pid = live === 'idle' ? process.ppid : process.pid;
        w(path.join(claude, 'sessions', `${pid}.json`), JSON.stringify({
          pid, sessionId: id, cwd, name: p.dir, status: live === 'idle' ? 'idle' : 'busy', startedAt: start,
          updatedAt: now - 60000, kind: 'interactive', entrypoint: 'cli', version: '2.1.300',
        }));
      }
    }
  }
  history.sort((a, b) => a.timestamp - b.timestamp);
  w(path.join(claude, 'history.jsonl'), jl(history));
  // Fake account profile (Claude Code keeps it in .claude.json next to the config dir).
  w(path.join(claude, '.claude.json'), JSON.stringify({ oauthAccount: {
    displayName: 'Alex', emailAddress: 'alex@example.com', organizationName: 'Example Co',
    organizationType: 'claude_max', organizationRateLimitTier: 'default_claude_max_5x', billingType: 'stripe_subscription',
    subscriptionCreatedAt: new Date(now - 200 * DAY).toISOString(), hasExtraUsageEnabled: false,
  },
  mcpServers: {
    github: { type: 'http', url: 'https://api.githubcopilot.com/mcp/' },
    postgres: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-postgres'] },
  },
  claudeAiMcpEverConnected: ['claude.ai Gmail', 'claude.ai Google Drive', 'claude.ai Notion'],
  }));
  // Demo plugins, skills and hooks.
  const plug = (name, desc, skills) => {
    const dir = path.join(claude, 'plugins', 'cache', 'demo-market', name, '1.2.0');
    w(path.join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name, description: desc, version: '1.2.0' }));
    for (const [sk, d] of skills) w(path.join(dir, 'skills', sk, 'SKILL.md'), `---\nname: ${sk}\ndescription: ${d}\n---\n`);
    return dir;
  };
  const p1 = plug('docs-helper', 'Search and cite your internal docs while you code.', [['cite-docs', 'Find the right internal doc and quote it with a link.']]);
  w(path.join(p1, '.mcp.json'), JSON.stringify({ mcpServers: { search: { command: 'node', args: ['server.js'] } } }));
  const p2 = plug('review-kit', 'Code review checklists and a reviewer agent.', [['review-pr', 'Review a pull request against the team checklist.'], ['security-pass', 'Look for injection, auth and secrets issues in a diff.']]);
  w(path.join(p2, 'agents', 'reviewer.md'), '---\nname: reviewer\n---\n');
  const p3 = plug('release-notes', 'Draft release notes from merged PRs.', [['draft-notes', 'Turn merged PRs into user-facing release notes.']]);
  w(path.join(claude, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: Object.fromEntries(
    [['docs-helper', p1], ['review-kit', p2], ['release-notes', p3]].map(([n, d]) => [`${n}@demo-market`, [{ scope: 'user', installPath: d, version: '1.2.0', installedAt: new Date(now - 40 * DAY).toISOString(), lastUpdated: new Date(now - 3 * DAY).toISOString() }]])) }));
  w(path.join(claude, 'skills', 'changelog-style', 'SKILL.md'), '---\nname: changelog-style\ndescription: How we write changelog entries — tense, scope, links.\n---\n');
  w(path.join(home, 'Projects', 'acme-api', '.mcp.json'), JSON.stringify({ mcpServers: { 'staging-db': { command: 'uvx', args: ['mcp-server-postgres'] } } }));
  w(path.join(home, 'Projects', 'acme-api', '.claude', 'skills', 'api-conventions', 'SKILL.md'), '---\nname: api-conventions\ndescription: Error shapes, pagination and versioning rules for acme-api.\n---\n');
  w(path.join(claude, 'settings.json'), JSON.stringify({
    cleanupPeriodDays: 365,
    enabledPlugins: { 'docs-helper@demo-market': true, 'review-kit@demo-market': true, 'release-notes@demo-market': false },
    hooks: {
      PostToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'npx prettier --write' }] }],
      Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }],
    },
  }, null, 2));
  w(path.join(claude, 'plans', 'calm-orbiting-heron.md'), '# Plan: per-tenant rate limits\n\n## Context\nSupport wants limits per tenant, aligned with billing plans.\n\n## Steps\n1. Token bucket in Redis\n2. Middleware + headers\n3. Load test\n');

  const base = path.join(desktop, 'local-agent-mode-sessions', 'demo-account', 'demo-org');
  for (const [prompt, title, daysAgo] of DESKTOP) {
    const id = `local_${uuid()}`;
    w(path.join(base, `${id}.json`), JSON.stringify({
      sessionId: id, cliSessionId: uuid(), title, userSelectedFolders: [], initialMessage: prompt,
      createdAt: now - daysAgo * DAY - HOUR, lastActivityAt: now - daysAgo * DAY, model: 'claude-opus-5-5', isArchived: false,
    }));
  }

  for (const [dir, rel, daysAgo, body] of HANDOFFS) {
    const f = path.join(home, 'Projects', dir, rel);
    w(f, body);
    const t = new Date(now - daysAgo * DAY);
    fs.utimesSync(f, t, t);
  }
  w(path.join(orbitHome, 'config.json'), JSON.stringify({ handoffRoots: [path.join(home, 'Projects')] }));
  w(path.join(orbitHome, 'summaries.json'), JSON.stringify({ v: 1, items: summaries }));

  return { root, home, claude, desktop, orbitHome };
}
