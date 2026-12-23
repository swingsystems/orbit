import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { claudeDirs, ensureOrbitDir, homeDir, orbitDir } from './config.js';
import { readConfig, writeConfig } from './sources/handoffs.js';

/*
 * Transcript archive. Claude Code deletes transcripts after `cleanupPeriodDays` (30 by default);
 * Orbit keeps a Brotli-compressed copy of each one, with its sidecar folder (subagents, large tool results), in
 *
 *   ~/.orbit/archive/<slot>/projects/<encoded-folder>/<session-id>.jsonl.br
 *   ~/.orbit/archive/<slot>/projects/<encoded-folder>/<session-id>/…/*.br
 *
 * mirroring ~/.claude/projects, so a restore is "decompress back to the same relative path".
 * Brotli with a 16 MB window: transcripts repeat the same base64 screenshots many times, which gzip's
 * 32 KB window cannot see, so Brotli is ~5× smaller where gzip is ~2×, and faster. <slot> is
 * "default" for ~/.claude (so an archive copied to another computer restores into that computer's
 * ~/.claude), or "cfg-<hash>" for other CLAUDE_CONFIG_DIRs. Orbit never deletes or edits anything in
 * ~/.claude, and a restore never overwrites a file that exists.
 */

const MB = 1024 * 1024;
const HOT_MS = 2 * 60 * 1000; // a file written in the last 2 minutes is a live session…
const HOT_REFRESH_MS = 15 * 60 * 1000; // …re-copied at most every 15 minutes
const MAX_FILE = 512 * MB;
const MAX_DEPTH = 4;
const SKIP_DIRS = new Set(['memory']);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const archiveRoot = () => path.join(orbitDir, 'archive');
const manifestFile = () => path.join(archiveRoot(), 'manifest.json');
const defaultClaude = () => path.join(homeDir, '.claude');

export function slotFor(dir) {
  return path.resolve(dir) === defaultClaude() ? 'default' : 'cfg-' + crypto.createHash('sha1').update(path.resolve(dir)).digest('hex').slice(0, 10);
}

/** Every file worth keeping for one config dir, relative to it: projects/<enc>/<id>.jsonl and projects/<enc>/<id>/**. */
export function listSources(dir) {
  const out = [];
  const projects = path.join(dir, 'projects');
  let encs = [];
  try { encs = fs.readdirSync(projects, { withFileTypes: true }); } catch { return out; }
  const walk = (abs, rel, depth) => {
    let ents = [];
    try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.isSymbolicLink()) continue;
      const a = path.join(abs, e.name), r = `${rel}/${e.name}`;
      if (e.isDirectory()) { if (depth < MAX_DEPTH) walk(a, r, depth + 1); continue; }
      if (!e.isFile() || e.name.endsWith('.tmp')) continue;
      out.push({ abs: a, rel: r });
    }
  };
  for (const enc of encs) {
    if (!enc.isDirectory()) continue;
    const pdir = path.join(projects, enc.name);
    let ents = [];
    try { ents = fs.readdirSync(pdir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const rel = `projects/${enc.name}/${e.name}`;
      if (e.isFile() && e.name.endsWith('.jsonl')) out.push({ abs: path.join(pdir, e.name), rel });
      else if (e.isDirectory() && !SKIP_DIRS.has(e.name) && ID.test(e.name)) walk(path.join(pdir, e.name), rel, 1);
    }
  }
  return out;
}

/** Which session a relative path belongs to: projects/<enc>/<id>.jsonl or projects/<enc>/<id>/… */
export function sessionOf(rel) {
  const m = rel.match(/^projects\/([^/]+)\/([^/]+?)(\.jsonl$|\/)/);
  return m ? { enc: m[1], id: m[2], main: m[3] === '.jsonl' } : null;
}

const brotli = (size) => zlib.createBrotliCompress({ params: {
  [zlib.constants.BROTLI_PARAM_QUALITY]: 6, [zlib.constants.BROTLI_PARAM_LGWIN]: 24, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: size,
} });

