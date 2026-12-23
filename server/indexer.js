import fs from 'node:fs';
import path from 'node:path';
import { claudeDirs, desktopDir, ensureOrbitDir, exists } from './config.js';
import { readHistory } from './sources/history.js';
import { listTranscriptFiles, summarizeTranscript, originFromEntrypoint, decodeProjectDir } from './sources/transcripts.js';
import { readLive } from './sources/live.js';
import { readDesktopSessions } from './sources/desktop.js';
import { checkCompat } from './compat.js';
import { withProvider } from './providers.js';
import { codexDir, listCodexFiles, readCodexProjectNames, readCodexTitles, summarizeCodex } from './sources/codex.js';
import { listImported } from './sources/chatgpt.js';
import { readConfig } from './sources/handoffs.js';

const DAY = 86400000;
const CACHE_VERSION = 4; // 4: hourly token usage per model
const GENERIC = new Set(['outputs', 'output', 'uploads', 'src', 'docs', 'tmp', 'temp', 'build', 'dist', 'app', 'web', 'server', 'data']);
/** Folder label: basename, plus parent when the basename alone says nothing ("outputs"). */
function folderName(cwd) {
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  const last = parts.at(-1) || cwd;
  return GENERIC.has(last.toLowerCase()) && parts.length > 1 ? `${parts.at(-2)}/${last}` : last;
}

/** Transcript summaries cached on disk by path+mtime+size, so startup is fast. */
class SummaryCache {
  constructor() {
    this.file = path.join(ensureOrbitDir(), 'summary-cache.json');
    this.map = new Map();
    this.dirty = false;
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (d.v === CACHE_VERSION) this.map = new Map(Object.entries(d.entries));
    } catch {}
  }
  async get(file, summarize = summarizeTranscript) {
    const st = fs.statSync(file, { throwIfNoEntry: false });
    if (!st) return null;
    const hit = this.map.get(file);
    if (hit && hit.mtime === st.mtimeMs && hit.bytes === st.size) return hit;
    const s = await summarize(file);
    this.map.set(file, s);
    this.dirty = true;
    return s;
  }
  flush() {
    if (!this.dirty) return;
    const tmp = this.file + `.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`; // unique: the server, `orbit archive` and `orbit export` may save at once
    fs.writeFileSync(tmp, JSON.stringify({ v: CACHE_VERSION, entries: Object.fromEntries(this.map) }), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.dirty = false;
  }
}

export class Indexer {
  constructor(archive = null) {
    this.archive = archive;
    this.cache = new SummaryCache();
    this.state = { sessions: [], projects: [], generatedAt: 0, sources: {} };
    this.byKey = new Map();
    this.building = null;
  }

  async refresh() {
    if (this.building) return this.building;
    this.building = this._build().finally(() => { this.building = null; });
    return this.building;
  }

