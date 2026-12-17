import fs from 'node:fs';
import path from 'node:path';
import { cleanPrompt } from '../text.js';

/**
 * Claude Desktop app sessions (Code / Cowork tab):
 *   <desktopDir>/local-agent-mode-sessions/<account>/<org>/local_<id>.json   metadata
 *   <desktopDir>/local-agent-mode-sessions/<account>/<org>/local_<id>/.claude/projects/<enc>/<cliSessionId>.jsonl
 * Only safe display fields are read; system prompts, emails and configs are never exposed.
 */
export function readDesktopSessions(desktopDir) {
  const out = [];
  if (!desktopDir) return out;
  const root = path.join(desktopDir, 'local-agent-mode-sessions');
  for (const acct of safeDirs(root)) {
    for (const org of safeDirs(path.join(root, acct))) {
      const base = path.join(root, acct, org);
      let files = [];
      try { files = fs.readdirSync(base).filter((f) => /^local_.*\.json$/.test(f)); } catch { continue; }
      for (const f of files) {
        let d;
        try { d = JSON.parse(fs.readFileSync(path.join(base, f), 'utf8')); } catch { continue; }
        // Desktop chats without a project get a folder inside the app's own data dir; that is not a project.
        const folders = Array.isArray(d.userSelectedFolders)
          ? d.userSelectedFolders.filter((x) => typeof x === 'string' && !x.startsWith(desktopDir))
          : [];
        const workDir = path.join(base, f.replace(/\.json$/, ''));
        out.push({
          id: d.sessionId || f.replace(/\.json$/, ''),
          cliSessionId: d.cliSessionId || null,
          title: d.title || null,
          cwd: folders[0] || null,
          folders,
          model: d.model || null,
          startedAt: Number(d.createdAt) || 0,
          lastActiveAt: Number(d.lastActivityAt) || Number(d.createdAt) || 0,
          firstPrompt: cleanPrompt(d.initialMessage) || null,
          archived: d.isArchived === true,
          transcript: d.cliSessionId ? findTranscript(workDir, d.cliSessionId) : null,
          outputsDir: existsDir(path.join(workDir, 'outputs')) ? path.join(workDir, 'outputs') : null,
        });
      }
    }
  }
  return out;
}

function findTranscript(workDir, cliId) {
  const pdir = path.join(workDir, '.claude', 'projects');
  for (const enc of safeDirs(pdir)) {
    const f = path.join(pdir, enc, `${cliId}.jsonl`);
    if (fs.existsSync(f)) return f;
  }
  return null;
}

function safeDirs(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; }
}
function existsDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }
