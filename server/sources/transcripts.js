import fs from 'node:fs';
import path from 'node:path';
import { eachLine, statSafe } from '../jsonl.js';
import { cleanPrompt, contentText, truncate } from '../text.js';
import { isCodexFile, loadCodexEvents, loadCodexSearchText } from './codex.js';
import { isChatGPTFile, loadChatGPTEvents, loadChatGPTSearchText } from './chatgpt.js';

const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/** Map transcript `entrypoint` to a human origin label. */
export function originFromEntrypoint(ep) {
  const e = String(ep || '').toLowerCase();
  if (e.includes('vscode') || e.includes('jetbrains') || e.includes('ide') || e.includes('cursor')) return 'ide';
  if (e.includes('desktop')) return 'desktop';
  if (e.includes('sdk') || e.includes('action')) return 'sdk';
  if (e.includes('remote') || e.includes('web')) return 'cloud';
  return 'cli';
}

/** List top-level session transcripts: <claudeDir>/projects/<encoded>/<id>.jsonl */
export function listTranscriptFiles(projectsDir) {
  const out = [];
  let dirs = [];
  try { dirs = fs.readdirSync(projectsDir, { withFileTypes: true }); } catch { return out; }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const pdir = path.join(projectsDir, d.name);
    let files = [];
    try { files = fs.readdirSync(pdir); } catch { continue; }
    for (const f of files) if (f.endsWith('.jsonl')) out.push({ file: path.join(pdir, f), encodedDir: d.name });
  }
  return out;
}

/** Best-effort decode of an encoded project dir. Lossy: '-' may have been '/', ' ', '_' or '.'. */
export function decodeProjectDir(name) {
  if (/^[A-Za-z]--/.test(name)) return name[0] + ':\\' + name.slice(3).replace(/-/g, '\\');
  return name.replace(/-/g, '/');
}

/** Cheap summary of one transcript for list views. Cached by caller on mtime+size. */
export async function summarizeTranscript(file) {
  const st = statSafe(file);
  const s = {
    id: path.basename(file).replace(/\.jsonl(\.gz|\.br)?$/, ''),
    file,
    bytes: st ? st.size : 0,
    mtime: st ? st.mtimeMs : 0,
    cwd: null, gitBranch: null, version: null, entrypoint: null,
    title: null, aiTitle: null, agentName: null,
    firstPrompt: null, lastPrompt: null,
    startedAt: 0, lastActiveAt: 0,
    model: null, messages: 0, userTurns: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    costUSD: null, linesAdded: null, linesRemoved: null,
    filesTouched: [],
    activeHours: [],
    // Token use per hour and model: [hour, model, tokens (input + output + cache writes), cacheReads].
    usage: [],
  };
  const files = new Set();
  const buckets = new Map();
  const hours = new Set();
  await eachLine(file, (r) => {
    const ts = r.timestamp ? Date.parse(r.timestamp) : 0;
    if (ts) {
      if (!s.startedAt || ts < s.startedAt) s.startedAt = ts;
      if (ts > s.lastActiveAt) s.lastActiveAt = ts;
    }
    switch (r.type) {
      case 'custom-title': s.title = r.customTitle || s.title; return;
      case 'ai-title': s.aiTitle = r.aiTitle || s.aiTitle; return;
      case 'agent-name': s.agentName = r.agentName || s.agentName; return;
      case 'last-prompt': { const p = cleanPrompt(r.lastPrompt); if (p) s.lastPrompt = p; return; }
      case 'cost-state':
        if (typeof r.totalCostUSD === 'number') s.costUSD = r.totalCostUSD;
        if (typeof r.totalLinesAdded === 'number') s.linesAdded = r.totalLinesAdded;
        if (typeof r.totalLinesRemoved === 'number') s.linesRemoved = r.totalLinesRemoved;
        return;
      case 'user':
      case 'assistant':
        break;
      default:
        return;
    }
    if (r.isSidechain) return;
    if (!s.cwd && r.cwd) s.cwd = r.cwd;
    if (r.gitBranch) s.gitBranch = r.gitBranch;
    if (r.version) s.version = r.version;
    if (!s.entrypoint && r.entrypoint) s.entrypoint = r.entrypoint;
    if (!s.id && r.sessionId) s.id = r.sessionId;
    s.messages++;
    const m = r.message || {};
    if (r.type === 'user' && !r.isMeta && !r.toolUseResult) {
      const p = cleanPrompt(contentText(m.content));
      if (p) {
        s.userTurns++;
        if (ts) hours.add(Math.floor(ts / 3600000));
        if (!s.firstPrompt) s.firstPrompt = p;
        s.lastPrompt = p;
      }
    }
    if (r.type === 'assistant') {
      if (m.model && m.model !== '<synthetic>') s.model = m.model;
      const u = m.usage;
      if (u) {
        s.tokens.input += u.input_tokens || 0;
        s.tokens.output += u.output_tokens || 0;
        s.tokens.cacheRead += u.cache_read_input_tokens || 0;
        s.tokens.cacheWrite += u.cache_creation_input_tokens || 0;
        if (ts) {
          const k = `${Math.floor(ts / 3600000)}|${m.model || ''}`;
          const b = buckets.get(k) || [0, 0];
          b[0] += (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_creation_input_tokens || 0);
          b[1] += u.cache_read_input_tokens || 0;
          buckets.set(k, b);
        }
      }
      if (Array.isArray(m.content)) {
        for (const b of m.content) {
          if (b && b.type === 'tool_use' && FILE_TOOLS.has(b.name)) {
            const fp = b.input && (b.input.file_path || b.input.notebook_path);
            if (typeof fp === 'string') files.add(fp);
          }
        }
      }
    }
  });
  s.filesTouched = [...files].slice(0, 200);
  s.activeHours = [...hours].sort((a, b) => a - b).slice(-2000);
  s.usage = [...buckets].map(([k, [t, cr]]) => { const [h, model] = k.split('|'); return [Number(h), model, t, cr]; }).sort((a, b) => a[0] - b[0]).slice(-5000);
  return s;
}