  async _build() {
    const sessions = new Map(); // key -> session
    const dirs = claudeDirs();
    const sources = { claudeDirs: dirs, desktop: desktopDir(), counts: {} };
    let transcriptFiles = 0, parsedTranscripts = 0;

    for (const dir of dirs) {
      const live = readLive(dir);
      const hist = await readHistory(dir);
      const files = listTranscriptFiles(path.join(dir, 'projects'));
      sources.counts[dir] = { history: hist.size, transcripts: files.length, live: live.size };

      for (const h of hist.values()) {
        sessions.set(h.id, base({
          key: h.id, id: h.id, origin: 'cli', configDir: dir, cwd: h.cwd,
          firstPrompt: h.firstPrompt, lastPrompt: h.lastPrompt, prompts: h.prompts,
          startedAt: h.startedAt, lastActiveAt: h.lastActiveAt, inHistory: true, promptLog: h.promptLog,
        }));
      }
      for (const { file, encodedDir } of files) {
        transcriptFiles++;
        const t = await this.cache.get(file);
        if (!t) continue;
        if (t.messages > 0) parsedTranscripts++;
        const s = sessions.get(t.id) || base({ key: t.id, id: t.id, configDir: dir });
        mergeTranscript(s, t);
        if (!s.cwd) { s.cwd = decodeProjectDir(encodedDir); s.cwdConfidence = 'low'; }
        sessions.set(t.id, s);
      }
      // Orbit's archive: a backup for sessions Claude Code still has, the only copy for ones it deleted.
      if (this.archive) {
        for (const a of this.archive.sessionsFor(dir).values()) {
          const meta = { at: a.at, bytes: a.size, gzBytes: a.gz, files: a.files, mtime: a.mtime };
          const have = sessions.get(a.id);
          if (have?.transcript) { have.archive = { state: 'copy', ...meta }; continue; }
          if (!a.sourceGone) continue;
          const t = await this.cache.get(a.file);
          if (!t) continue;
          const s = have || base({ key: a.id, id: a.id, configDir: dir });
          mergeTranscript(s, t);
          s.transcriptBytes = a.size;
          s.archive = { state: 'only', ...meta };
          if (!s.cwd) { s.cwd = decodeProjectDir(a.enc); s.cwdConfidence = 'low'; }
          sessions.set(a.id, s);
        }
      }
      for (const [id, l] of live) {
        const s = sessions.get(id) || base({ key: id, id, configDir: dir, cwd: l.cwd, startedAt: l.startedAt, lastActiveAt: l.updatedAt });
        s.live = l;
        if (!s.cwd) s.cwd = l.cwd;
        if (l.entrypoint && s.origin === 'cli') s.origin = originFromEntrypoint(l.entrypoint);
        s.lastActiveAt = Math.max(s.lastActiveAt, l.updatedAt || 0);
        sessions.set(id, s);
      }
    }

    for (const d of readDesktopSessions(sources.desktop)) {
      const key = `desktop:${d.id}`;
      const s = base({
        key, id: d.cliSessionId || d.id, origin: 'desktop', cwd: d.cwd, title: d.title, model: d.model,
        firstPrompt: d.firstPrompt, startedAt: d.startedAt, lastActiveAt: d.lastActiveAt,
      });
      s.desktop = { archived: d.archived, folders: d.folders, outputsDir: d.outputsDir };
      if (d.transcript) {
        const t = await this.cache.get(d.transcript);
        if (t) { mergeTranscript(s, t); s.origin = 'desktop'; s.cwd = d.cwd; }
      }
      if (!s.title) s.title = d.title;
      sessions.set(key, s);
    }
    sources.counts.desktop = [...sessions.values()].filter((s) => s.origin === 'desktop').length;

    // Other tools, read-only. Codex: its own session files. ChatGPT: only what the person imported.
    const want = readConfig().sources || {};
    const cdir = want.codex === false ? null : codexDir();
    sources.codex = { found: !!codexDir(), enabled: want.codex !== false, dir: cdir, sessions: 0, helpers: 0, unreadable: 0 };
    const folderNames = cdir ? readCodexProjectNames(cdir) : new Map();
    if (cdir) {
      const { files, unreadable } = listCodexFiles(cdir);
      const titles = readCodexTitles(cdir);
      sources.codex.unreadable = unreadable;
      for (const { file, archived } of files) {
        const t = await this.cache.get(file, summarizeCodex);
        if (!t) continue;
        // Helper threads (subagents, automatic reviews) belong to the thread that started them, like Claude Code sidechains.
        if (t.subagent) { sources.codex.helpers++; continue; }
        const key = `codex:${t.id}`;
        // The same thread can sit in sessions/ and archived_sessions/: keep the newer copy.
        const had = sessions.get(key);
        if (had && had.lastActiveAt >= t.lastActiveAt) continue;
        const s = base({ key, id: t.id, origin: 'codex' });
        mergeTranscript(s, t);
        s.origin = 'codex';
        s.title = titles.get(t.id) || null;
        s.codex = { archived, app: t.originator || null };
        sessions.set(key, s);
      }
      sources.codex.sessions = [...sessions.keys()].filter((k) => k.startsWith('codex:')).length;
    }
    const imported = listImported();
    sources.chatgpt = { conversations: imported.length, importedAt: imported.importedAt || null };
    for (const c of imported) {
      const key = `chatgpt:${c.id}`;
      const s = base({ key, id: c.id, origin: 'chatgpt', title: c.title, model: c.model,
        firstPrompt: c.firstPrompt, lastPrompt: c.lastPrompt, prompts: c.prompts, startedAt: c.createdAt, lastActiveAt: c.updatedAt });
      s.transcript = c.file; s.transcriptBytes = c.bytes || 0; s.userTurns = c.prompts;
      s.activeHours = (c.hours || []).slice(-500);
      sessions.set(key, s);
    }
    this.cache.flush();

    const now = Date.now();
    const cwdExists = new Map();
    const list = [...sessions.values()];
    for (const s of list) {
      if (s.cwd && !cwdExists.has(s.cwd)) cwdExists.set(s.cwd, exists(s.cwd));
      s.cwdExists = s.cwd ? cwdExists.get(s.cwd) : false;
      // Only Claude Code sessions resume from Orbit; Codex and imported ChatGPT conversations are read-only here.
      s.resumable = !!(s.transcript && s.cwdExists && !['desktop', 'codex', 'chatgpt'].includes(s.origin));
      s.displayTitle = s.title || s.aiTitle || s.agentName || bestPrompt(s) || s.live?.name || '(no prompt recorded)';
    }
    list.sort((a, b) => (b.live ? 1 : 0) - (a.live ? 1 : 0) || b.lastActiveAt - a.lastActiveAt);

    const projects = new Map();
    for (const s of list) {
      // Imported ChatGPT conversations have no project folder: they live in History and Search, not under "No folder".
      if (s.origin === 'chatgpt') continue;
      const k = s.cwd || '(no folder)';
      let p = projects.get(k);
      if (!p) {
        p = { cwd: s.cwd, name: s.cwd ? folderNames.get(s.cwd) || folderName(s.cwd) : 'No folder', exists: s.cwdExists,
          sessions: 0, live: 0, lastActiveAt: 0, costUSD: 0, origins: {}, activity: new Array(30).fill(0) };
        projects.set(k, p);
      }
      p.sessions++;
      if (s.live) p.live++;
      p.lastActiveAt = Math.max(p.lastActiveAt, s.lastActiveAt);
      p.costUSD += s.costUSD || 0;
      p.origins[s.origin] = (p.origins[s.origin] || 0) + 1;
      if (s.activeHours && s.activeHours.length) {
        for (const h of s.activeHours) {
          const age = Math.floor((now - h * 3600000) / DAY);
          if (age >= 0 && age < 30) p.activity[29 - age] += 1;
        }
      } else {
        const age = Math.floor((now - s.lastActiveAt) / DAY);
        if (age >= 0 && age < 30) p.activity[29 - age] += 1;
      }
    }

    this.byKey = new Map(list.map((s) => [s.key, s]));
    this.state = {
      sessions: list.map(light),
      projects: [...projects.values()].sort((a, b) => b.live - a.live || b.lastActiveAt - a.lastActiveAt),
      generatedAt: now,
      sources,
      compat: checkCompat({ sessions: list, transcriptFiles, parsedTranscripts }),
    };
    return this.state;
  }

