import path from 'node:path';
import { claudeDirs, homeDir } from './config.js';
import { scanHandoffs, readConfig, writeConfig, candidateRoots, validRoot, collapse } from './sources/handoffs.js';

const RESCAN_MS = 120000;
const HOUR = 3600000;
const CONTAINERS = new Set(['', 'Documents', 'Projects', 'Desktop', 'Code', 'code', 'dev', 'src', 'work', 'repos', 'git', 'Downloads'].map((d) => path.join(homeDir, d)));

/** Owning project for a note: exact folder, or an ancestor at most 2 levels up that is not a catch-all folder. */
function ownerOf(dir, cwds) {
  for (const c of cwds) {
    if (dir === c) return c;
    if (CONTAINERS.has(c) || !dir.startsWith(c + path.sep)) continue;
    if (path.relative(c, dir).split(path.sep).length <= 2) return c;
  }
  return null;
}

export class HandoffIndex {
  constructor(indexer) {
    this.indexer = indexer;
    this.items = [];
    this.scannedAt = 0;
    this.scanMs = 0;
    this.truncated = false;
    this.byId = new Map();
    this.timer = setInterval(() => { if (this.configured()) this.scan(); }, RESCAN_MS);
    this.timer.unref?.();
  }

  configured() { return Array.isArray(readConfig().handoffRoots); }
  roots() { return readConfig().handoffRoots || []; }

  candidates() {
    return candidateRoots(this.indexer.state.projects.map((p) => p.cwd));
  }

  setRoots(roots) {
    const clean = collapse((Array.isArray(roots) ? roots : []).filter(validRoot));
    writeConfig({ handoffRoots: clean });
    this.scan();
    return clean;
  }

  scan() {
    // Plans are always included (they live in ~/.claude); folders only once the user chose roots.
    const r = scanHandoffs({ roots: this.configured() ? this.roots() : [], claudeDirs: claudeDirs() });
    this.scannedAt = Date.now();
    this.scanMs = r.ms;
    this.truncated = r.truncated;
    this.items = r.items;
    this.link();
    return this.state();
  }

  /** Attach each note to its project folder and the session that most likely wrote it. */
  link() {
    const { projects, sessions } = this.indexer.state;
    const cwds = projects.map((p) => p.cwd).filter(Boolean).sort((a, b) => b.length - a.length);
    for (const h of this.items) {
      if (h.kind === 'plan') {
        // Plan files are written mid-session; pick the session whose active window contains the write.
        const s = sessions
          .filter((x) => x.startedAt && x.startedAt - HOUR <= h.mtime && h.mtime <= x.lastActiveAt + HOUR)
          .sort((a, b) => (a.lastActiveAt - a.startedAt) - (b.lastActiveAt - b.startedAt))[0];
        h.project = s?.cwd ?? null;
        h.sessionKey = s?.key ?? null;
        h.sessionsSince = 0;
        continue;
      }
      h.project = ownerOf(h.dir, cwds) ?? h.dir;
      const inProject = sessions.filter((s) => s.cwd === h.project);
      const writer = inProject
        .filter((s) => s.startedAt - HOUR <= h.mtime && h.mtime <= s.lastActiveAt + 2 * HOUR)
        .sort((a, b) => Math.abs(a.lastActiveAt - h.mtime) - Math.abs(b.lastActiveAt - h.mtime))[0]
        ?? inProject.filter((s) => s.lastActiveAt <= h.mtime + HOUR && h.mtime - s.lastActiveAt < 24 * HOUR)
          .sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0];
      h.sessionKey = writer?.key ?? null;
      h.sessionsSince = inProject.filter((s) => s.key !== writer?.key && s.startedAt > h.mtime + 10 * 60000).length;
    }
    // Newest note per project is "latest"; older ones are superseded.
    const newest = new Map();
    for (const h of this.items) if (h.kind === 'handoff' && !newest.has(h.project)) newest.set(h.project, h.id);
    for (const h of this.items) h.latest = h.kind === 'handoff' && newest.get(h.project) === h.id;
    this.byId = new Map(this.items.map((h) => [h.id, h]));
  }

  get(id) { return this.byId.get(id) || null; }

  state() {
    return {
      configured: this.configured(), roots: this.roots(), candidates: this.configured() ? [] : this.candidates(),
      items: this.items, scannedAt: this.scannedAt, scanMs: this.scanMs, truncated: this.truncated,
    };
  }
}
