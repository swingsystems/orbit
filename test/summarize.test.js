import { describe, it, expect } from 'vitest';
import { buildInput, parseSummary } from '../server/summarize.js';

const s = { cwd: '/work/pay', gitBranch: 'main', startedAt: Date.UTC(2026, 0, 1), lastActiveAt: Date.UTC(2026, 0, 2), filesTouched: ['/work/pay/a.ts'], transcript: '/x.jsonl' };

describe('summaries', () => {
  it('builds input with metadata and the transcript fenced as data', () => {
    const t = buildInput(s, [{ kind: 'prompt', text: 'fix the webhook' }, { kind: 'reply', text: 'Done' }]);
    expect(t).toContain('Folder: /work/pay');
    expect(t).toContain('Files edited: /work/pay/a.ts');
    expect(t).toMatch(/<transcript>\nUSER: fix the webhook\n\nCLAUDE: Done\n<\/transcript>$/);
  });

  it('keeps the start and the end of long sessions, within budget', () => {
    const entries = Array.from({ length: 400 }, (_, i) => ({ kind: i % 2 ? 'reply' : 'prompt', text: `message ${i} ` + 'x'.repeat(500) }));
    const t = buildInput(s, entries);
    expect(t.length).toBeLessThan(65000);
    expect(t).toContain('message 0 ');
    expect(t).toContain('message 399 ');
    expect(t).toMatch(/\[… \d+ messages omitted …\]/);
  });

  it('notes when only prompts survive', () => {
    expect(buildInput({ ...s, transcript: null }, [{ kind: 'prompt', text: 'hi' }])).toContain('Only the user prompts survive');
  });

  it('parses JSON even inside code fences, and clamps lists', () => {
    const r = parseSummary('```json\n{"headline":"Fixed it.","summary":"Did things.","done":["a","b","c","d","e","f"],"decisions":[],"open":["x", 3, ""]}\n```');
    expect(r.headline).toBe('Fixed it');
    expect(r.done).toHaveLength(5);
    expect(r.open).toEqual(['x']);
  });

  it('rejects non-JSON or empty summaries', () => {
    expect(() => parseSummary('Sorry, I cannot')).toThrow();
    expect(() => parseSummary('{"summary":""}')).toThrow();
  });
});
