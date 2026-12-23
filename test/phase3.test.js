import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Throwaway Claude and Orbit folders, set before any server module reads the environment.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-p3-'));
const claude = path.join(tmp, 'claude');
process.env.ORBIT_HOME = path.join(tmp, 'orbit');
process.env.CLAUDE_CONFIG_DIR = claude;
process.env.ORBIT_DEMO = '1';

const A = '11111111-2222-4333-8444-555555555555';
const B = '99999999-2222-4333-8444-555555555555';
const proj = path.join(claude, 'projects', '-work-pay');
const line = (id, text) => JSON.stringify({ type: 'user', sessionId: id, cwd: '/work/pay', timestamp: '2026-01-01T00:00:00Z', message: { role: 'user', content: text } }) + '\n';

let Exclusions, Workbook, SearchIndex, Summarizer, continuation, Archive, archiveRoot;
beforeAll(async () => {
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, `${A}.jsonl`), line(A, 'first session'));
  fs.writeFileSync(path.join(proj, `${B}.jsonl`), line(B, 'second session'));
  const old = new Date(Date.now() - 86400e3);
  for (const id of [A, B]) fs.utimesSync(path.join(proj, `${id}.jsonl`), old, old);
  ({ Exclusions } = await import('../server/privacy.js'));
  ({ Workbook } = await import('../server/store.js'));
  ({ SearchIndex } = await import('../server/search.js'));
  ({ Summarizer } = await import('../server/summarize.js'));
  ({ continuation } = await import('../server/continuation.js'));
  ({ Archive, archiveRoot } = await import('../server/archive.js'));
});

const fresh = () => new Exclusions(new Workbook(fs.mkdtempSync(path.join(tmp, 'wb-'))));
const sess = (key, cwd, text) => ({ key, id: key, cwd, lastActiveAt: Date.now() - 3600e3, startedAt: 0, title: `${text} title`, promptLog: [{ ts: Date.now(), text }, { ts: Date.now(), text: 'more' }], filesTouched: [`${cwd}/secret.ts`], displayTitle: `${text} title`, lastPrompt: text, prompts: 2 });

describe('privacy: excluded projects', () => {
  it('matches the folder and folders inside it, not look-alike siblings', () => {
    const ex = fresh();
    ex.set('/work/pay', true);
    expect(ex.has('/work/pay')).toBe(true);
    expect(ex.has('/work/pay/api')).toBe(true);
    expect(ex.has('/work/payroll')).toBe(false);
    expect(ex.has(null)).toBe(false);
    ex.set('/work/pay', false);
    expect(ex.has('/work/pay')).toBe(false);
    expect(() => ex.set('relative/path', true)).toThrow();
  });

  it('stay searchable: search is local, and "Don\'t send to AI" is about what leaves the computer', async () => {
    const byKey = new Map([['a', sess('a', '/work/pay', 'zebra invoice')], ['b', sess('b', '/work/shop', 'zebra cart')]]);
    const ix = new SearchIndex({ byKey }, { items: [{ id: 'h1', path: '/nope', title: 'zebra note', project: '/work/pay', dir: '/work/pay', kind: 'handoff', mtime: 1 }] });
    await ix.refresh();
    expect(ix.search({ q: 'zebra' }).groups.map((g) => g.key ?? g.hid).sort()).toEqual(['a', 'b', 'h1']);
    expect(ix.projects({ q: 'zebra' }).projects.map((p) => p.cwd).sort()).toEqual(['/work/pay', '/work/shop']);
  });

  it('filters by tool: ChatGPT and Codex apart from Claude Code, notes count as Claude Code', async () => {
    const byKey = new Map([
      ['a', { ...sess('a', '/work/pay', 'zebra invoice'), origin: 'cli' }],
      ['g', { ...sess('g', null, 'zebra facts'), origin: 'chatgpt' }],
      ['c', { ...sess('c', '/work/shop', 'zebra cart'), origin: 'codex' }],
    ]);
    const ix = new SearchIndex({ byKey }, { items: [{ id: 'h1', path: '/nope', title: 'zebra note', project: '/work/pay', dir: '/work/pay', kind: 'handoff', mtime: 1 }] });
    await ix.refresh();
    const keys = (tool) => ix.search({ q: 'zebra', tool }).groups.map((g) => g.key ?? g.hid).sort();
    expect(keys('chatgpt')).toEqual(['g']);
    expect(keys('codex')).toEqual(['c']);
    expect(keys('claude')).toEqual(['a', 'h1']);
    expect(keys(null)).toEqual(['a', 'c', 'g', 'h1']);
  });

  it('never get summaries, and existing ones are hidden', () => {
    const ex = fresh();
    const a = sess('a', '/work/pay', 'x'), b = sess('b', '/work/shop', 'y');
    const byKey = new Map([['a', a], ['b', b]]);
    const sm = new Summarizer({ byKey, get: (k) => byKey.get(k) });
    sm.isExcluded = (cwd) => ex.has(cwd);
    sm.items = { a: { headline: 'pay headline', summary: 'pay', done: [], decisions: [], open: [], sig: 'x' } };
    ex.set('/work/pay', true);
    expect(sm.get(a)).toBeNull();
    expect(sm.headlines()).toEqual({});
    expect(sm.candidates().keys).toEqual(['b']);
    sm.configure({ enabled: true });
    sm.available = () => true;
    sm.pump = () => {};
    expect(sm.enqueue(['a', 'b'])).toBe(1);
    expect(sm.queue).toEqual(['b']);
    sm.configure({ enabled: false });
  });

  it('never put their history into a continuation brief', () => {
    const project = { name: 'pay', cwd: '/work/pay', exists: true };
    const s = { ...sess('a', '/work/pay', 'private prompt'), transcript: '/t.jsonl', resumable: true, cwdExists: true, origin: 'cli', tokens: { input: 1 } };
    const summaries = { a: { summary: 'private summary', open: ['private open item'], decisions: ['private decision'] } };
    const open = continuation({ project, sessions: [s], summaries });
    expect(open.brief).toContain('private summary');
    const closed = continuation({ project, sessions: [s], summaries, excluded: true });
    for (const secret of ['private', 'secret.ts']) expect(closed.brief).not.toContain(secret);
    expect(closed.excluded).toBe(true);
  });
});

describe('deleting Orbit\'s archive copies', () => {
  it('removes only Orbit\'s copies, and the next sync does not bring them back', async () => {
    const a = new Archive();
    await a.sync();
    expect(a.sessionsFor(claude).size).toBe(2);
    const r = a.forget([A, 'not-an-id'], claude);
    expect(r.sessions).toBe(1);
    expect(r.files).toBe(1);
    // Claude Code's file is untouched; Orbit's copy is gone.
    expect(fs.existsSync(path.join(proj, `${A}.jsonl`))).toBe(true);
    expect(a.sessionsFor(claude).has(A)).toBe(false);
    expect(a.sessionsFor(claude).has(B)).toBe(true);
    const left = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(path.join(d, e.name)) : left.push(e.name); };
    walk(archiveRoot());
    expect(left.some((n) => n.startsWith(A))).toBe(false);
    expect(left.some((n) => n.startsWith(B))).toBe(true);
    // Still remembered after a restart, so it is not copied again.
    const again = new Archive();
    await again.sync({ force: true });
    expect(again.sessionsFor(claude).has(A)).toBe(false);
  });
});
