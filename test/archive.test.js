import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

// Point Orbit at throwaway dirs before any server module reads the environment.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-archive-'));
const claude = path.join(tmp, 'claude');
process.env.ORBIT_HOME = path.join(tmp, 'orbit');
process.env.CLAUDE_CONFIG_DIR = claude;
process.env.ORBIT_DEMO = '1'; // never read the real ~/.claude

const ID = '11111111-2222-4333-8444-555555555555';
const ID2 = '99999999-2222-4333-8444-555555555555';
const proj = path.join(claude, 'projects', '-work-pay');
const main = path.join(proj, `${ID}.jsonl`);
const side = path.join(proj, ID, 'subagents', 'agent-1.jsonl');
const lines = (n, tag) => Array.from({ length: n }, (_, i) => JSON.stringify({
  type: i % 2 ? 'assistant' : 'user', sessionId: ID, cwd: '/work/pay', timestamp: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
  message: i % 2 ? { model: 'claude-opus-5-5', content: [{ type: 'text', text: `reply ${tag} ${i} ` + 'lorem ipsum '.repeat(20) }] } : { role: 'user', content: `prompt ${tag} ${i}` },
})).join('\n') + '\n';

let A, Indexer, eachLine;
beforeAll(async () => {
  fs.mkdirSync(path.dirname(side), { recursive: true });
  fs.writeFileSync(main, lines(40, 'a'));
  fs.writeFileSync(side, lines(4, 'side'));
  fs.mkdirSync(path.join(proj, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'memory', 'MEMORY.md'), 'not a transcript');
  fs.writeFileSync(path.join(proj, `${ID2}.jsonl`), lines(2, 'b'));
  // Old mtimes so the "live session" throttle doesn't apply.
  const old = new Date(Date.now() - 86400000);
  for (const f of [main, side, path.join(proj, `${ID2}.jsonl`)]) fs.utimesSync(f, old, old);
  ({ Archive: A } = await import('../server/archive.js'));
  ({ Indexer } = await import('../server/indexer.js'));
  ({ eachLine } = await import('../server/jsonl.js'));
});

describe('transcript archive', () => {
  it('copies transcripts and sidecar files compressed, skipping memory', async () => {
    const a = new A();
    const st = await a.sync();
    expect(st.last.copied).toBe(3);
    expect(st.sessions).toBe(2);
    expect(st.bytes).toBeLessThan(st.originalBytes);
    const files = Object.keys(a.m.files);
    expect(files.some((k) => k.endsWith(`${ID}/subagents/agent-1.jsonl`))).toBe(true);
    expect(files.some((k) => k.includes('memory'))).toBe(false);
    // Unchanged files are not copied again.
    expect((await a.sync()).last.copied).toBe(0);
  });

  it('reads compressed transcripts line by line', async () => {
    const a = new A();
    const s = a.sessionsFor(claude).get(ID);
    let n = 0;
    await eachLine(s.file, () => { n++; });
    expect(n).toBe(40);
  });

  it('keeps showing a session after Claude Code deletes it, then restores it for --resume', async () => {
    fs.rmSync(main); fs.rmSync(path.join(proj, ID), { recursive: true });
    const a = new A();
    const idx = new Indexer(a);
    await idx.refresh();
    const s = idx.get(ID);
    expect(s.archive.state).toBe('only');
    expect(s.transcript.endsWith('.jsonl.br')).toBe(true);
    expect(s.userTurns).toBe(20);
    expect(s.cwd).toBe('/work/pay');
    expect(idx.get(ID2).archive.state).toBe('copy');

    const r = await a.restore(ID, claude);
    expect(r.restored).toBe(2);
    expect(fs.readFileSync(main, 'utf8')).toBe(lines(40, 'a'));
    expect(fs.readFileSync(side, 'utf8')).toBe(lines(4, 'side'));
    expect(Date.now() - fs.statSync(main).mtimeMs).toBeLessThan(60000); // fresh, so cleanup won't take it again
    // Never overwrites.
    fs.appendFileSync(main, '{"type":"user"}\n');
    expect((await a.restore(ID, claude)).restored).toBe(0);
    expect(fs.readFileSync(main, 'utf8')).toContain('{"type":"user"}');
  });

  it('restore --all brings back only what is missing', async () => {
    fs.rmSync(path.join(proj, `${ID2}.jsonl`));
    const a = new A();
    const r = await a.restoreAll();
    expect(r.sessions).toBe(1);
    expect(fs.existsSync(path.join(proj, `${ID2}.jsonl`))).toBe(true);
  });

  it('rejects ids that are not session ids', async () => {
    await expect(new A().restore('../../etc', claude)).rejects.toThrow();
  });

  it('prunes oldest sessions over the cap and does not copy them back', async () => {
    const a = new A();
    expect(Object.keys(a.m.files).length).toBeGreaterThan(0);
    a.settings = () => ({ enabled: true, capMB: 1e-9 });
    const n = a.prune();
    expect(n).toBeGreaterThan(0);
    expect(a.m.floor).toBeGreaterThan(0);
  });

  it('survives a corrupt archive file', async () => {
    const bad = path.join(tmp, 'bad.jsonl.gz');
    fs.writeFileSync(bad, zlib.gzipSync('{"a":1}\n{"a":2}\n').subarray(0, 12));
    let n = 0;
    await eachLine(bad, () => { n++; });
    expect(n).toBeLessThanOrEqual(2);
  });
});