  get(key) { return this.byKey.get(key) || null; }

  /** Full session records (with hourly usage), for derived views like the usage meter. */
  all() { return this.byKey ? [...this.byKey.values()] : []; }
}

const TRIVIAL = /^(\/\S+|resume|continue|go|yes|no|ok|clear|exit|read\b.*\b(handoff|hand-off|claude\.md)\b.*)$/i;
/** First prompt that says what the session was about; skips slash commands and "read handoff" boilerplate. */
function bestPrompt(s) {
  const pool = [s.firstPrompt, ...(s.promptLog || []).map((p) => p.text), s.lastPrompt].filter(Boolean);
  return pool.find((p) => p.trim().length >= 12 && !TRIVIAL.test(p.trim())) || s.firstPrompt;
}

function base(o) {
  return {
    key: o.key, id: o.id, origin: o.origin || 'cli', configDir: o.configDir || null,
    cwd: o.cwd || null, cwdConfidence: 'high',
    title: o.title || null, aiTitle: null, agentName: null,
    firstPrompt: o.firstPrompt || null, lastPrompt: o.lastPrompt || null,
    prompts: o.prompts || 0, userTurns: 0,
    startedAt: o.startedAt || 0, lastActiveAt: o.lastActiveAt || 0,
    model: o.model || null, gitBranch: null, version: null,
    tokens: null, costUSD: null, linesAdded: null, linesRemoved: null, filesTouched: [],
    transcript: null, transcriptBytes: 0, inHistory: !!o.inHistory,
    live: null, desktop: null, archive: null, promptLog: o.promptLog || null,
    activeHours: (o.promptLog || []).map((p) => Math.floor(p.ts / 3600000)),
  };
}

function mergeTranscript(s, t) {
  s.transcript = t.file;
  s.transcriptBytes = t.bytes;
  if (t.cwd) { s.cwd = t.cwd; s.cwdConfidence = 'high'; }
  s.title = t.title || s.title;
  s.aiTitle = t.aiTitle;
  s.agentName = t.agentName;
  s.firstPrompt = s.firstPrompt || t.firstPrompt;
  s.lastPrompt = t.lastPrompt || s.lastPrompt;
  s.userTurns = t.userTurns;
  if (!s.prompts) s.prompts = t.userTurns;
  if (t.startedAt && (!s.startedAt || t.startedAt < s.startedAt)) s.startedAt = t.startedAt;
  s.lastActiveAt = Math.max(s.lastActiveAt, t.lastActiveAt);
  s.model = t.model || s.model;
  s.gitBranch = t.gitBranch;
  s.version = t.version;
  s.tokens = t.tokens;
  s.costUSD = t.costUSD;
  s.linesAdded = t.linesAdded;
  s.linesRemoved = t.linesRemoved;
  s.filesTouched = t.filesTouched;
  s.usage = t.usage || [];
  s.activeHours = [...new Set([...(s.activeHours || []), ...(t.activeHours || [])])].sort((a, b) => a - b);
  if (t.entrypoint) s.origin = originFromEntrypoint(t.entrypoint);
}

/** List payload: drop heavy fields; say which provider it is and what Orbit can do with it. */
function light(s) {
  const { filesTouched, configDir, promptLog, usage, ...rest } = s;
  return withProvider({ ...rest, transcript: !!s.transcript, filesTouchedCount: filesTouched.length });
}
