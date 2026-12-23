import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { summarizeTranscript } from '../server/sources/transcripts.js';
import { usageReport } from '../server/usage.js';

const HOUR = 3600000;

describe('usage meter', () => {
  it('matches a direct sum of recorded usage and never claims to know the limit', async () => {
    const now = Date.UTC(2026, 11, 21, 18, 30);
    const at = (hoursAgo) => new Date(now - hoursAgo * HOUR).toISOString();
    const msg = (hoursAgo, model, u) => JSON.stringify({ type: 'assistant', timestamp: at(hoursAgo), cwd: '/work/api', message: { model, usage: u, content: [{ type: 'text', text: 'ok' }] } });
    const rows = [
      [0.2, 'claude-opus-5-5', { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 10, cache_read_input_tokens: 5000 }],
      [3, 'claude-opus-5-5', { input_tokens: 200, output_tokens: 20 }],
      [30, 'claude-haiku-5-5', { input_tokens: 1000, output_tokens: 1 }],
      [200, 'claude-opus-5-5', { input_tokens: 9999, output_tokens: 9999 }], // older than a week: not counted
    ];
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-usage-')), 's.jsonl');
    fs.writeFileSync(f, [JSON.stringify({ type: 'user', timestamp: at(0.3), cwd: '/work/api', message: { content: 'go' } }), ...rows.map((r) => msg(...r))].join('\n'));
    const t = await summarizeTranscript(f);
    const s = { key: 's1', cwd: '/work/api', displayTitle: 'Rate limits', usage: t.usage };
    const r = usageReport([s], { now, names: new Map([['/work/api', 'api']]) });

    const sum = (pred) => rows.filter(([h]) => pred(h)).reduce((a, [, , u]) => a + (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_creation_input_tokens || 0), 0);
    expect(r.fiveHour.tokens).toBe(sum((h) => h < 5));
    expect(r.week.tokens).toBe(sum((h) => h < 168));
    expect(r.fiveHour.cacheReads).toBe(5000);
    expect(r.week.byProject[0]).toMatchObject({ name: 'api', share: 1 });
    expect(r.week.byModel.map((m) => m.model).sort()).toEqual(['haiku-5-5', 'opus-5-5']);
    expect(r.hourly.reduce((a, b) => a + b, 0)).toBe(r.week.tokens);
    expect(JSON.stringify(r)).not.toMatch(/remaining|left/i);
  });

  it('flags only thresholds the user set', () => {
    const s = { key: 'a', cwd: null, usage: [[Math.floor(Date.now() / HOUR), 'claude-opus-5-5', 500, 0]] };
    expect(usageReport([s]).over).toEqual({ fiveHour: false, week: false });
    expect(usageReport([s], { thresholds: { fiveHour: 100 } }).over.fiveHour).toBe(true);
  });
});
