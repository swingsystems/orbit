import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { eachLine, statSafe } from '../jsonl.js';
import { truncate } from '../text.js';

/*
 * OpenAI Codex sessions, read-only. Format checked against real Codex Desktop rollouts
 * (CLI versions 0.153–0.160, December 2026):
 *
 *   <codex home>/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl[.zst]   (and archived_sessions/)
 *   <codex home>/session_index.jsonl   {id, thread_name, updated_at}: the titles Codex shows
 *
 * Each rollout line is {timestamp, type, payload}. Orbit uses:
 *   session_meta              id, cwd, originator, cli_version, source / thread_source
 *   turn_context              model
 *   event_msg item_completed  UserMessage, AgentMessage, CommandExecution (command + real exit code),
 *                             FileChange (paths), McpToolCall: the clean record of what happened
 *   token_usage_record        per-response tokens (input includes cached input)
 * Older rollouts without item_completed fall back to response_item messages.
 *
 * Orbit never writes to the Codex folder and never starts Codex.
 */

export const zstdAvailable = typeof zlib.createZstdDecompress === 'function';

/** The Codex home folder, or null. Demo mode only reads its generated folder. */
export function codexDir() {
  const env = process.env.ORBIT_CODEX_DIR || (!process.env.ORBIT_DEMO && process.env.CODEX_HOME);
  const dir = env ? path.resolve(env) : process.env.ORBIT_DEMO ? null : path.join(os.homedir(), '.codex');
  return dir && statSafe(path.join(dir, 'sessions')) ? dir : null;
}

/** Rollout files, newest folders first. Skips compressed ones when this Node cannot read zstd. */
export function listCodexFiles(dir) {
  const out = { files: [], unreadable: 0 };
  const walk = (d, archived, depth) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && depth < 4) walk(p, archived, depth + 1);
      else if (e.isFile() && /^rollout-.*\.jsonl(\.zst)?$/.test(e.name)) {
        if (e.name.endsWith('.zst') && !zstdAvailable) { out.unreadable++; continue; }
        out.files.push({ file: p, archived });
      }
    }
  };
  walk(path.join(dir, 'sessions'), false, 0);
  walk(path.join(dir, 'archived_sessions'), true, 0);
  return out;
}

/** Titles from session_index.jsonl (the last entry for an id wins, as in Codex). */
export function readCodexTitles(dir) {
  const titles = new Map();
  let text = '';
  try { text = fs.readFileSync(path.join(dir, 'session_index.jsonl'), 'utf8'); } catch { return titles; }
  for (const line of text.split('\n')) {
    try { const r = JSON.parse(line); if (r.id && r.thread_name) titles.set(r.id, String(r.thread_name)); } catch {}
  }
  return titles;
}

export const isCodexFile = (f) => /(^|[\\/])rollout-[^\\/]*\.jsonl(\.zst)?$/.test(String(f || ''));

/** Codex wraps context it adds (environment, browser page, plugins) in tags; keep only what the person typed. */
// Codex's own wrapper tags: snake_case or kebab-case names (environment_context, in-app-browser-context, …) and image.
const WRAPPER = /<((?:[a-z]+[_-][\w-]*)|image)\b[^>]*>[\s\S]*?<\/\1>/gi;
export function cleanCodexPrompt(t) {
  let s = String(t || '');
  for (let i = 0; i < 5; i++) { const next = s.replace(WRAPPER, ''); if (next === s) break; s = next; }
  return s.trim();
}

const textOf = (content) => (Array.isArray(content) ? content : [])
  .map((c) => (c && typeof c.text === 'string' ? c.text : '')).filter(Boolean).join('\n');
