import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { writeImport } from './sources/chatgpt-format.js';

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
    ['Design the idempotency keys for payment retries', 'Idempotency keys design', 47, 26, 5.6],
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
    ['Set up the first fine-tuning run and log everything to wandb', 'First fine-tuning run', 63, 19, 4.1],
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


// Tool calls, results and Claude Code file-history snapshots for a few sessions, so evidence labels,
// decision sources and version compare have something real to work with in the demo.
const ORDERS_V1 = `export async function listOrders(db, tenant, cursor) {\n  const orders = await db.query('SELECT * FROM orders WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 50', [tenant]);\n  for (const o of orders) {\n    o.items = await db.query('SELECT * FROM line_items WHERE order_id = $1', [o.id]);\n  }\n  return orders;\n}\n`;
const ORDERS_V2 = `export async function listOrders(db, tenant, cursor) {\n  const orders = await db.query(\n    'SELECT id, status, total, created_at FROM orders WHERE tenant_id = $1 AND created_at < $2 ORDER BY created_at DESC LIMIT 50',\n    [tenant, cursor ?? new Date()],\n  );\n  for (const o of orders) {\n    o.items = await db.query('SELECT * FROM line_items WHERE order_id = $1', [o.id]);\n  }\n  return orders;\n}\n`;
const ORDERS_NOW = `export async function listOrders(db, tenant, cursor) {\n  const orders = await db.query(\n    'SELECT id, status, total, created_at FROM orders WHERE tenant_id = $1 AND created_at < $2 ORDER BY created_at DESC LIMIT 50',\n    [tenant, cursor ?? new Date()],\n  );\n  const items = await db.query('SELECT * FROM line_items WHERE order_id = ANY($1)', [orders.map((o) => o.id)]);\n  const byOrder = Map.groupBy(items, (i) => i.order_id);\n  for (const o of orders) o.items = byOrder.get(o.id) ?? [];\n  return orders;\n}\n`;
const TRAILS = {
  'Orders endpoint latency': ({ cwd, id, at, uuid, claude, w }) => {
    const file = path.join(cwd, 'src', 'orders.ts');
    const fh = path.join(claude, 'file-history', id);
    w(path.join(fh, 'a1b2c3d4@v1'), ORDERS_V1);
    w(path.join(fh, 'a1b2c3d4@v2'), ORDERS_V2);
    w(file, ORDERS_NOW);
    let n = 0;
    const t = () => new Date(at + (n++) * 20000).toISOString();
    const say = (text) => ({ type: 'assistant', sessionId: id, cwd, timestamp: t(), message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text }] } });
    const call = (name, input, out, error = false) => {
      const tid = uuid();
      return [
        { type: 'assistant', sessionId: id, cwd, timestamp: t(), message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: tid, name, input }] } },
        { type: 'user', sessionId: id, cwd, timestamp: t(), toolUseResult: { stdout: out }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, is_error: error, content: out }] } },
      ];
    };
    const snap = (v) => ({ type: 'file-history-snapshot', messageId: uuid(), snapshot: { trackedFileBackups: { [file]: { backupFileName: `a1b2c3d4@v${v}`, version: v, backupTime: t() } } } });
    return [
      say('The list endpoint pages with OFFSET today. I will keep pagination keyset-based on created_at instead of OFFSET, because OFFSET gets slower on deep pages.'),
      snap(1), ...call('Edit', { file_path: file, old_string: 'LIMIT 50', new_string: 'AND created_at < $2 ...' }, 'The file src/orders.ts has been updated.'),
      ...call('Bash', { command: 'npm test -- orders' }, 'Exit code 1\n  orders › latency budget: p95 612 ms > 250 ms\n  1 failing, 41 passing', true),
      say('The N+1 on line items is still there. Batching the item lookups into one query with ANY($1).'),
      snap(2), ...call('Edit', { file_path: file, old_string: 'for (const o of orders) {', new_string: 'const items = …' }, 'The file src/orders.ts has been updated.'),
      ...call('Bash', { command: 'npm test -- orders' }, '  orders › latency budget: p95 138 ms ≤ 250 ms\n  42 passing (3.1s)'),
      ...call('Bash', { command: 'npm run build' }, 'built in 4.2s'),
      say('Added a covering index orders(tenant_id, created_at) INCLUDE (status, total) in migration 0042, replaced the per-order item queries with one batched query, and added a latency regression test with a 250 ms budget. p95 is about 140 ms on staging.'),
    ];
  },
  'Webhook retry tests': ({ cwd, id, at, uuid }) => {
    const tid = uuid();
    return [
      { type: 'assistant', sessionId: id, cwd, timestamp: new Date(at).toISOString(), message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'The tests use a real Redis container, not a mock, so backoff timing is exercised against the real queue.' }, { type: 'tool_use', id: tid, name: 'Bash', input: { command: 'npm run test:int -- webhooks' } }] } },
      { type: 'user', sessionId: id, cwd, timestamp: new Date(at + 30000).toISOString(), toolUseResult: { stdout: '' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, is_error: true, content: 'Exit code 1\n  Error: connect ECONNREFUSED 127.0.0.1:6379\n  11 passing, 1 failing' }] } },
    ];
  },
};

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
  // Orbit's transcript archive: a gzip copy of every transcript. Sessions older than 30 days were
  // "deleted by Claude Code" and survive only here. Slot formula matches server/archive.js slotFor().
  const slot = 'cfg-' + crypto.createHash('sha1').update(path.resolve(claude)).digest('hex').slice(0, 10);
  const archived = {};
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
      if (TRAILS[title]) rows.push(...TRAILS[title]({ cwd, id, at: end - 10 * 60000, uuid, claude, w }));
      rows.push({ type: 'cost-state', sessionId: id, totalCostUSD: cost, totalLinesAdded: turns * 9, totalLinesRemoved: turns * 3 });
      const enc = cwd.replace(/[^A-Za-z0-9]/g, '-');
      const tfile = path.join(claude, 'projects', enc, `${id}.jsonl`);
      w(tfile, jl(rows));
      const st0 = fs.statSync(tfile);
      const rel = `projects/${enc}/${id}.jsonl`;
      const gzBuf = zlib.brotliCompressSync(fs.readFileSync(tfile));
      w(path.join(orbitHome, 'archive', slot, ...rel.split('/')) + '.br', gzBuf);
      archived[`${slot}/${rel}`] = { size: st0.size, mtime: Math.floor(st0.mtimeMs), gz: gzBuf.length, at: now - HOUR, active: Math.floor(st0.mtimeMs) };
      if (daysAgo > 30) fs.rmSync(tfile);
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
  // Background sessions (claude --bg).
  const pj = (d) => path.join(home, 'Projects', d);
  const iso = (t) => new Date(t).toISOString();
  const JOBS = [
    ['a1c93f20', 'Upgrade the Postgres driver and fix deprecations', 'Upgrade pg to v9 across acme-api and fix every deprecation warning', 'working', 'acme-api', 0.01, null, 84000,
      [['working', 'Reading package.json and lockfile'], ['working', 'Upgraded pg 8.13 → 9.0; 14 deprecation warnings'], ['working', 'Fixed 9 of 14: pool.connect callbacks → promises']]],
    ['5be0d771', 'Nightly backfill check', 'Check last night\'s backfill row counts against the warehouse and flag gaps', 'blocked', 'data-pipeline', 0.3,
      'Two days have gaps (Dec 2, Dec 9). Re-run those chunks? It writes to the production warehouse.', 41000,
      [['working', 'Counting rows per day'], ['blocked', 'Found gaps on Dec 2 and Dec 9; waiting for approval to re-run']]],
    ['e4f2aa09', 'Write Storybook stories for Tooltip', 'Write Storybook stories for every Tooltip variant', 'done', 'design-system', 2.2, null, 23000,
      [['working', 'Listing Tooltip variants'], ['done', 'Added 7 stories in Tooltip.stories.tsx; all render']]],
    // Parked for weeks: still answerable, shown under "Waiting a long time", not as urgent.
    ['9c07be12', 'Translate the onboarding emails', 'Translate the five onboarding emails into German and Spanish', 'blocked', 'marketing-site', 41,
      'Should the German version use the formal "Sie" or the informal "du"? Your brand guide does not say.', 12000,
      [['working', 'Translating email 1 of 5'], ['blocked', 'Needs a decision on formal or informal German']]],
  ];
  for (const [id, name, intent, st, dir, daysAgo, needs, tokens, tl] of JOBS) {
    const t0 = now - daysAgo * DAY - HOUR;
    w(path.join(claude, 'jobs', id, 'state.json'), JSON.stringify({ state: st, tempo: st, detail: tl.at(-1)[1], needs, intent, name, tokens,
      sessionId: uuid(), cwd: pj(dir), createdAt: iso(t0), updatedAt: iso(t0 + tl.length * 600000), backend: 'daemon', cliVersion: '2.1.300',
      inFlight: { tasks: st === 'working' ? 1 : 0 }, providerEnv: {}, respawnFlags: [] }));
    w(path.join(claude, 'jobs', id, 'timeline.jsonl'), tl.map(([state, detail], i) => JSON.stringify({ at: iso(t0 + (i + 1) * 600000), state, detail, text: '' })).join('\n') + '\n');
  }
  // What Claude remembers.
  const mem = (dir, file, name, type, desc, body) => w(path.join(claude, 'projects', pj(dir).replace(/[^A-Za-z0-9]/g, '-'), 'memory', file),
    `---\nname: ${name}\ndescription: ${desc}\nmetadata:\n  type: ${type}\n---\n\n${body}\n`);
  mem('acme-api', 'tenant-limits-design.md', 'tenant-limits-design', 'project', 'Rate limits are per tenant, token bucket in Redis, aligned with billing plans', 'Limits come from the billing plan, not a config file.\n\n**Why:** support needs plan upgrades to lift limits instantly.');
  mem('acme-api', 'no-mocks-for-redis.md', 'no-mocks-for-redis', 'feedback', 'Integration tests use a real Redis container, never a mock', 'Mocks hid a TTL bug in March.\n\n**How to apply:** use the `redis` service in docker-compose.test.yml.');
  mem('acme-api', 'staging-db.md', 'staging-db', 'reference', 'Staging database is reached through the staging-db MCP server, read-only', 'Ask before any write; there is no write role.');
  mem('data-pipeline', 'dst-windows.md', 'dst-windows', 'project', 'Aggregation windows are UTC; report dates stay in the tenant time zone', 'Decided during the DST double-counting fix.');
  mem('data-pipeline', 'alex-prefers-sql.md', 'alex-prefers-sql', 'user', 'Alex prefers plain SQL over ORM code in pipeline jobs', 'Write SQL in .sql files next to the job.');
  for (const d of ['acme-api', 'data-pipeline']) {
    const mdir = path.join(claude, 'projects', pj(d).replace(/[^A-Za-z0-9]/g, '-'), 'memory');
    w(path.join(mdir, 'MEMORY.md'), '# Memory Index\n\n' + fs.readdirSync(mdir).filter((f) => f !== 'MEMORY.md').map((f) => `- [${f.replace('.md', '')}](${f})`).join('\n') + '\n');
  }
  w(path.join(claude, 'CLAUDE.md'), '# How I work\n\n- Explain the plan in three lines before editing.\n- Prefer small commits with clear messages.\n- Never push to main without asking.\n');
  w(path.join(pj('acme-api'), 'CLAUDE.md'), '# acme-api\n\n- Node 22, Fastify, Postgres 16\n- `npm test` runs unit + integration (needs docker)\n- API errors use the `{ error: { code, message } }` shape\n');
  // A second computer, shown as if read over ssh.
  const rs = (title, dir, daysAgo, prompts, cost, live) => {
    const id = uuid(), cwd = `/home/alex/${dir}`, t = now - daysAgo * DAY;
    return { key: id, id, origin: 'cli', cwd, cwdConfidence: 'high', cwdExists: true, title: null, aiTitle: title, agentName: null, displayTitle: title,
      firstPrompt: title, lastPrompt: 'Run the tests', prompts, userTurns: prompts, startedAt: t - 2 * HOUR, lastActiveAt: t, model: 'claude-opus-5-5',
      gitBranch: 'main', version: '2.1.300', tokens: { input: 1000, output: 30000, cacheRead: 900000, cacheWrite: 40000 }, costUSD: cost,
      linesAdded: 120, linesRemoved: 30, transcript: true, transcriptBytes: 200000, inHistory: true, resumable: true, archive: null, desktop: null,
      live: live ? { pid: 4242, cwd, name: dir, status: 'busy', startedAt: t - HOUR, updatedAt: now - 30000 } : null, activeHours: [Math.floor(t / HOUR)], filesTouchedCount: 4 };
  };
  const remoteSessions = [rs('Train the ranking model on the new click logs', 'ml-train', 0.01, 12, 3.4, true), rs('Fix flaky GPU test in CI', 'ml-train', 1.6, 8, 1.2), rs('Nginx config for the staging box', 'infra', 4.1, 5, 0.6)];
  const rproj = (dir) => { const ss = remoteSessions.filter((x) => x.cwd.endsWith(dir)); return { cwd: `/home/alex/${dir}`, name: dir, exists: true, sessions: ss.length, live: ss.filter((x) => x.live).length, lastActiveAt: Math.max(...ss.map((x) => x.lastActiveAt)), costUSD: ss.reduce((n, x) => n + x.costUSD, 0), origins: { cli: ss.length }, activity: new Array(30).fill(0).map((_, i) => (i > 25 ? 2 : 0)) }; };
  w(path.join(orbitHome, 'demo-remote.json'), JSON.stringify({ v: 1, version: '0.5.0', hostname: 'gpu-box', platform: 'linux', sessions: remoteSessions, projects: [rproj('ml-train'), rproj('infra')] }));

  w(path.join(orbitHome, 'config.json'), JSON.stringify({
    handoffRoots: [path.join(home, 'Projects')],
    remotes: [{ name: 'gpu-box', host: 'demo-gpu-box', command: 'orbit' }],
    cloud: [{ action: 'new', ref: null, title: 'Migrate the docs site to the new theme', cwd: null, at: now - 5 * HOUR }, { action: 'attach', ref: 'https://claude.ai/code/session_01DemoX4f9', title: null, cwd: null, at: now - 2 * DAY }],
  }));
  w(path.join(orbitHome, 'archive', 'manifest.json'), JSON.stringify({ v: 2, slots: { [slot]: claude }, files: archived, floor: 0 }));
  w(path.join(orbitHome, 'summaries.json'), JSON.stringify({ v: 1, items: summaries }));

  // Codex: two sessions in existing projects, one in a Codex-only project, one helper thread (hidden).
  const codex = path.join(home, '.codex');
  makeCodex(codex, home, now);
  // ChatGPT: an import, as if the person had chosen their export in Settings › Other tools.
  writeImport(path.join(orbitHome, 'imports', 'chatgpt'), CHATGPT(now));

  return { root, home, claude, desktop, orbitHome, codex };
}

