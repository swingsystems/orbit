import fs from 'node:fs';
import path from 'node:path';

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/**
 * <claudeDir>/sessions/<pid>.json — one per running Claude Code process.
 * Seen fields: pid, sessionId, cwd, startedAt, name, status (busy|idle|…), updatedAt, kind, entrypoint.
 * Stale files (dead pid) are ignored.
 */
export function readLive(claudeDir) {
  const dir = path.join(claudeDir, 'sessions');
  const out = new Map();
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return out; }
  for (const f of files) {
    let d;
    try { d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
    if (!d || !d.sessionId || !alive(d.pid)) continue;
    out.set(d.sessionId, {
      pid: d.pid,
      cwd: d.cwd || null,
      name: d.name || null,
      status: d.status || 'running',
      startedAt: d.startedAt || 0,
      updatedAt: d.statusUpdatedAt || d.updatedAt || 0,
      kind: d.kind || null,
      entrypoint: d.entrypoint || null,
      version: d.version || null,
    });
  }
  return out;
}
