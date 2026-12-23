import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { makeDemo } from '../server/demo.js';
import { Indexer } from '../server/indexer.js';

/*
 * Orbit 2.0 Phase 0 guard rails. Nothing that worked in 0.5 may silently disappear:
 *  1. the index built from demo data keeps the same content (ids and clock times aside),
 *  2. every 0.5 API route is still registered.
 */

const VOLATILE = /At$|^ts$|^at$|mtime|^pid$|activity|activeHours|^generatedAt$|^updatedAt$|^startedAt$/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

function normalize(v, home, key = '') {
  if (VOLATILE.test(key)) return v == null ? v : '<time>';
  // Transcript sizes include the demo's temp-folder path, whose length differs per machine: check presence, not bytes.
  if (key === 'transcriptBytes') return typeof v === 'number' && v > 0 ? '<bytes>' : v;
  // Windows writes paths with backslashes; compare them in one form.
  if (typeof v === 'string') return v.split(home).join('<home>').replace(/\\/g, '/').replace(UUID, '<id>').replace(/orbit-demo-[A-Za-z0-9]+/g, 'orbit-demo-<tmp>');
  if (Array.isArray(v)) return v.map((x) => normalize(x, home, key));
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, normalize(v[k], home, k)]));
  return v;
}

async function demoIndex() {
  const d = makeDemo();
  process.env.ORBIT_DEMO = '1'; process.env.CLAUDE_CONFIG_DIR = d.claude; process.env.ORBIT_DESKTOP_DIR = d.desktop;
  try { return { st: await new Indexer().refresh(), home: d.home }; }
  finally { delete process.env.ORBIT_DEMO; delete process.env.CLAUDE_CONFIG_DIR; delete process.env.ORBIT_DESKTOP_DIR; }
}

describe('0.5 parity', () => {
  it('builds the same index from demo data (ids and times aside)', async () => {
    const { st, home } = await demoIndex();
    const n = normalize({ sessions: st.sessions, projects: st.projects, compat: st.compat }, home);
    const order = (a, b) => `${a.origin}|${a.displayTitle}|${a.cwd}`.localeCompare(`${b.origin}|${b.displayTitle}|${b.cwd}`);
    n.sessions.sort(order);
    n.projects.sort((a, b) => `${a.name}|${a.cwd}`.localeCompare(`${b.name}|${b.cwd}`));
    // Fields added in 2.0 are allowed; nothing from 0.5 may change or vanish.
    const base = JSON.parse(fs.readFileSync(new URL('./fixtures/parity-0.5.json', import.meta.url), 'utf8'));
    const pick = (obj, shape) => (Array.isArray(shape) ? shape.map((s, i) => pick(obj?.[i], s)) : shape && typeof shape === 'object' ? Object.fromEntries(Object.keys(shape).map((k) => [k, pick(obj?.[k], shape[k])])) : obj);
    expect(pick(n, base)).toEqual(base);
  });

  it('keeps every 0.5 API route', () => {
    const src = fs.readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
    const routes = [
      "get('/api/index'", "get('/api/session'", "get('/api/session/handoff'", "post('/api/session/handoff'",
      "get('/api/jobs'", "get('/api/job'", "post('/api/jobs/:id/:action'", "post('/api/jobs'",
      "get('/api/machines'", "post('/api/machines'", "post('/api/machines/:name/refresh'", "delete('/api/machines/:name'",
      "get('/api/cloud'", "get('/api/memory'", "get('/api/memory/file'", "get('/api/search'", "get('/api/toolkit'", "post('/api/toolkit/check'",
      "get('/api/summaries'", "post('/api/summaries/settings'", "post('/api/summaries/run'", "post('/api/summaries/cancel'",
      "get('/api/archive'", "post('/api/archive/settings'", "post('/api/archive/sync'", "post('/api/archive/restore'",
      "get('/api/handoffs'", "post('/api/handoffs/roots'", "post('/api/handoffs/rescan'", "get('/api/handoff'",
      "get('/api/terminals'", "post('/api/terminals'", "delete('/api/terminals/:id'", "get('/ws/term/:id'",
      "post('/api/reveal'", "post('/api/retention'",
    ];
    for (const r of routes) expect(src, r).toContain(r);
  });
});

