import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { decodeProjectDir } from './transcripts.js';

/*
 * What Claude remembers: auto-memory notes (<claude>/projects/<encoded-folder>/memory/*.md, indexed by
 * MEMORY.md) and the CLAUDE.md instruction files it loads (global, and per project). Read-only.
 */

const MAX = 256 * 1024;
const statSafe = (f) => { try { return fs.statSync(f); } catch { return null; } };
export const encodeDir = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, '-');
const fileId = (f) => crypto.createHash('sha1').update(f).digest('hex').slice(0, 16);

/** Front matter fields we show: name, description, metadata.type (or a top-level type). */
export function memoryMeta(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  const out = { name: null, description: null, type: null, body: m ? text.slice(m[0].length) : text };
  if (!m) return out;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^\s*(name|description|type):\s*(.*)$/);
    if (kv && !out[kv[1]]) out[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '') || null;
  }
  return out;
}

function head(file, n = 4096) {
  try { const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(n); const k = fs.readSync(fd, b, 0, n, 0); fs.closeSync(fd); return b.subarray(0, k).toString('utf8'); } catch { return ''; }
}

function note(file, extra) {
  const st = statSafe(file);
  if (!st || !st.isFile()) return null;
  const meta = memoryMeta(head(file));
  return {
    id: fileId(file), path: file, file: path.basename(file), size: st.size, mtime: st.mtimeMs,
    name: meta.name, description: meta.description ? meta.description.slice(0, 400) : null, type: meta.type, ...extra,
  };
}

/**
 * @param claudeDirs config dirs to read
 * @param folders known project folders (from sessions), used to name encoded dirs and find CLAUDE.md files
 * @param encToCwd encoded dir → real folder, learned from transcripts (encoding is lossy)
 */
export function readMemory(claudeDirs, folders = [], encToCwd = new Map()) {
  const byEnc = new Map([...folders.filter(Boolean).map((f) => [encodeDir(f), f]), ...encToCwd]);
  const groups = [];
  const files = [];
  for (const dir of claudeDirs) {
    const global = [path.join(dir, 'CLAUDE.md')].map((f) => note(f, { kind: 'instructions', scope: 'global' })).filter(Boolean);
    if (global.length) { groups.push({ key: `global:${dir}`, cwd: null, label: 'All projects', instructions: global, notes: [], index: null }); files.push(...global); }
    let encs = [];
    try { encs = fs.readdirSync(path.join(dir, 'projects'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch {}
    for (const enc of encs) {
      const mdir = path.join(dir, 'projects', enc, 'memory');
      let names = [];
      try { names = fs.readdirSync(mdir).filter((n) => n.toLowerCase().endsWith('.md')); } catch { continue; }
      if (!names.length) continue;
      const cwd = byEnc.get(enc) || decodeProjectDir(enc);
      const notes = names.filter((n) => n !== 'MEMORY.md').map((n) => note(path.join(mdir, n), { kind: 'memory', cwd })).filter(Boolean);
      const index = names.includes('MEMORY.md') ? note(path.join(mdir, 'MEMORY.md'), { kind: 'index', cwd }) : null;
      groups.push({ key: `mem:${dir}:${enc}`, cwd, guessed: !byEnc.has(enc), dir: mdir, instructions: [], notes: notes.sort((a, b) => b.mtime - a.mtime), index });
      files.push(...notes); if (index) files.push(index);
    }
  }
  // Project instruction files Claude Code loads: CLAUDE.md, CLAUDE.local.md, .claude/CLAUDE.md
  for (const cwd of folders) {
    if (!cwd) continue;
    const found = ['CLAUDE.md', 'CLAUDE.local.md', path.join('.claude', 'CLAUDE.md')]
      .map((f) => note(path.join(cwd, f), { kind: 'instructions', scope: 'project', cwd })).filter(Boolean);
    if (!found.length) continue;
    let g = groups.find((x) => x.cwd === cwd);
    if (!g) { g = { key: `proj:${cwd}`, cwd, instructions: [], notes: [], index: null }; groups.push(g); }
    g.instructions.push(...found);
    files.push(...found);
  }
  const last = (g) => Math.max(0, ...[...g.notes, ...g.instructions].map((n) => n.mtime));
  groups.sort((a, b) => (a.cwd === null ? -1 : b.cwd === null ? 1 : last(b) - last(a)));
  return { groups, files };
}

/** Content of one file from the listing (never an arbitrary path). */
export function readMemoryFile(file) {
  const st = statSafe(file);
  if (!st || st.size > MAX) return null;
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}