const shellText = (cmd) => (Array.isArray(cmd) ? cmd.join(' ') : String(cmd || ''));
/** Codex runs commands as `/bin/zsh -lc "<cmd>"`; show the command itself. */
export function unwrapShell(cmd) {
  const s = shellText(cmd);
  const m = s.match(/^\S*\/(?:ba|z)?sh\s+-l?c\s+([\s\S]+)$/);
  if (!m) return s;
  let inner = m[1].trim();
  if ((inner.startsWith('"') && inner.endsWith('"')) || (inner.startsWith("'") && inner.endsWith("'"))) inner = inner.slice(1, -1);
  return inner.replace(/\\"/g, '"');
}

/**
 * Walk one rollout and call `on` for each normalised record:
 *   meta {id, cwd, originator, version, subagent}, model, prompt, reply, command, files, mcp, usage.
 */
async function walk(file, on) {
  let hasItems = false;
  const legacy = []; // model-facing messages, used only when the file has no item_completed records
  await eachLine(file, (r) => {
    const p = r.payload || {};
    const ts = r.timestamp ? Date.parse(r.timestamp) : 0;
    if (r.type === 'session_meta') {
      const sub = p.thread_source && p.thread_source !== 'user';
      return on({ t: 'meta', ts, id: p.id || p.session_id, cwd: p.cwd || null, originator: p.originator || null, version: p.cli_version || null, subagent: !!sub, threadSource: p.thread_source || null });
    }
    if (r.type === 'turn_context') return p.model ? on({ t: 'model', ts, model: p.model }) : undefined;
    if (r.type === 'token_usage_record' && p.usage) return on({ t: 'usage', ts, usage: p.usage });
    if (r.type === 'event_msg' && p.type === 'item_completed' && p.item) {
      hasItems = true;
      const it = p.item;
      if (it.type === 'UserMessage') return on({ t: 'prompt', ts, text: cleanCodexPrompt(textOf(it.content)) });
      if (it.type === 'AgentMessage') return on({ t: 'reply', ts, text: textOf(it.content) });
      if (it.type === 'CommandExecution') return on({ t: 'command', ts, id: it.id, cmd: unwrapShell(it.command), exit: typeof it.exit_code === 'number' ? it.exit_code : null, output: it.aggregated_output || it.formatted_output || '' });
      if (it.type === 'FileChange' && it.changes && typeof it.changes === 'object') return on({ t: 'files', ts, id: it.id, files: Object.keys(it.changes), ok: it.status !== 'failed', kinds: Object.values(it.changes).map((c) => c?.type || 'update') });
      if (it.type === 'McpToolCall') return on({ t: 'mcp', ts, id: it.id, name: `${it.server || 'mcp'}.${it.tool || ''}`, input: it.arguments, error: !!it.result?.isError, output: textOf(it.result?.content) });
      return;
    }
    // Older rollouts: no item_completed, only model-facing messages.
    if (!hasItems && r.type === 'response_item' && p.type === 'message' && legacy.length < 20000) {
      if (p.role === 'user') legacy.push({ t: 'prompt', ts, text: cleanCodexPrompt(textOf(p.content)), legacy: true });
      else if (p.role === 'assistant') legacy.push({ t: 'reply', ts, text: textOf(p.content), legacy: true });
    }
  }, { skipHeavy: false });
  if (!hasItems) for (const e of legacy) if (on(e) === false) break;
}

/** List summary in the same shape as a Claude Code transcript summary. */
export async function summarizeCodex(file, { titles = new Map() } = {}) {
  const st = statSafe(file);
  const s = {
    id: (path.basename(file).match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i) || [])[1] || path.basename(file),
    file, bytes: st ? st.size : 0, mtime: st ? st.mtimeMs : 0,
    cwd: null, gitBranch: null, version: null, entrypoint: null, originator: null, subagent: false,
    title: null, aiTitle: null, agentName: null, firstPrompt: null, lastPrompt: null,
    startedAt: 0, lastActiveAt: 0, model: null, messages: 0, userTurns: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    costUSD: null, linesAdded: null, linesRemoved: null, filesTouched: [], activeHours: [], usage: [],
  };
  const files = new Set(), hours = new Set(), buckets = new Map();
  let model = null;
  await walk(file, (e) => {
    if (e.ts) {
      if (!s.startedAt || e.ts < s.startedAt) s.startedAt = e.ts;
      if (e.ts > s.lastActiveAt) s.lastActiveAt = e.ts;
    }
    switch (e.t) {
      case 'meta': if (e.id) s.id = e.id; s.cwd = s.cwd || e.cwd; s.originator = e.originator; s.version = e.version; s.subagent = e.subagent; break;
      case 'model': model = e.model; s.model = e.model; break;
      case 'prompt':
        s.messages++;
        if (!e.text) break;
        s.userTurns++;
        if (e.ts) hours.add(Math.floor(e.ts / 3600000));
        if (!s.firstPrompt) s.firstPrompt = e.text;
        s.lastPrompt = e.text;
        break;
      case 'reply': s.messages++; break;
      case 'files': if (e.ok) for (const f of e.files) files.add(f); break;
      case 'usage': {
        // OpenAI counts cached input inside input_tokens; split it out to match Orbit's cache-read column.
        const u = e.usage, cached = u.cached_input_tokens || 0;
        const input = Math.max(0, (u.input_tokens || 0) - cached), out = u.output_tokens || 0, write = u.cache_write_input_tokens || 0;
        s.tokens.input += input; s.tokens.output += out; s.tokens.cacheRead += cached; s.tokens.cacheWrite += write;
        if (e.ts) {
          const k = `${Math.floor(e.ts / 3600000)}|${model || ''}`;
          const b = buckets.get(k) || [0, 0];
          b[0] += input + out + write; b[1] += cached;
          buckets.set(k, b);
        }
        break;
      }
    }
  });
  s.title = titles.get(s.id) || null;
  s.filesTouched = [...files].slice(0, 200);
  s.activeHours = [...hours].sort((a, b) => a - b).slice(-2000);
  s.usage = [...buckets].map(([k, [t, cr]]) => { const [h, m] = k.split('|'); return [Number(h), m, t, cr]; }).sort((a, b) => a[0] - b[0]).slice(-5000);
  return s;
}

