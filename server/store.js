import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/*
 * The workbook: Orbit's own record of what the user tells it, as opposed to what it reads from
 * Claude Code. Accepted results, reviewed items, decisions confirmed or superseded, corrections,
 * objectives, exclusions. Everything else Orbit shows is derived and can be rebuilt; this cannot,
 * so it is kept simple and durable:
 *
 *   ~/.orbit/workbook/
 *     meta.json         { schema }               (migrations run when it is older)
 *     <log>.jsonl       one record per line, append-only, 0600
 *
 * A record is { id, at, op: 'put' | 'del', ...fields }. Reading folds a log into its current
 * state (last write per id wins; 'del' removes). A torn last line from a crash is ignored.
 * Logs are compacted (rewritten atomically) when more than half their lines are obsolete.
 * Kept behind this small interface so moving to node:sqlite later is a contained change.
 */

export const SCHEMA = 1;
const LOG = /^[a-z][a-z0-9-]{0,40}$/;

// Ordered upgrades from one schema to the next. Each receives the workbook directory.
const MIGRATIONS = [
  // { to: 2, run(dir) { … } },
];

export class Workbook {
  constructor(dir) {
    this.dir = dir;
    this.cache = new Map(); // log -> Map(id -> record)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.migrate();
  }

  metaFile() { return path.join(this.dir, 'meta.json'); }

  migrate() {
    let meta = { schema: 0 };
    try { meta = JSON.parse(fs.readFileSync(this.metaFile(), 'utf8')); } catch {}
    if (meta.schema > SCHEMA) throw new Error(`Orbit's workbook was written by a newer Orbit (schema ${meta.schema}). Update Orbit to keep using it.`);
    for (const m of MIGRATIONS) if (m.to > meta.schema && m.to <= SCHEMA) { m.run(this.dir); meta.schema = m.to; }
    if (meta.schema !== SCHEMA || !fs.existsSync(this.metaFile())) this.writeAtomic(this.metaFile(), JSON.stringify({ schema: SCHEMA }) + '\n');
  }

  file(log) {
    if (!LOG.test(log)) throw new Error(`Bad workbook log name: ${log}`);
    return path.join(this.dir, `${log}.jsonl`);
  }

  /** Current state of a log: Map(id -> record). */
  read(log) {
    if (this.cache.has(log)) return this.cache.get(log);
    const state = new Map();
    let lines = 0;
    let text = '';
    try { text = fs.readFileSync(this.file(log), 'utf8'); } catch {}
    for (const line of text.split('\n')) {
      if (!line) continue;
      let r;
      try { r = JSON.parse(line); } catch { continue; } // torn write: ignore
      if (!r || typeof r.id !== 'string') continue;
      lines++;
      if (r.op === 'del') state.delete(r.id); else state.set(r.id, r);
    }
    this.cache.set(log, state);
    if (lines > 200 && state.size < lines / 2) this.compact(log);
    return state;
  }

  list(log) { return [...this.read(log).values()]; }
  get(log, id) { return this.read(log).get(id) ?? null; }

  /** Create or replace a record. Returns it. */
  put(log, fields) {
    const rec = { ...fields, id: fields.id || crypto.randomUUID(), at: Date.now(), op: 'put' };
    this.append(log, rec);
    this.read(log).set(rec.id, rec);
    return rec;
  }

  del(log, id) {
    this.append(log, { id, at: Date.now(), op: 'del' });
    this.read(log).delete(id);
  }

  append(log, rec) {
    const f = this.file(log);
    const fd = fs.openSync(f, 'a', 0o600);
    try { fs.writeSync(fd, JSON.stringify(rec) + '\n'); } finally { fs.closeSync(fd); }
  }

  compact(log) {
    const body = [...this.read(log).values()].map((r) => JSON.stringify(r)).join('\n');
    this.writeAtomic(this.file(log), body ? body + '\n' : '');
  }

  writeAtomic(file, text) {
    const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
}
