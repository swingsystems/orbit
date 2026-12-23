import fs from 'node:fs';
import path from 'node:path';
import { ensureOrbitDir, orbitDir } from '../config.js';
import { truncate } from '../text.js';
import { INDEX, readExport, writeImport } from './chatgpt-format.js';

export { normalizeConversation, readExport } from './chatgpt-format.js';

/*
 * ChatGPT conversations, imported from a data export the person downloads from ChatGPT
 * (Settings › Data controls › Export) and chooses in Orbit. Nothing is fetched from OpenAI.
 *
 * Export format: conversations.json (in the zip, or chosen directly; newer exports may split it into
 * conversations-NNN.json). Each conversation is a tree: `mapping` holds nodes {message, parent, children}
 * and `current_node` is the branch ChatGPT shows. Orbit keeps that branch only, as plain text, in
 * ~/.orbit/imports/chatgpt/ (one file per conversation plus index.json). Only this machine reads it.
 */

export const importDir = () => path.join(orbitDir, 'imports', 'chatgpt');

export const isChatGPTFile = (f) => {
  const dir = importDir();
  return !!f && path.dirname(path.resolve(f)) === dir && path.basename(f) !== INDEX;
};

/** Import (or re-import) an export. Same conversation id → replaced; everything else kept. */
export function importChatGPT(buf) {
  const list = readExport(buf);
  ensureOrbitDir();
  return writeImport(importDir(), list);
}


/** Imported conversations for the indexer, with absolute file paths. */
export function listImported() {
  // Demo and tests without their own Orbit folder never read the real one.
  if (process.env.ORBIT_DEMO && !process.env.ORBIT_HOME) return Object.assign([], { importedAt: null });
  let d = null;
  try { d = JSON.parse(fs.readFileSync(path.join(importDir(), INDEX), 'utf8')); } catch {}
  const list = (d?.conversations || []).filter((c) => c && c.id && c.file && path.basename(c.file) === c.file)
    .map((c) => ({ ...c, file: path.join(importDir(), c.file) }));
  list.importedAt = d?.importedAt || null;
  return list;
}

/** Delete every imported conversation (Orbit's copy only; nothing at OpenAI changes). */
export function removeImports() {
  const dir = importDir();
  let n = 0;
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return { removed: 0 }; }
  for (const f of names) if (f.endsWith('.json') || f.endsWith('.tmp')) { fs.rmSync(path.join(dir, f), { force: true }); if (f !== INDEX && f.endsWith('.json')) n++; }
  try { fs.rmdirSync(dir); } catch {}
  return { removed: n };
}

function readConversation(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

export async function loadChatGPTEvents(file, { maxEvents = 3000 } = {}) {
  const c = readConversation(file);
  if (!c) return [];
  const events = [];
  let call = 0;
  for (const m of c.messages || []) {
    if (events.length >= maxEvents) break;
    const base = { seq: events.length, uuid: null, ts: m.ts || 0 };
    if (m.role === 'user' || m.role === 'assistant') events.push({ ...base, kind: m.role, text: truncate(m.text, 20000) });
    else if (m.role === 'tool_use') events.push({ ...base, kind: 'tool_use', name: m.name, id: `c${++call}`, input: truncate(m.text, 4000) });
    else if (m.role === 'tool_result') events.push({ ...base, kind: 'tool_result', forId: call ? `c${call}` : null, error: false, text: truncate(m.text, 4000) });
  }
  return events;
}

export async function loadChatGPTSearchText(file, { maxChars = 50000 } = {}) {
  const c = readConversation(file);
  return (c?.messages || []).filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({ kind: m.role === 'user' ? 'prompt' : 'reply', ts: m.ts || 0, text: m.text.slice(0, maxChars) }));
}
