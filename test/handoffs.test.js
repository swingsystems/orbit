import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanHandoffs, validRoot, collapse } from '../server/sources/handoffs.js';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-ho-')));
const w = (rel, body = '# Title\n\nbody text') => { const p = path.join(tmp, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); return p; };

describe('handoff scanner', () => {
  it('finds handoff-style notes, skips heavy dirs, symlinks, wrong extensions', () => {
    w('proj/session_handoff.md', '# Session Handoff — Login work\n\nWe fixed the token bug.');
    w('proj/docs/SESSION-HANDOFF-2026-10-01.md');
    w('proj/Session Notes.txt', 'plain notes');
    w('proj/handoff_instructions.py', 'x = 1');
    w('proj/node_modules/pkg/HANDOFF.md');
    w('proj/.git/HANDOFF.md');
    w('proj/README.md');
    try { fs.symlinkSync(path.join(tmp, 'proj'), path.join(tmp, 'loop'), 'dir'); } catch { /* Windows without symlink rights */ }
    const claude = path.join(tmp, '.claude');
    w('.claude/plans/brave-plan.md', '# Plan: ship it');
    const r = scanHandoffs({ roots: [tmp], claudeDirs: [claude] });
    const names = r.items.map((i) => `${i.kind}:${path.relative(tmp, i.path).split(path.sep).join('/')}`).sort();
    expect(names).toEqual([
      'handoff:proj/Session Notes.txt',
      'handoff:proj/docs/SESSION-HANDOFF-2026-10-01.md',
      'handoff:proj/session_handoff.md',
      'plan:.claude/plans/brave-plan.md',
    ]);
    const h = r.items.find((i) => i.name === 'session_handoff.md');
    expect(h.title).toBe('Session Handoff — Login work');
    expect(h.excerpt).toContain('token bug');
    expect(r.items.find((i) => i.name.startsWith('SESSION-HANDOFF')).dateHint).toBe('2026-10-01');
  });

  it('refuses disk root and bare home as scan roots, collapses nested roots', () => {
    expect(validRoot('/')).toBe(false);
    expect(validRoot(os.homedir())).toBe(false);
    expect(validRoot('relative/path')).toBe(false);
    expect(validRoot(tmp)).toBe(true);
    expect(collapse([path.join(tmp, 'proj'), tmp, path.join(tmp, 'proj', 'docs')])).toEqual([tmp]);
  });
});