async function compressTo(src, dest, size) {
  fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
  const tmp = `${dest}.${process.pid}.tmp`;
  try {
    await pipeline(fs.createReadStream(src), brotli(size), fs.createWriteStream(tmp, { mode: 0o600 }));
    fs.renameSync(tmp, dest);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
  return fs.statSync(dest).size;
}

async function decompressTo(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.orbit-restore.tmp`;
  try {
    await pipeline(fs.createReadStream(src), zlib.createBrotliDecompress(), fs.createWriteStream(tmp, { flags: 'wx', mode: 0o600 }));
    // Link-then-unlink: fails instead of overwriting if Claude Code wrote the file meanwhile.
    try { fs.linkSync(tmp, dest); fs.unlinkSync(tmp); } catch (e) {
      if (e.code === 'EEXIST' || fs.existsSync(dest)) throw e;
      fs.renameSync(tmp, dest); // file systems without hard links
    }
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
  // Fresh mtime, or Claude Code's cleanup would delete the restored file again on its next start.
  const now = new Date();
  fs.utimesSync(dest, now, now);
}

export class Archive {
  constructor() {
    this.m = { v: 2, slots: {}, files: {}, floor: 0 };
    try {
      const d = JSON.parse(fs.readFileSync(manifestFile(), 'utf8'));
      if (d.v === 2) this.m = { floor: 0, ...d };
    } catch {}
    this.running = null;
    this.last = { at: 0, copied: 0, failed: 0, ms: 0, error: null, pruned: 0 };
    this.onChange = null;
  }

  settings() {
    const c = readConfig().archive || {};
    return { enabled: c.enabled !== false, capMB: Number.isFinite(c.capMB) ? c.capMB : 2048 };
  }

  configure({ enabled, capMB }) {
    const cur = this.settings();
    const next = {
      enabled: typeof enabled === 'boolean' ? enabled : cur.enabled,
      capMB: capMB === 0 || (Number.isInteger(capMB) && capMB >= 100 && capMB <= 1024 * 1024) ? capMB : cur.capMB,
    };
    writeConfig({ archive: next });
    if (next.capMB !== cur.capMB) this.m.floor = 0; // a bigger cap lets older sessions back in
    return next;
  }

  save() {
    ensureOrbitDir();
    fs.mkdirSync(archiveRoot(), { recursive: true, mode: 0o700 });
    const tmp = manifestFile() + `.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`; // unique: several Orbit processes may save at once
    fs.writeFileSync(tmp, JSON.stringify(this.m), { mode: 0o600 });
    fs.renameSync(tmp, manifestFile());
  }

  slotDir(slot) {
    return slot === 'default' ? defaultClaude() : this.m.slots[slot] || null;
  }

  gzPath(key) { return path.join(archiveRoot(), ...key.split('/')) + '.br'; }

  /** Copy new and changed transcripts into the archive. Safe to call often; one run at a time. */
  sync({ force = false } = {}) {
    if (this.running) return this.running;
    if (!this.settings().enabled && !force) return Promise.resolve(this.status());
    this.running = this._sync().finally(() => { this.running = null; });
    return this.running;
  }

  async _sync() {
    const t0 = Date.now();
    let copied = 0, failed = 0, error = null;
    const now = Date.now();
    for (const dir of claudeDirs()) {
      const slot = slotFor(dir);
      this.m.slots[slot] = dir;
      const files = listSources(dir);
      // Session activity = its main transcript's mtime; sidecar files follow their session.
      const active = new Map();
      for (const f of files) {
        const so = sessionOf(f.rel);
        if (so?.main) { const st = fs.statSync(f.abs, { throwIfNoEntry: false }); if (st) active.set(so.id, st.mtimeMs); }
      }
      for (const f of files) {
        const key = `${slot}/${f.rel}`;
        const st = fs.statSync(f.abs, { throwIfNoEntry: false });
        if (!st || st.size > MAX_FILE) continue;
        const so = sessionOf(f.rel);
        if (this.m.floor && so && (active.get(so.id) ?? st.mtimeMs) < this.m.floor) continue; // pruned for space
        if (so && this.m.dropped?.[`${slot}/${so.id}`]) continue; // the person deleted Orbit's copy
        const have = this.m.files[key];
        if (have && have.size === st.size && have.mtime === Math.floor(st.mtimeMs) && fs.existsSync(this.gzPath(key))) continue;
        if (have && now - st.mtimeMs < HOT_MS && now - have.at < HOT_REFRESH_MS) continue;
        try {
          const gz = await compressTo(f.abs, this.gzPath(key), st.size);
          this.m.files[key] = { size: st.size, mtime: Math.floor(st.mtimeMs), gz, at: Date.now(), active: Math.floor(active.get(so?.id) ?? st.mtimeMs) };
          copied++;
        } catch (e) { failed++; error = e.message; }
        if (copied % 50 === 49) this.save();
      }
    }
    const pruned = this.prune();
    if (copied || pruned) this.save();
    this.last = { at: Date.now(), copied, failed, ms: Date.now() - t0, error, pruned };
    if ((copied || pruned) && this.onChange) this.onChange();
    return this.status();
  }

  /** Over the size cap: drop whole sessions, oldest activity first, and don't copy them back in. */
  prune() {
    const cap = this.settings().capMB * MB;
    if (!cap) return 0;
    let total = 0;
    const by = new Map();
    for (const [key, f] of Object.entries(this.m.files)) {
      total += f.gz;
      const so = sessionOf(key.slice(key.indexOf('/') + 1));
      const sk = so ? `${key.split('/')[0]}/${so.enc}/${so.id}` : key;
      const g = by.get(sk) || { keys: [], gz: 0, active: 0 };
      g.keys.push(key); g.gz += f.gz; g.active = Math.max(g.active, f.active || f.mtime);
      by.set(sk, g);
    }
    if (total <= cap) return 0;
    let n = 0;
    for (const g of [...by.values()].sort((a, b) => a.active - b.active)) {
      if (total <= cap * 0.95) break;
      for (const k of g.keys) { try { fs.unlinkSync(this.gzPath(k)); } catch {} delete this.m.files[k]; }
      total -= g.gz;
      this.m.floor = Math.max(this.m.floor, g.active + 1);
      n++;
    }
    return n;
  }

  /** Archived sessions for one config dir: id → { enc, file (.br), size, mtime, gz (total bytes), at, sourceGone }. */
  sessionsFor(dir) {
    const slot = slotFor(dir);
    const out = new Map();
    for (const [key, f] of Object.entries(this.m.files)) {
      if (!key.startsWith(slot + '/')) continue;
      const rel = key.slice(slot.length + 1);
      const so = sessionOf(rel);
      if (!so) continue;
      const s = out.get(so.id) || { id: so.id, enc: so.enc, file: null, size: 0, mtime: 0, gz: 0, at: 0, files: 0 };
      s.gz += f.gz; s.files++; s.at = Math.max(s.at, f.at);
      if (so.main) { s.file = this.gzPath(key); s.size = f.size; s.mtime = f.mtime; s.rel = rel; }
      out.set(so.id, s);
    }
    for (const [id, s] of out) {
      if (!s.file) { out.delete(id); continue; }
      s.sourceGone = !fs.existsSync(path.join(dir, ...s.rel.split('/')));
    }
    return out;
  }

  /**
   * Put one session back where Claude Code looks for it, so `claude --resume <id>` works again.
   * Restores the transcript and its sidecar files; skips any file that already exists.
   */
  async restore(id, dir = claudeDirs()[0]) {
    if (!ID.test(id)) throw new Error('Not a session id');
    const slot = slotFor(dir);
    const target = this.slotDir(slot) || dir;
    const keys = Object.keys(this.m.files).filter((k) => {
      if (!k.startsWith(slot + '/')) return false;
      const so = sessionOf(k.slice(slot.length + 1));
      return so && so.id === id;
    });
    if (!keys.length) throw new Error('This session is not in the archive');
    let restored = 0, skipped = 0, main = null;
    for (const k of keys.sort((a, b) => Number(sessionOf(b.slice(slot.length + 1)).main) - Number(sessionOf(a.slice(slot.length + 1)).main))) {
      const rel = k.slice(slot.length + 1);
      const dest = path.join(target, ...rel.split('/'));
      if (!dest.startsWith(path.join(target, 'projects') + path.sep)) continue;
      if (sessionOf(rel).main) main = dest;
      if (fs.existsSync(dest)) { skipped++; continue; }
      await decompressTo(this.gzPath(k), dest);
      restored++;
    }
    if (restored && this.onChange) this.onChange();
    return { id, restored, skipped, path: main };
  }

  /**
   * Delete Orbit's own copies of some sessions. Only files under ~/.orbit/archive are removed;
   * Claude Code's files are never touched. The sessions are remembered so the next sync does not
   * copy them back while Claude Code still has them.
   */
  forget(ids, dir = claudeDirs()[0]) {
    const want = new Set([...ids].filter((id) => ID.test(id)));
    if (!want.size) return { sessions: 0, files: 0, bytes: 0 };
    const slot = slotFor(dir);
    const root = archiveRoot() + path.sep;
    let files = 0, bytes = 0;
    const gone = new Set();
    for (const [key, f] of Object.entries(this.m.files)) {
      if (!key.startsWith(slot + '/')) continue;
      const so = sessionOf(key.slice(slot.length + 1));
      if (!so || !want.has(so.id)) continue;
      const p = this.gzPath(key);
      if (!p.startsWith(root)) continue;
      try { fs.unlinkSync(p); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      delete this.m.files[key];
      files++; bytes += f.gz || 0; gone.add(so.id);
    }
    this.m.dropped = this.m.dropped || {};
    for (const id of want) this.m.dropped[`${slot}/${id}`] = Date.now();
    this.save();
    if (files && this.onChange) this.onChange();
    return { sessions: gone.size, files, bytes };
  }

  /** Restore every archived session whose transcript Claude Code no longer has. */
  async restoreAll() {
    const out = { sessions: 0, files: 0, failed: 0 };
    for (const dir of claudeDirs()) {
      for (const s of this.sessionsFor(dir).values()) {
        if (!s.sourceGone) continue;
        try { const r = await this.restore(s.id, dir); out.sessions++; out.files += r.restored; } catch { out.failed++; }
      }
    }
    return out;
  }

  status() {
    let gz = 0, size = 0, sessions = 0, onlyHere = 0;
    for (const f of Object.values(this.m.files)) { gz += f.gz; size += f.size; }
    for (const dir of claudeDirs()) for (const s of this.sessionsFor(dir).values()) { sessions++; if (s.sourceGone) onlyHere++; }
    return {
      ...this.settings(), dir: archiveRoot(), running: !!this.running, last: this.last,
      sessions, onlyHere, files: Object.keys(this.m.files).length, bytes: gz, originalBytes: size, prunedBefore: this.m.floor || 0,
    };
  }
}
