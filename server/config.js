import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const home = os.homedir();

/** All Claude Code config dirs to read. Primary first. */
export function claudeDirs() {
  const dirs = new Set();
  if (process.env.CLAUDE_CONFIG_DIR) dirs.add(path.resolve(process.env.CLAUDE_CONFIG_DIR));
  // Demo mode reads only the generated config dir, never the real ~/.claude.
  if (!process.env.ORBIT_DEMO) dirs.add(path.join(home, '.claude'));
  for (const extra of (process.env.ORBIT_EXTRA_CLAUDE_DIRS || '').split(path.delimiter)) {
    if (extra) dirs.add(path.resolve(extra));
  }
  return [...dirs].filter((d) => exists(d));
}

/** Claude Desktop app data dir, per OS. */
export function desktopDir() {
  if (process.env.ORBIT_DESKTOP_DIR) return exists(process.env.ORBIT_DESKTOP_DIR) ? path.resolve(process.env.ORBIT_DESKTOP_DIR) : null;
  if (process.env.ORBIT_DEMO) return null;
  const p = process.platform;
  const dir =
    p === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Claude')
    : p === 'win32' ? path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude')
    : path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Claude');
  return exists(dir) ? dir : null;
}

export const orbitDir = process.env.ORBIT_HOME || path.join(home, '.orbit');

export function ensureOrbitDir() {
  fs.mkdirSync(orbitDir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(orbitDir, 0o700); } catch {}
  return orbitDir;
}

export function exists(p) {
  try { fs.accessSync(p); return true; } catch { return false; }
}

export const homeDir = home;