/** One Codex rollout, in the record shapes real Codex Desktop writes (see server/sources/codex.js). */
function codexRollout({ id, cwd, start, model = 'gpt-5.5', helper = false, steps }) {
  const rows = [];
  let t = start;
  const at = () => new Date((t += 40000)).toISOString();
  rows.push({ timestamp: at(), type: 'session_meta', payload: { id, cwd, originator: 'Codex Desktop', cli_version: '0.160.1', source: 'vscode', thread_source: helper ? 'subagent' : 'user', model_provider: 'openai' } });
  rows.push({ timestamp: at(), type: 'turn_context', payload: { cwd, model } });
  let n = 0;
  const item = (it) => rows.push({ timestamp: at(), type: 'event_msg', payload: { type: 'item_completed', thread_id: id, item: { id: `item-${++n}`, ...it } } });
  for (const st of steps) {
    if (st.user) {
      rows.push({ timestamp: at(), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `<environment_context>\n  <cwd>${cwd}</cwd>\n</environment_context>` }, { type: 'input_text', text: st.user }] } });
      item({ type: 'UserMessage', content: [{ type: 'text', text: st.user, text_elements: [] }] });
    }
    if (st.say) item({ type: 'AgentMessage', content: [{ type: 'Text', text: st.say }], phase: 'final' });
    if (st.run) item({ type: 'CommandExecution', command: ['/bin/zsh', '-lc', st.run], cwd, status: st.exit ? 'failed' : 'completed', exit_code: st.exit || 0, aggregated_output: st.out || '' });
    if (st.edit) item({ type: 'FileChange', changes: Object.fromEntries(st.edit.map((f) => [path.join(cwd, f), { type: 'update', unified_diff: '' }])), status: 'completed' });
    rows.push({ timestamp: at(), type: 'token_usage_record', payload: { thread_id: id, usage: { input_tokens: 18000 + n * 900, cached_input_tokens: 12000, cache_write_input_tokens: 0, output_tokens: 600 + n * 40, reasoning_output_tokens: 0 } } });
  }
  return rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
}