/** Full, display-ready event list for the transcript viewer. */
export async function loadTranscriptEvents(file, { maxEvents = 3000 } = {}) {
  // Other tools' sessions are read by their own adapters into the same event shape.
  if (isCodexFile(file)) return loadCodexEvents(file, { maxEvents });
  if (isChatGPTFile(file)) return loadChatGPTEvents(file, { maxEvents });
  const events = [];
  await eachLine(file, (r) => {
    if (events.length >= maxEvents) return false;
    if ((r.type !== 'user' && r.type !== 'assistant') || r.isSidechain) return;
    const ts = r.timestamp ? Date.parse(r.timestamp) : 0;
    const m = r.message || {};
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : Array.isArray(m.content) ? m.content : [];
    for (const b of blocks) {
      if (!b) continue;
      if (b.type === 'text') {
        const text = r.type === 'user' ? cleanPrompt(b.text) : b.text;
        if (!text || r.isMeta) continue;
        events.push({ seq: events.length, uuid: r.uuid || null, kind: r.type, ts, text: truncate(text, 20000) });
      } else if (b.type === 'tool_use') {
        events.push({ seq: events.length, uuid: r.uuid || null, kind: 'tool_use', ts, name: b.name, id: b.id || null, input: truncate(JSON.stringify(b.input ?? {}, null, 2), 4000) });
      } else if (b.type === 'tool_result') {
        const c = typeof b.content === 'string' ? b.content : contentText(b.content);
        events.push({ seq: events.length, uuid: r.uuid || null, kind: 'tool_result', ts, error: !!b.is_error, forId: b.tool_use_id || null, text: truncate(c || '', 4000) });
      }
    }
  });
  return events;
}

/**
 * Earlier versions of files Claude edited in this session, from Claude Code's file history.
 * Transcripts carry `file-history-snapshot` records mapping each tracked file to a stored backup
 * (`<claudeDir>/file-history/<sessionId>/<backupFileName>`). Index only: paths, versions, times and
 * whether the backup still exists. File contents are read on demand, never copied.
 */
export async function loadFileVersions(file, { sessionId, claudeDir } = {}) {
  const seen = new Map();
  await eachLine(file, (r) => {
    const backups = r.snapshot && r.snapshot.trackedFileBackups;
    if (!backups || typeof backups !== 'object') return;
    for (const [p, b] of Object.entries(backups)) {
      if (!b || typeof b.backupFileName !== 'string' || !/^[\w.@-]+$/.test(b.backupFileName)) continue;
      const k = `${p}\0${b.version}`;
      if (seen.has(k)) continue;
      const stored = claudeDir && sessionId ? path.join(claudeDir, 'file-history', sessionId, b.backupFileName) : null;
      seen.set(k, {
        path: p, version: Number(b.version) || 0, backup: b.backupFileName,
        at: b.backupTime ? Date.parse(b.backupTime) : 0, messageId: r.messageId || null,
        available: !!(stored && statSafe(stored)),
      });
    }
  }, { only: /^\{"type":"file-history-snapshot"/ });
  return [...seen.values()].sort((a, b) => a.path.localeCompare(b.path) || a.version - b.version);
}

/** What search needs from a transcript: your prompts and Claude's replies (no tool output), in order. */
export async function loadSearchText(file, { maxChars = 50000 } = {}) {
  if (isCodexFile(file)) return loadCodexSearchText(file, { maxChars });
  if (isChatGPTFile(file)) return loadChatGPTSearchText(file, { maxChars });
  const out = [];
  await eachLine(file, (r) => {
    if ((r.type !== 'user' && r.type !== 'assistant') || r.isSidechain || r.isMeta || r.toolUseResult) return;
    const m = r.message || {};
    const raw = typeof m.content === 'string' ? m.content
      : Array.isArray(m.content) ? m.content.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n') : '';
    const text = r.type === 'user' ? cleanPrompt(raw) : raw;
    if (!text || !text.trim()) return;
    out.push({ kind: r.type === 'user' ? 'prompt' : 'reply', ts: r.timestamp ? Date.parse(r.timestamp) : 0, text: text.slice(0, maxChars) });
  });
  return out;
}
