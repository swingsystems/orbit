import crypto from 'node:crypto';
import fs from 'node:fs';
import { loadTranscriptEvents } from './sources/transcripts.js';
import { extractEvidence, findSource, labelOutcome } from './evidence.js';

/*
 * Phase 4: outcomes with evidence labels, decisions with their source messages, and the person's own
 * verdicts on both (stored in the workbook, which overrides anything derived).
 *
 * Workbook logs:
 *   outcomes   { id: <session key>:<hash>, key, text, state: 'accepted' | 'needs-review' }
 *   decisions  { id: <project hash>:<hash>, cwd, text, state: 'accepted' | 'superseded' | 'corrected', correction?, supersededBy? }
 */

export const hash = (t) => crypto.createHash('sha1').update(String(t).toLowerCase().replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 12);

/** Transcript events, cached by file identity (path, size, mtime). */
export class EventCache {
  constructor(limit = 40) { this.m = new Map(); this.limit = limit; }
  async get(file) {
    let st;
    try { st = fs.statSync(file); } catch { return null; }
    const id = `${file}\0${st.size}\0${st.mtimeMs}`;
    const hit = this.m.get(file);
    if (hit && hit.id === id) return hit.events;
    const events = await loadTranscriptEvents(file, { maxEvents: 20000 });
    this.m.set(file, { id, events });
    if (this.m.size > this.limit) this.m.delete(this.m.keys().next().value);
    return events;
  }
}

/** One session: labelled outcomes, sourced decisions, the checks it ran, and an outline of your requests. */
export function sessionEvidence(s, events, summary, workbook) {
  const ev = extractEvidence(events || []);
  const marks = new Map(workbook.list('outcomes').filter((r) => r.key === s.key).map((r) => [r.id, r]));
  const outcomes = (summary?.done || []).map((text) => {
    const id = `${s.key}:${hash(text)}`;
    const auto = labelOutcome(text, ev);
    const mark = marks.get(id);
    return { id, text, ...auto, auto: auto.label, label: mark?.state || auto.label, markedAt: mark?.at || null, source: findSource(text, events || []) };
  });
  const decisions = (summary?.decisions || []).map((text) => ({ text, source: findSource(text, events || []) }));
  const checks = ev.commands.filter((c) => c.kinds.length).map(({ seq, cmd, ok, exit, kinds, masked, ts }) => ({ seq, cmd, ok, exit, kinds, masked, ts }));
  const outline = (events || []).filter((e) => e.kind === 'user').map((e) => ({ seq: e.seq, ts: e.ts, text: firstLine(e.text) }));
  return { outcomes, decisions, checks, writes: ev.writes.length, outline, stale: !!summary?.stale };
}

/**
 * A project's decisions from every summarized session, each linked to the message it came from.
 * Decisions with no source message are counted but not shown (acceptance: every decision shown has a source).
 */
export async function projectDecisions({ cwd, sessions, summaries, workbook, cache }) {
  const marks = new Map(workbook.list('decisions').filter((r) => r.cwd === cwd).map((r) => [r.id, r]));
  const by = new Map();
  const unsourced = new Set();
  const ordered = [...sessions].filter((s) => summaries[s.key]?.decisions?.length).sort((a, b) => b.lastActiveAt - a.lastActiveAt);
  for (const s of ordered) {
    const events = s.transcript ? await cache.get(s.transcript) : null;
    for (const text of summaries[s.key].decisions) {
      const id = `${hash(cwd)}:${hash(text)}`;
      const src = events ? findSource(text, events) : null;
      if (!src) { unsourced.add(id); continue; }
      const d = by.get(id) || { id, text, sources: [], firstAt: s.lastActiveAt, lastAt: s.lastActiveAt };
      d.sources.push({ key: s.key, title: s.displayTitle, ...src });
      d.firstAt = Math.min(d.firstAt, s.lastActiveAt); d.lastAt = Math.max(d.lastAt, s.lastActiveAt);
      by.set(id, d);
    }
  }
  const list = [...by.values()].map((d) => {
    const m = marks.get(d.id);
    return { ...d, state: m?.state || 'proposed', correction: m?.correction || null, supersededBy: m?.supersededBy || null, markedAt: m?.at || null };
  }).sort((a, b) => b.lastAt - a.lastAt);
  for (const id of by.keys()) unsourced.delete(id);
  return { decisions: list, unsourced: unsourced.size };
}

function firstLine(t) {
  const s = String(t || '').trim().split('\n').find((l) => l.trim()) || '';
  return s.length > 120 ? s.slice(0, 119) + '…' : s;
}