function makeCodex(dir, home, now) {
  const w = (p, data) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };
  const day = new Date(now - 3600000).toISOString().slice(0, 10).replace(/-/g, '/');
  const research = path.join(dir, '.chatgpt-projects', 'g-p-demo0000000000000000000000000');
  fs.mkdirSync(research, { recursive: true });
  const sessions = [
    { id: '019b0c0d-0000-7000-8000-00000000c0d1', title: 'OpenAPI examples for rate-limit headers', cwd: path.join(home, 'Projects', 'acme-api'), start: now - 5 * HOUR, steps: [
      { user: 'Add response examples for the X-RateLimit headers to the OpenAPI spec, and make sure the contract tests still pass.', say: 'I will add the header examples to openapi.yaml and run the contract tests.' },
      { run: 'npm test -- contract', exit: 1, out: 'FAIL test/contract/headers.test.ts\n  ✕ documents X-RateLimit-Reset (12 ms)\nTests: 1 failed, 23 passed, 24 total' },
      { edit: ['openapi.yaml', 'test/contract/headers.test.ts'], say: 'The reset header was documented as a date; the API sends seconds. Fixed the spec and the test.' },
      { run: 'npm test -- contract', out: 'PASS test/contract/headers.test.ts\nTests: 24 passed, 24 total' },
      { say: 'Added examples for all three rate-limit headers. Contract tests pass (24 of 24).' },
    ] },
    { id: '019b0c0d-0000-7000-8000-00000000c0d2', title: 'Backfill late-arriving events', cwd: path.join(home, 'Projects', 'data-pipeline'), start: now - 2 * DAY, steps: [
      { user: 'Write a one-off backfill for events that arrived after the nightly window closed between Dec 1 and Dec 7.', say: 'I will add scripts/backfill_late.py with a dry-run flag first.' },
      { edit: ['scripts/backfill_late.py'] },
      { run: 'python scripts/backfill_late.py --dry-run --from 2026-12-01 --to 2026-12-07', out: 'Would insert 4,112 rows (0 duplicates)' },
      { say: 'Dry run finds 4,112 late rows and no duplicates. Run it without --dry-run when you are ready.' },
    ] },
    { id: '019b0c0d-0000-7000-8000-00000000c0d3', title: 'Compare job queue libraries', cwd: research, start: now - 4 * DAY, steps: [
      { user: 'Compare BullMQ, Graphile Worker and pg-boss for our retry and dead-letter needs. Short table please.', say: 'Graphile Worker and pg-boss keep jobs in Postgres, which you already run; BullMQ needs Redis. All three support retries with backoff; dead-lettering is built in only for BullMQ and pg-boss.' },
    ] },
    { id: '019b0c0d-0000-7000-8000-00000000c0d4', helper: true, cwd: path.join(home, 'Projects', 'acme-api'), start: now - 5 * HOUR, steps: [{ user: 'Review the diff for header names.', say: 'Header names match the API.' }] },
  ];
  const index = [];
  for (const x of sessions) {
    const stamp = new Date(x.start).toISOString().slice(0, 19).replace(/:/g, '-');
    w(path.join(dir, 'sessions', day, `rollout-${stamp}-${x.id}.jsonl`), codexRollout(x));
    if (x.title) index.push(JSON.stringify({ id: x.id, thread_name: x.title, updated_at: new Date(x.start).toISOString() }));
  }
  w(path.join(dir, 'session_index.jsonl'), index.join('\n') + '\n');
  w(path.join(dir, '.codex-global-state.json'), JSON.stringify({ 'local-projects': { 'g-p-demo': { id: 'g-p-demo', name: 'Queue research', rootPaths: [research] } } }));
}

