import { describe, it, expect } from 'vitest';
import { continuation, projectOutputs } from '../server/continuation.js';

const DAY = 864e5;
const now = Date.UTC(2026, 11, 21, 12);
const project = { name: 'acme-api', cwd: '/w/acme-api', exists: true };
const sess = (o) => ({ key: o.key, id: o.key, origin: 'cli', cwd: '/w/acme-api', cwdExists: true, transcript: '/t.jsonl', resumable: true, live: null,
  displayTitle: o.title ?? o.key, prompts: 5, lastPrompt: 'ship it', filesTouched: [], tokens: { input: 1 }, ...o });

describe('continue with context', () => {
  it('never offers to resume a running session; points to it instead', () => {
    const c = continuation({ project, sessions: [sess({ key: 'a', lastActiveAt: now - 60e3, live: { status: 'idle' } })], now });
    expect(c.recommended).toBe('running');
    expect(c.options.find((o) => o.id === 'resume')).toBeUndefined();
    expect(c.options[0].label).toMatch(/Answer/);
  });

  it('recommends resuming a recent session, with evidence', () => {
    const c = continuation({ project, sessions: [sess({ key: 'a', lastActiveAt: now - 2 * 3600e3 })], now });
    expect(c.recommended).toBe('resume');
    const r = c.options.find((o) => o.id === 'resume');
    expect(r.available).toBe(true);
    expect(r.evidence.join(' ')).toMatch(/Ended 2 h ago/);
  });

  it('prefers a note written after the last session', () => {
    const c = continuation({ project, sessions: [sess({ key: 'a', lastActiveAt: now - 3 * DAY })],
      notes: [{ id: 'n1', kind: 'handoff', title: 'Rate limits handoff', path: '/w/acme-api/HANDOFF.md', mtime: now - DAY }], now });
    expect(c.recommended).toBe('note');
    expect(c.brief).toContain('My latest note is in HANDOFF.md');
  });

  it('suggests a fresh start when the last session is old or cannot be resumed', () => {
    expect(continuation({ project, sessions: [sess({ key: 'a', lastActiveAt: now - 20 * DAY })], now }).recommended).toBe('new');
    const c = continuation({ project, sessions: [sess({ key: 'a', lastActiveAt: now - DAY, resumable: false, cwdExists: false })], now });
    expect(c.options.find((o) => o.id === 'resume')).toMatchObject({ available: false, unavailable: 'The project folder no longer exists.' });
  });

  it('builds the brief only from what Orbit knows, with relative paths', () => {
    const s = sess({ key: 'a', title: 'Rate limits for tenants', lastActiveAt: now - DAY, filesTouched: ['/w/acme-api/src/rate.ts', '/elsewhere/x.ts'] });
    const c = continuation({ project, sessions: [s], summaries: { a: { summary: '38 of 41 tests pass.', open: ['Fix TTL rounding'], decisions: ['Keep Redis'] } }, now });
    expect(c.brief).toMatch(/^Continue work in this project: acme-api\./);
    expect(c.brief).toContain('38 of 41 tests pass.');
    expect(c.brief).toContain('Still open:\n- Fix TTL rounding');
    expect(c.brief).toContain('Decisions made so far:\n- Keep Redis');
    expect(c.brief).toContain('- src/rate.ts');
    expect(c.brief).toContain('- /elsewhere/x.ts');
    expect(c.brief).toMatch(/tell me what you plan to do next\.$/);
  });

  it('lists outputs newest first with the sessions that touched them', () => {
    const o = projectOutputs([
      sess({ key: 'a', lastActiveAt: now - DAY, filesTouched: ['/w/acme-api/src/a.ts'] }),
      sess({ key: 'b', lastActiveAt: now, filesTouched: ['/w/acme-api/src/a.ts', '/w/acme-api/b.md'] }),
    ], '/w/acme-api');
    expect(o.map((x) => x.rel)).toEqual(['src/a.ts', 'b.md']);
    expect(o[0].sessions).toEqual(['a', 'b']);
  });
});
