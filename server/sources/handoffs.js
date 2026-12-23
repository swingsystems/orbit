import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { homeDir, orbitDir, ensureOrbitDir } from '../config.js';

const NAME = /(hand[-_ ]?off|session[-_ ]?summary|session[-_ ]?notes)/i;
const EXT = /\.(md|markdown|txt)$/i;
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', '.next', '.nuxt', 'target', 'vendor',
  '.venv', 'venv', 'env', '__pycache__', '.cache', '.npm', '.yarn', 'Library', 'Applications', '.Trash',
  'Photos Library.photoslibrary', 'Pictures', 'Movies', 'Music', '.terraform', 'coverage', '.idea', '.vscode',
]);
const MAX_DEPTH = 6;
const MAX_ENTRIES = 60000; // directory entries visited per scan
const MAX_BYTES = 2 * 1024 * 1024;
const CONFIG = () => path.join(orbitDir, 'config.json');

export function readConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG(), 'utf8')); } catch { return {}; }
}

export function writeConfig(patch) {
  ensureOrbitDir();
  const next = { ...readConfig(), ...patch };
  const tmp = CONFIG() + `.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, CONFIG());
  return next;
}

/** A root is scannable if it is an absolute, existing directory and not the whole disk or the bare home dir. */
export function validRoot(p) {
  if (typeof p !== 'string' || !path.isAbsolute(p)) return false;
  const r = path.resolve(p);
  if (r === path.parse(r).root || r === homeDir) return false;
  try { return fs.statSync(r).isDirectory(); } catch { return false; }
}

/** Suggested roots for onboarding: common work dirs + every folder Claude ran in, minus nested duplicates. */
export function candidateRoots(projectCwds) {
  const c = new Set();
  for (const d of ['Projects', 'Documents', 'Code', 'code', 'dev', 'src', 'work', 'repos', 'git']) {
    const p = path.join(homeDir, d);
    if (validRoot(p)) c.add(p);
  }
  for (const p of projectCwds) if (p && validRoot(p)) c.add(path.resolve(p));
  return collapse([...c]);
}

/** Drop roots already covered by a parent root. */
export function collapse(roots) {
  const sorted = [...new Set(roots.map((r) => path.resolve(r)))].sort((a, b) => a.length - b.length);
  const out = [];
  for (const r of sorted) if (!out.some((p) => r === p || r.startsWith(p + path.sep))) out.push(r);
  return out.sort();
}

function walk(root, onFile, budget) {
  const stack = [{ dir: root, depth: 0 }];
  while (stack.length && budget.left > 0) {
    const { dir, depth } = stack.pop();
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (--budget.left <= 0) break;
      if (e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < MAX_DEPTH && !SKIP_DIRS.has(e.name) && !(e.name.startsWith('.') && e.name !== '.claude')) stack.push({ dir: full, depth: depth + 1 });
      } else if (e.isFile() && EXT.test(e.name) && NAME.test(e.name)) {
        onFile(full);
      }
    }
  }
}

const idOf = (p) => crypto.createHash('sha1').update(p).digest('hex').slice(0, 16);

function summarize(file, kind, st) {
  let head = '';
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(Math.min(st.size, 8192));
    fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    head = buf.toString('utf8');
  } catch {}
  const lines = head.split(/\r?\n/);
  const h = lines.find((l) => /^#{1,3}\s+\S/.test(l));
  const title = (h ? h.replace(/^#+\s*/, '') : path.basename(file).replace(EXT, '').replace(/[-_]+/g, ' ')).trim().slice(0, 200);
  const excerpt = lines
    .filter((l) => l.trim() && l !== h && !/^(#|---|```|\|[-:| ]+\|$)/.test(l.trim()))
    .join(' ')
    .replace(/[*_`>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 320);
  const dm = path.basename(file).match(/(20\d\d)[-_]?(\d\d)[-_]?(\d\d)/);
  return {
    id: idOf(file), path: file, name: path.basename(file), dir: path.dirname(file), kind,
    title, excerpt, size: st.size, mtime: st.mtimeMs,
    dateHint: dm ? `${dm[1]}-${dm[2]}-${dm[3]}` : null,
  };
}

/**
 * Scan chosen roots for handoff notes, plus Claude plan files.
 * Never follows symlinks, skips heavy/system dirs, caps depth, entries and file size.
 */
export function scanHandoffs({ roots, claudeDirs }) {
  const t0 = Date.now();
  const budget = { left: MAX_ENTRIES };
  const seen = new Map();
  for (const root of collapse(roots.filter(validRoot))) {
    walk(root, (f) => {
      if (seen.has(f)) return;
      const st = fs.statSync(f, { throwIfNoEntry: false });
      if (st && st.size <= MAX_BYTES) seen.set(f, summarize(f, 'handoff', st));
    }, budget);
  }
  for (const cd of claudeDirs) {
    const pd = path.join(cd, 'plans');
    let files = [];
    try { files = fs.readdirSync(pd).filter((f) => f.endsWith('.md')); } catch {}
    for (const f of files) {
      const full = path.join(pd, f);
      const st = fs.statSync(full, { throwIfNoEntry: false });
      if (st && st.size <= MAX_BYTES) seen.set(full, summarize(full, 'plan', st));
    }
  }
  return { items: [...seen.values()].sort((a, b) => b.mtime - a.mtime), truncated: budget.left <= 0, ms: Date.now() - t0 };
}

export function readHandoffContent(file) {
  const st = fs.statSync(file, { throwIfNoEntry: false });
  if (!st || st.size > MAX_BYTES) return null;
  return fs.readFileSync(file, 'utf8');
}
