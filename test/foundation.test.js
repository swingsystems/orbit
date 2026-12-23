import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workbook, SCHEMA } from '../server/store.js';
import { providerOf, capabilitiesOf, withProvider } from '../server/providers.js';
import { loadFileVersions, loadTranscriptEvents } from '../server/sources/transcripts.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-found-'));

describe('workbook store', () => {
  it('keeps what the user said across restarts, with private files', () => {
    const dir = path.join(tmp(), 'workbook');
    const a = new Workbook(dir);
    const r = a.put('reviews', { item: 'session:1', state: 'reviewed' });
    a.put('reviews', { id: 'x', item: 'session:2' });
    a.del('reviews', 'x');
    const b = new Workbook(dir);
    expect(b.list('reviews').map((x) => x.item)).toEqual(['session:1']);
    expect(b.get('reviews', r.id).state).toBe('reviewed');
    if (process.platform !== 'win32') expect(fs.statSync(path.join(dir, 'reviews.jsonl')).mode & 0o777).toBe(0o600);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')).schema).toBe(SCHEMA);
  });

  it('ignores a torn last line from a crash', () => {
    const dir = path.join(tmp(), 'workbook');
    const a = new Workbook(dir);
    a.put('decisions', { id: 'd1', text: 'Keep reading surfaces solid' });
    fs.appendFileSync(path.join(dir, 'decisions.jsonl'), '{"id":"d2","text":"half wri');
    expect(new Workbook(dir).list('decisions').map((d) => d.id)).toEqual(['d1']);
  });

  it('compacts logs that are mostly obsolete', () => {
    const dir = path.join(tmp(), 'workbook');
    const a = new Workbook(dir);
    for (let i = 0; i < 300; i++) a.put('prefs', { id: 'theme', value: i });
    const b = new Workbook(dir);
    expect(b.get('prefs', 'theme').value).toBe(299);
    expect(fs.readFileSync(path.join(dir, 'prefs.jsonl'), 'utf8').trim().split('\n').length).toBe(1);
  });

  it('refuses unsafe log names and newer schemas', () => {
    const dir = path.join(tmp(), 'workbook');
    const a = new Workbook(dir);
    expect(() => a.put('../escape', {})).toThrow();
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ schema: SCHEMA + 1 }));
    expect(() => new Workbook(dir)).toThrow(/newer Orbit/);
  });
});

describe('providers and capabilities', () => {
  const s = { origin: 'cli', transcript: '/x.jsonl', resumable: true, live: null, tokens: { input: 1 } };
  it('says what Orbit can do with each kind of session', () => {
    expect(providerOf(s)).toBe('claude-code');
    expect(capabilitiesOf(s)).toMatchObject({ resume: true, reply: 'orbit-terminal', versions: true, usage: 'tokens' });
    expect(providerOf({ ...s, origin: 'desktop' })).toBe('claude-desktop');
    expect(capabilitiesOf({ ...s, origin: 'desktop' }).reply).toBe('none');
    expect(providerOf({ ...s, machine: 'gpu-box' })).toBe('remote');
    expect(capabilitiesOf({ ...s, machine: 'gpu-box' })).toMatchObject({ reply: 'none', versions: false });
  });
  it('never offers to resume a session that is still running', () => {
    expect(capabilitiesOf({ ...s, live: { status: 'busy' } }).resume).toBe(false);
  });
  it('adds fields without changing existing ones', () => {
    const w = withProvider(s);
    expect(w).toMatchObject(s);
    expect(w.provider).toBe('claude-code');
  });
});

describe('transcript foundation', () => {
  it('numbers events and indexes file versions from Claude Code file history', async () => {
    const root = tmp();
    const claude = path.join(root, '.claude');
    const sid = '11111111-2222-4333-8444-555555555555';
    const t = path.join(claude, 'projects', '-work', `${sid}.jsonl`);
    fs.mkdirSync(path.dirname(t), { recursive: true });
    fs.mkdirSync(path.join(claude, 'file-history', sid), { recursive: true });
    fs.writeFileSync(path.join(claude, 'file-history', sid, 'abc123@v1'), 'old');
    fs.writeFileSync(t, [
      JSON.stringify({ type: 'user', uuid: 'u1', timestamp: '2026-12-01T10:00:00Z', message: { content: 'fix rate.ts' } }),
      JSON.stringify({ type: 'file-history-snapshot', messageId: 'u1', snapshot: { trackedFileBackups: { '/work/rate.ts': { backupFileName: 'abc123@v1', version: 1, backupTime: '2026-12-01T10:00:01Z' } } } }),
      JSON.stringify({ type: 'file-history-snapshot', messageId: 'u2', snapshot: { trackedFileBackups: { '/work/rate.ts': { backupFileName: 'abc123@v2', version: 2, backupTime: '2026-12-01T10:05:00Z' }, '/etc/x': { backupFileName: '../../evil', version: 1 } } } }),
      JSON.stringify({ type: 'assistant', uuid: 'a1', timestamp: '2026-12-01T10:01:00Z', message: { content: [{ type: 'text', text: 'Done.' }] } }),
    ].join('\n'));
    const ev = await loadTranscriptEvents(t);
    expect(ev.map((e) => [e.seq, e.uuid])).toEqual([[0, 'u1'], [1, 'a1']]);
    const v = await loadFileVersions(t, { sessionId: sid, claudeDir: claude });
    expect(v.map((x) => [x.path, x.version, x.available])).toEqual([['/work/rate.ts', 1, true], ['/work/rate.ts', 2, false]]);
  });
});
