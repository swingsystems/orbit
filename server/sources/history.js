import path from 'node:path';
import { eachLine, statSafe } from '../jsonl.js';
import { cleanPrompt } from '../text.js';

const GAP_MS = 60 * 60 * 1000; // history rows without sessionId: split by 1h gaps

let cache = { mtime: 0, size: 0, dir: '', sessions: new Map() };

/**
 * history.jsonl: one row per prompt the user typed, kept long after transcripts are cleaned.
 * Fields seen: display, pastedContents, timestamp, project (absolute cwd), sessionId (newer versions).
 */
export async function readHistory(claudeDir) {
  const file = path.join(claudeDir, 'history.jsonl');
  const st = statSafe(file);
  if (!st) return new Map();
  if (cache.dir === claudeDir && cache.mtime === st.mtimeMs && cache.size === st.size) return cache.sessions;

  const sessions = new Map();
  const orphanLast = new Map(); // project -> synthetic session for rows without sessionId
  await eachLine(file, (r) => {
    const ts = Number(r.timestamp) || 0;
    const cwd = typeof r.project === 'string' ? r.project : null;
    let id = typeof r.sessionId === 'string' ? r.sessionId : null;
    if (!id) {
      const prev = orphanLast.get(cwd);
      if (prev && ts - prev.lastActiveAt < GAP_MS) id = prev.id;
      else id = `hist-${ts}`;
    }
    let s = sessions.get(id);
    if (!s) {
      s = { id, cwd, prompts: 0, firstPrompt: null, lastPrompt: null, startedAt: ts, lastActiveAt: ts, promptLog: [] };
      sessions.set(id, s);
    }
    if (!r.sessionId) orphanLast.set(cwd, s);
    const text = cleanPrompt(r.display);
    if (text) {
      s.prompts++;
      if (!s.firstPrompt) s.firstPrompt = text;
      s.lastPrompt = text;
      if (s.promptLog.length < 400) s.promptLog.push({ ts, text: text.slice(0, 2000) });
    }
    if (!s.cwd && cwd) s.cwd = cwd;
    if (ts && ts < s.startedAt) s.startedAt = ts;
    if (ts > s.lastActiveAt) s.lastActiveAt = ts;
  });
  cache = { mtime: st.mtimeMs, size: st.size, dir: claudeDir, sessions };
  return sessions;
}
