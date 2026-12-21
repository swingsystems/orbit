import { describe, it, expect } from 'vitest';
import { makeDemo } from '../server/demo.js';
import { Indexer } from '../server/indexer.js';
import { scanHandoffs } from '../server/sources/handoffs.js';

describe('demo mode', () => {
  it('generates a complete fake workspace that Orbit indexes without touching ~/.claude', async () => {
    const d = makeDemo();
    process.env.ORBIT_DEMO = '1';
    process.env.CLAUDE_CONFIG_DIR = d.claude;
    process.env.ORBIT_DESKTOP_DIR = d.desktop;
    try {
      const st = await new Indexer().refresh();
      expect(st.sources.claudeDirs).toEqual([d.claude]);
      expect(st.sessions.filter((s) => s.origin === 'cli').length).toBe(16);
      // Older than 30 days: "deleted by Claude Code", kept only in Orbit's archive.
      expect(st.sessions.filter((s) => s.origin === 'cli' && !s.transcript).length).toBe(2);
      expect(st.sessions.filter((s) => s.origin === 'desktop').length).toBe(3);
      expect(st.sessions.filter((s) => s.live).length).toBeGreaterThanOrEqual(1);
      expect(st.sessions.every((s) => !s.cwd || s.cwd.startsWith(d.home))).toBe(true);
      expect(st.compat.ok).toBe(true);
      const h = scanHandoffs({ roots: [d.home + '/Projects'], claudeDirs: [d.claude] });
      expect(h.items.filter((i) => i.kind === 'handoff').length).toBe(4);
      expect(h.items.filter((i) => i.kind === 'plan').length).toBe(1);
    } finally {
      delete process.env.ORBIT_DEMO; delete process.env.CLAUDE_CONFIG_DIR; delete process.env.ORBIT_DESKTOP_DIR;
    }
  });
});
