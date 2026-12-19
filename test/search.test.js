import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseQuery, snippet, SearchIndex } from '../server/search.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-search-'));
const w = (p, lines) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, lines.map((l) => JSON.stringify(l)).join('\n')); return p; };
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();

const t1 = w(path.join(tmp, 'a.jsonl'), [
  { type: 'user', timestamp: iso(now - 3600e3), message: { content: 'Fix the flaky payment webhook test' } },
  { type: 'assistant', timestamp: iso(now - 3500e3), message: { content: [{ type: 'text', text: 'The webhook retries twice; I made the test wait for both.' }, { type: 'tool_use', name: 'Bash', input: { command: 'grep secret-in-tool-output' } }] } },
  { type: 'user', timestamp: iso(now - 3400e3), toolUseResult: {}, message: { content: [{ type: 'tool_result', content: 'secret-in-tool-output' }] } },
  { type: 'assistant', isSidechain: true, timestamp: iso(now - 3300e3), message: { content: 'subagent chatter about webhook' } },
]);
const note = path.join(tmp, 'proj', 'HANDOFF.md');
fs.mkdirSync(path.dirname(note), { recursive: true });
fs.writeFileSync(note, '# Payments handoff\nNext: deploy webhook fix to staging.');

const indexer = {
  byKey: new Map([
    ['s1', { key: 's1', cwd: '/work/pay', transcript: t1 }],
    ['s2', { key: 's2', cwd: '/work/old', transcript: null, promptLog: [{ ts: now - 90 * 86400e3, text: 'old webhook idea from history' }] }],
  ]),
};
const handoffs = { items: [{ id: 'h1', path: note, dir: path.dirname(note), project: '/work/pay', kind: 'handoff', title: 'Payments handoff', mtime: fs.statSync(note).mtimeMs }] };

describe('search', () => {
  it('parses phrases and exclusions', () => {
    expect(parseQuery('Deploy "Payment Webhook" -staging')).toEqual({ all: ['deploy', 'payment webhook'], not: ['staging'] });
    expect(parseQuery('  ')).toEqual({ all: [], not: [] });
  });

  it('cuts a snippet around the first hit', () => {
    const text = 'word '.repeat(100) + 'needle ' + 'tail '.repeat(100);
    const s = snippet(text, text.toLowerCase(), ['needle']);
    expect(s).toContain('needle');
    expect(s.startsWith('…')).toBe(true);
    expect(s.length).toBeLessThan(260);
  });

  it('finds prompts, replies, history-only sessions and notes, never tool output or subagents', async () => {
    const ix = new SearchIndex(indexer, handoffs);
    await ix.refresh();
    const r = ix.search({ q: 'webhook' });
    const keys = r.groups.map((g) => g.key ?? g.hid);
    expect(keys).toEqual(expect.arrayContaining(['s1', 's2', 'h1']));
    expect(r.groups.find((g) => g.key === 's1').count).toBe(2); // prompt + reply, not the sidechain
    expect(r.groups[0].key).toBe('s1'); // recent prompt hit outranks a 90-day-old one
    expect(ix.search({ q: 'secret-in-tool-output' }).total).toBe(0);
    expect(ix.search({ q: 'subagent' }).total).toBe(0);
  });

  it('applies phrase, exclusion, kind, folder and date filters', async () => {
    const ix = new SearchIndex(indexer, handoffs);
    await ix.refresh();
    expect(ix.search({ q: '"payment webhook"' }).total).toBe(1);
    expect(ix.search({ q: 'webhook -staging' }).groups.some((g) => g.hid === 'h1')).toBe(false);
    expect(ix.search({ q: 'webhook', kinds: ['handoff'] }).groups.map((g) => g.hid)).toEqual(['h1']);
    expect(ix.search({ q: 'webhook', cwd: '/work/old' }).groups.map((g) => g.key)).toEqual(['s2']);
    expect(ix.search({ q: 'webhook', since: now - 7 * 86400e3 }).groups.some((g) => g.key === 's2')).toBe(false);
  });

  it('re-reads a transcript only when it changes', async () => {
    const ix = new SearchIndex(indexer, handoffs);
    await ix.refresh();
    const before = ix.files.get(t1).entries;
    await ix.refresh();
    expect(ix.files.get(t1).entries).toBe(before);
    fs.appendFileSync(t1, '\n' + JSON.stringify({ type: 'user', timestamp: iso(now), message: { content: 'also rotate the api keys' } }));
    await ix.refresh();
    expect(ix.search({ q: 'rotate' }).total).toBe(1);
  });
});