/** A small ChatGPT export: the tree format ChatGPT uses, including a hidden system node and an edited branch. */
function CHATGPT(now) {
  const conv = (id, title, daysAgo, turns, model = 'gpt-5') => {
    const t0 = (now - daysAgo * DAY) / 1000;
    const mapping = { root: { id: 'root', message: null, parent: null, children: ['sys'] },
      sys: { id: 'sys', parent: 'root', children: ['m0'], message: { author: { role: 'system' }, content: { content_type: 'text', parts: [''] }, metadata: { is_visually_hidden_from_conversation: true } } } };
    let prev = 'sys';
    turns.forEach(([role, text], i) => {
      const nid = `m${i}`;
      mapping[nid] = { id: nid, parent: prev, children: [], message: { author: { role }, create_time: t0 + i * 60, content: { content_type: 'text', parts: [text] }, metadata: role === 'assistant' ? { model_slug: model } : {} } };
      mapping[prev].children.push(nid);
      prev = nid;
    });
    // An abandoned branch (an edited first question): not the one ChatGPT shows, so not imported.
    mapping.old = { id: 'old', parent: 'sys', children: [], message: { author: { role: 'user' }, create_time: t0, content: { content_type: 'text', parts: ['(earlier wording of the question)'] } } };
    mapping.sys.children.push('old');
    return { id, conversation_id: id, title, create_time: t0, update_time: t0 + turns.length * 60, current_node: prev, default_model_slug: model, mapping };
  };
  return [
    conv('6a0c0000-demo-chat-0001', 'Postgres advisory locks vs SKIP LOCKED', 6, [
      ['user', 'When should I use advisory locks instead of SELECT … FOR UPDATE SKIP LOCKED for a job queue?'],
      ['assistant', 'Use SKIP LOCKED when each job is a row: workers claim rows without blocking each other. Advisory locks fit when the thing you lock is not a row, such as "one migration at a time".'],
      ['user', 'And for rate limiting per tenant?'],
      ['assistant', 'Neither: keep a token bucket per tenant in Redis or a small table updated with a single UPDATE … RETURNING.'],
    ]),
    conv('6a0c0000-demo-chat-0002', 'Wording for the pricing page FAQ', 12, [
      ['user', 'Rewrite this FAQ answer so it is shorter: "Our plans are billed monthly and you can cancel at any time without any fees."'],
      ['assistant', 'Billed monthly. Cancel any time, no fees.'],
    ]),
    conv('6a0c0000-demo-chat-0003', 'Explain p95 vs average latency', 20, [
      ['user', 'Why do people report p95 latency instead of the average?'],
      ['assistant', 'The average hides the slow tail. p95 says 1 request in 20 is slower than this, which is what users notice.'],
    ]),
  ];
}
