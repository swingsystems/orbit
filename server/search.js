import fs from 'node:fs';
import { loadSearchText } from './sources/transcripts.js';
import { readHandoffContent } from './sources/handoffs.js';

const STALE_MS = 15000;
const DAY = 86400000;
const WEIGHT = { title: 4, summary: 3, prompt: 3, handoff: 3, plan: 2, reply: 1 };
const MAX_GROUPS = 150;
const HITS_PER_GROUP = 3;
const RECAP = /^\s*This session is being continued from a previous conversation/;

/**
 * Parse a query into lowercase needles. "Quoted phrases" stay together; -word excludes.
 * Returns { all: [...], not: [...] }.
 */
export function parseQuery(q) {
  const all = [], not = [];
  const re = /(-?)"([^"]+)"|(-?)(\S+)/g;
  let m;
  while ((m = re.exec(String(q || '')))) {
    const neg = m[1] || m[3];
    const term = (m[2] ?? m[4]).toLowerCase().trim();
    if (!term || (neg && term === '-')) continue;
    (neg ? not : all).push(term);
  }
  return { all, not };
}

/** ~240 chars around the first hit, cut at word boundaries. */
export function snippet(text, lc, terms) {
  let at = -1;
  for (const t of terms) { const i = lc.indexOf(t); if (i >= 0 && (at < 0 || i < at)) at = i; }
  if (at < 0) at = 0;
  let a = Math.max(0, at - 90), b = Math.min(text.length, at + 150);
  if (a > 0) { const sp = text.indexOf(' ', a); if (sp > 0 && sp < at) a = sp + 1; }
  if (b < text.length) { const sp = text.lastIndexOf(' ', b); if (sp > at) b = sp; }
  // Drop markdown heading/list markers so notes read as prose.
  const body = text.slice(a, b).replace(/(^|\n)\s*(#{1,6}|[-*]|\d+\.)\s+/g, '$1').replace(/\s+/g, ' ').trim();
  return (a > 0 ? '…' : '') + body + (b < text.length ? '…' : '');
}

/**
 * In-memory full-text index over prompts, Claude's replies, handoff notes and plans.
 * Conversation text is small next to the raw transcripts (tool output is skipped), so a
 * linear scan stays fast and needs no native database. Transcripts are re-read only when
 * their size or mtime changes.
 */
/** Which tool a session came from, for the History tool filter. */
export const toolOf = (origin) => (origin === 'codex' || origin === 'chatgpt' ? origin : 'claude');
export const TOOLS = new Set(['claude', 'codex', 'chatgpt']);

export class SearchIndex {
  constructor(indexer, handoffs, summaries = null) {
    this.indexer = indexer;
    this.handoffs = handoffs;
    this.summaries = summaries;
    this.files = new Map(); // transcript path -> { mtime, size, entries }
    this.notes = new Map(); // handoff path -> { mtime, text }
    this.docs = [];
    this.builtAt = 0;
    this.building = null;
    this.chars = 0;
  }

  ready() { return this.builtAt > 0; }

  refresh() {
    if (this.building) return this.building;
    this.building = this._build().catch(() => {}).finally(() => { this.building = null; });
    return this.building;
  }

  /** Refresh in the background when stale; the first build is awaited so the first search is complete. */
  async ensure() {
    if (!this.builtAt) return this.refresh();
    if (Date.now() - this.builtAt > STALE_MS) this.refresh();
  }

  async _build() {
    const docs = [];
    const seen = new Set();
    for (const s of this.indexer.byKey.values()) {
      const base = { key: s.key, cwd: s.cwd || null, tool: toolOf(s.origin) };
      const title = s.title || s.aiTitle || s.agentName;
      if (title) docs.push({ ...base, kind: 'title', ts: s.lastActiveAt || 0, text: title });
      const sum = this.summaries?.items[s.key];
      if (sum) docs.push({ ...base, kind: 'summary', ts: s.lastActiveAt || 0, text: [sum.headline, sum.summary, ...sum.done, ...sum.decisions, ...sum.open].join('\n') });
      if (s.transcript) {
        seen.add(s.transcript);
        const st = fs.statSync(s.transcript, { throwIfNoEntry: false });
        if (!st) continue;
        let c = this.files.get(s.transcript);
        if (!c || c.mtime !== st.mtimeMs || c.size !== st.size) {
          c = { mtime: st.mtimeMs, size: st.size, entries: await loadSearchText(s.transcript) };
          this.files.set(s.transcript, c);
        }
        for (const e of c.entries) docs.push({ ...base, kind: e.kind, ts: e.ts, text: e.text });
      } else if (s.promptLog?.length) {
        for (const p of s.promptLog) docs.push({ ...base, kind: 'prompt', ts: p.ts, text: p.text });
      } else if (s.firstPrompt) {
        docs.push({ ...base, kind: 'prompt', ts: s.startedAt, text: s.firstPrompt });
      }
    }
    for (const f of this.files.keys()) if (!seen.has(f)) this.files.delete(f);

    const live = new Set();
    for (const h of this.handoffs.items) {
      live.add(h.path);
      let c = this.notes.get(h.path);
      if (!c || c.mtime !== h.mtime) {
        c = { mtime: h.mtime, text: readHandoffContent(h.path) ?? '' };
        this.notes.set(h.path, c);
      }
      docs.push({ key: null, hid: h.id, cwd: h.project || h.dir, tool: 'claude', kind: h.kind === 'plan' ? 'plan' : 'handoff', ts: h.mtime, text: c.text.includes(h.title) ? c.text : `${h.title}\n${c.text}` });
    }
    for (const p of this.notes.keys()) if (!live.has(p)) this.notes.delete(p);

    let chars = 0;
    for (const d of docs) { d.lc = d.text.toLowerCase(); chars += d.text.length; }
    this.docs = docs;
    this.chars = chars;
    this.builtAt = Date.now();
  }

  /**
   * kinds: subset of prompt|reply|handoff|plan. cwd: exact folder. since: epoch ms.
   * tool: claude|codex|chatgpt (handoffs and plans count as Claude Code).
   * Results are grouped per session (or per note) and ranked by weighted hits plus recency.
   */
  search({ q, kinds, cwd, since, tool } = {}) {
    const t0 = performance.now();
    const { all, not } = parseQuery(q);
    if (!all.length) return { groups: [], total: 0, matches: 0, terms: [], ms: 0, docs: this.docs.length, chars: this.chars, indexing: !this.builtAt };
    const kindSet = kinds?.length ? new Set(kinds) : null;
    const now = Date.now();
    const groups = new Map();
    let matches = 0;
    // Everything here is yours and stays on this computer, so search covers every project.
    for (const d of this.docs) {
      if (kindSet && !kindSet.has(d.kind)) continue;
      if (cwd && d.cwd !== cwd) continue;
      if (tool && d.tool !== tool) continue;
      if (since && d.ts < since) continue;
      let ok = true;
      for (const t of all) if (!d.lc.includes(t)) { ok = false; break; }
      if (!ok) continue;
      for (const t of not) if (d.lc.includes(t)) { ok = false; break; }
      if (!ok) continue;
      matches++;
      const gk = d.key ?? `h:${d.hid}`;
      let g = groups.get(gk);
      if (!g) {
        g = { type: d.key ? 'session' : 'note', key: d.key, hid: d.hid ?? null, cwd: d.cwd, count: 0, score: 0, lastTs: 0, hits: [] };
        groups.set(gk, g);
      }
      g.count++;
      g.score += WEIGHT[d.kind] || 1;
      g.lastTs = Math.max(g.lastTs, d.ts || 0);
      g.hits.push(d);
    }
    const list = [...groups.values()];
    for (const g of list) {
      const ageDays = Math.max(0, (now - g.lastTs) / DAY);
      g.rank = Math.log2(1 + g.score) + 2 * Math.exp(-ageDays / 21);
      // Prompts first (they say what you asked), then newest.
      g.hits.sort((a, b) => (WEIGHT[b.kind] || 1) - (WEIGHT[a.kind] || 1) || b.ts - a.ts);
      g.hits = g.hits.slice(0, HITS_PER_GROUP).map((d) => ({ kind: d.kind, ts: d.ts, text: snippet(d.text, d.lc, all) }));
    }
    list.sort((a, b) => b.rank - a.rank);
    return {
      groups: list.slice(0, MAX_GROUPS).map(({ rank, ...g }) => g),
      total: list.length, matches, terms: all,
      ms: Math.round(performance.now() - t0), docs: this.docs.length, chars: this.chars, indexing: !this.builtAt,
    };
  }

  /**
   * Projects whose content mentions every word of q, strongest first. A title or summary match counts
   * more than a prompt, a prompt more than a reply; more sessions mentioning it counts more. Each
   * project says why it matched: how many sessions, and the best matching line.
   */
  projects({ q } = {}) {
    const { all, not } = parseQuery(q);
    if (!all.length) return { projects: [], terms: [], indexing: !this.builtAt };
    const by = new Map();
    // Whole words (or their start: "finance" finds "finances", not "yfinance").
    const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const words = all.map((t) => new RegExp(`(^|[^\\p{L}\\p{N}])${esc(t)}`, 'u'));
    for (const d of this.docs) {
      if (!d.cwd) continue;
      let ok = true;
      for (const t of all) if (!d.lc.includes(t)) { ok = false; break; }
      if (ok) for (const re of words) if (!re.test(d.lc)) { ok = false; break; }
      if (!ok) continue;
      for (const t of not) if (d.lc.includes(t)) { ok = false; break; }
      if (!ok) continue;
      let p = by.get(d.cwd);
      if (!p) { p = { cwd: d.cwd, score: 0, sessions: new Set(), notes: 0, best: null, lastTs: 0 }; by.set(d.cwd, p); }
      // Claude Code's automatic recap after a long session reads like a prompt but is not yours: count it lightly.
      const w = d.kind === 'prompt' && RECAP.test(d.text) ? 0.5 : WEIGHT[d.kind] || 1;
      p.score += w;
      if (d.key) p.sessions.add(d.key); else p.notes++;
      p.lastTs = Math.max(p.lastTs, d.ts || 0);
      if (!p.best || w > p.best.w || (w === p.best.w && (d.ts || 0) > p.best.ts)) p.best = { w, ts: d.ts || 0, d };
    }
    const now = Date.now();
    const list = [...by.values()].map((p) => ({
      cwd: p.cwd, sessions: p.sessions.size, notes: p.notes, lastTs: p.lastTs,
      rank: Math.log2(1 + p.score) + Math.log2(1 + p.sessions.size + p.notes) + Math.exp(-Math.max(0, now - p.lastTs) / DAY / 60),
      best: { kind: p.best.d.kind, key: p.best.d.key ?? null, text: snippet(p.best.d.text, p.best.d.lc, all) },
    })).sort((a, b) => b.rank - a.rank);
    return { projects: list.slice(0, 50).map(({ rank, ...p }) => p), terms: all, indexing: !this.builtAt };
  }
}