/**
 * Display events in Orbit's common shape. Commands become a tool call plus its result, with the real
 * exit code ("Exit code N" on failure, as Claude Code writes it) so evidence labels work the same way.
 */
export async function loadCodexEvents(file, { maxEvents = 3000 } = {}) {
  const events = [];
  const push = (e) => { if (events.length < maxEvents) events.push({ seq: events.length, uuid: null, ...e }); };
  await walk(file, (e) => {
    if (events.length >= maxEvents) return false;
    if (e.t === 'prompt' && e.text) push({ kind: 'user', ts: e.ts, text: truncate(e.text, 20000) });
    else if (e.t === 'reply' && e.text) push({ kind: 'assistant', ts: e.ts, text: truncate(e.text, 20000) });
    else if (e.t === 'command') {
      push({ kind: 'tool_use', ts: e.ts, name: 'exec_command', id: e.id, input: JSON.stringify({ command: e.cmd }, null, 2) });
      const failed = e.exit != null && e.exit !== 0;
      push({ kind: 'tool_result', ts: e.ts, forId: e.id, error: failed, exit: e.exit, text: truncate((failed ? `Exit code ${e.exit}\n` : '') + e.output, 4000) });
    } else if (e.t === 'files') {
      push({ kind: 'tool_use', ts: e.ts, name: 'apply_patch', id: e.id, input: JSON.stringify({ files: e.files, changes: e.kinds }, null, 2) });
      push({ kind: 'tool_result', ts: e.ts, forId: e.id, error: !e.ok, text: e.ok ? `Changed ${e.files.length} file${e.files.length === 1 ? '' : 's'}` : 'The change failed.' });
    } else if (e.t === 'mcp') {
      push({ kind: 'tool_use', ts: e.ts, name: e.name, id: e.id, input: truncate(JSON.stringify(e.input ?? {}, null, 2), 4000) });
      push({ kind: 'tool_result', ts: e.ts, forId: e.id, error: e.error, text: truncate(e.output, 4000) });
    }
  });
  return events;
}

/** Prompts and replies for search and summaries. */
export async function loadCodexSearchText(file, { maxChars = 50000 } = {}) {
  const out = [];
  await walk(file, (e) => {
    if ((e.t === 'prompt' || e.t === 'reply') && e.text && e.text.trim()) out.push({ kind: e.t === 'prompt' ? 'prompt' : 'reply', ts: e.ts, text: e.text.slice(0, maxChars) });
  });
  return out;
}

/**
 * Names the Codex app gives its internal project folders ("Legal things" instead of g-p-6a6e…), from
 * .codex-global-state.json → local-projects. App state, not a documented format: best effort, never required.
 */
export function readCodexProjectNames(dir) {
  const names = new Map();
  try {
    const d = JSON.parse(fs.readFileSync(path.join(dir, '.codex-global-state.json'), 'utf8'));
    for (const p of Object.values(d['local-projects'] || {})) {
      if (!p || typeof p.name !== 'string' || !p.name.trim()) continue;
      // Only Codex's own internal folders: a folder you also use elsewhere keeps the name Orbit already gave it.
      for (const root of p.rootPaths || []) if (typeof root === 'string' && path.resolve(root).startsWith(path.resolve(dir) + path.sep)) names.set(path.resolve(root), p.name.trim().slice(0, 80));
    }
  } catch {}
  return names;
}
