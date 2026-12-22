import fs from 'node:fs';
import path from 'node:path';

/*
 * Compare file versions kept by Claude Code's file history (~/.claude/file-history/<session>/<backup>).
 * Read on demand, never copied. Text only, up to 2 MB per side.
 */

const MAX = 2 * 1024 * 1024;

/** Contents of one stored backup, or the file as it is now. { text } or { error }. */
export function readSide(file) {
  let st;
  try { st = fs.statSync(file); } catch { return { error: 'Not on disk any more.' }; }
  if (!st.isFile()) return { error: 'Not a file.' };
  if (st.size > MAX) return { error: 'Too large to compare here (over 2 MB).' };
  const buf = fs.readFileSync(file);
  if (buf.includes(0)) return { error: 'Not a text file.' };
  return { text: buf.toString('utf8') };
}

export function backupPath(claudeDir, sessionId, backupName) {
  if (!/^[\w.@-]+$/.test(backupName) || !/^[\w-]+$/.test(sessionId)) return null;
  const dir = path.join(claudeDir, 'file-history', sessionId);
  const p = path.join(dir, backupName);
  return p.startsWith(dir + path.sep) ? p : null;
}

/**
 * Line diff (Myers, O((N+M)·D)) as hunks with 3 lines of context.
 * Each line: { t: ' ' | '-' | '+', a?: old line no, b?: new line no, s: text }.
 */
export function diffLines(oldText, newText, { context = 3, maxEdits = 4000 } = {}) {
  const a = split(oldText), b = split(newText);
  const n = a.length, m = b.length, max = n + m;
  const v = new Map([[1, 0]]);
  const trace = [];
  let found = false;
  for (let d = 0; d <= max && d <= maxEdits; d++) {
    trace.push(new Map(v));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1)) ? v.get(k + 1) ?? 0 : (v.get(k - 1) ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v.set(k, x);
      if (x >= n && y >= m) { found = true; break; }
    }
    if (found) break;
  }
  if (!found) return { tooBig: true, hunks: [], added: 0, removed: 0 };
  // Walk back to the edit script.
  const ops = [];
  let x = n, y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const vv = trace[d], k = x - y;
    const prevK = k === -d || (k !== d && (vv.get(k - 1) ?? -1) < (vv.get(k + 1) ?? -1)) ? k + 1 : k - 1;
    const px = vv.get(prevK) ?? 0, py = px - prevK;
    while (x > px && y > py) { ops.push({ t: ' ', a: x, b: y, s: a[x - 1] }); x--; y--; }
    if (d > 0) { if (x === px) ops.push({ t: '+', b: y, s: b[y - 1] }); else ops.push({ t: '-', a: x, s: a[x - 1] }); }
    x = px; y = py;
  }
  ops.reverse();
  // `at`: how many old lines come before this one (where it sits in the old file).
  let pos = 0, added = 0, removed = 0;
  for (const o of ops) { o.at = pos; if (o.t !== '+') pos++; if (o.t === '+') added++; if (o.t === '-') removed++; }
  // Hunks: every change with `context` lines around it, overlapping ranges merged.
  const ranges = [];
  ops.forEach((o, i) => {
    if (o.t === ' ') return;
    const lo = Math.max(0, i - context), hi = Math.min(ops.length - 1, i + context);
    const last = ranges[ranges.length - 1];
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi); else ranges.push([lo, hi]);
  });
  const hunks = ranges.map(([lo, hi]) => ({ lines: ops.slice(lo, hi + 1) }));
  return { tooBig: false, hunks, added, removed };
}

function split(t) { if (!t) return []; const l = t.split('\n'); if (l[l.length - 1] === '') l.pop(); return l; }

/** Apply a diff's lines back to rebuild the new text (used to prove the diff is exact). */
export function applyOps(oldText, hunks) {
  const a = split(oldText), out = [];
  let ai = 0;
  for (const h of hunks) {
    while (ai < h.lines[0].at) out.push(a[ai++]);
    for (const l of h.lines) { if (l.t === ' ') { out.push(a[ai++]); } else if (l.t === '-') ai++; else out.push(l.s); }
  }
  while (ai < a.length) out.push(a[ai++]);
  return out;
}
