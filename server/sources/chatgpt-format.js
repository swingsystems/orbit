import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isZip, zipEntries } from '../zip.js';

/*
 * ChatGPT export format → Orbit's plain conversation files. No dependency on Orbit's config, so the
 * demo can build an import in its own folder. See chatgpt.js for where imports live and how they are read.
 */
export const INDEX = 'index.json';
const safeId = (id) => (/^[\w-]{6,80}$/.test(String(id || '')) ? String(id) : crypto.createHash('sha1').update(String(id || Math.random())).digest('hex').slice(0, 24));
const sec = (t) => (typeof t === 'number' && t > 0 ? Math.round(t * 1000) : 0);

/** Pull the conversations array(s) out of what the person chose: a zip export or a JSON file. */
export function readExport(buf) {
  if (isZip(buf)) {
    const entries = zipEntries(buf).filter((e) => /(^|\/)conversations(-\d+)?\.json$/i.test(e.name));
    if (!entries.length) throw new Error('No conversations.json in this zip. Choose the export zip ChatGPT emailed you, or the conversations.json inside it.');
    return entries.flatMap((e) => asList(parseJSON(e.read())));
  }
  return asList(parseJSON(buf));
}
function parseJSON(buf) {
  try { return JSON.parse(buf.toString('utf8')); } catch { throw new Error('This is not a ChatGPT export: the file is not valid JSON.'); }
}
function asList(d) {
  const list = Array.isArray(d) ? d : Array.isArray(d?.conversations) ? d.conversations : null;
  if (!list || (list.length && !list.some((c) => c && typeof c === 'object' && c.mapping))) throw new Error('This is not a ChatGPT export: no conversations found.');
  return list;
}

function partsText(content) {
  if (!content) return '';
  if (typeof content.text === 'string') return content.text;
  if (typeof content.result === 'string') return content.result;
  if (!Array.isArray(content.parts)) return '';
  return content.parts.map((p) => (typeof p === 'string' ? p : p && typeof p === 'object' ? (typeof p.text === 'string' ? p.text : /image/.test(p.content_type || '') ? '[image]' : '') : '')).filter(Boolean).join('\n');
}

/** One conversation → Orbit's plain record (the visible branch only). */
export function normalizeConversation(c) {
  const map = c.mapping || {};
  let node = c.current_node && map[c.current_node] ? c.current_node : null;
  if (!node) {
    // No current node: take the newest leaf.
    let best = 0;
    for (const [id, n] of Object.entries(map)) if (!(n.children || []).length && (n.message?.create_time || 0) >= best) { best = n.message?.create_time || 0; node = id; }
  }
  const chain = [];
  const seen = new Set();
  while (node && map[node] && !seen.has(node)) { seen.add(node); chain.push(map[node]); node = map[node].parent; }
  chain.reverse();
  const messages = [];
  let model = c.default_model_slug || null;
  for (const n of chain) {
    const m = n.message;
    if (!m || !m.author) continue;
    const meta = m.metadata || {};
    if (meta.is_visually_hidden_from_conversation) continue;
    const ct = m.content?.content_type || '';
    if (/^(thoughts|reasoning_recap|user_editable_context|model_editable_context)$/.test(ct)) continue;
    const role = m.author.role;
    const text = partsText(m.content).trim();
    if (!text) continue;
    const ts = sec(m.create_time);
    if (role === 'user') messages.push({ role: 'user', ts, text });
    else if (role === 'assistant') {
      if (meta.model_slug) model = meta.model_slug;
      if (m.recipient && m.recipient !== 'all') messages.push({ role: 'tool_use', ts, name: m.recipient, text });
      else messages.push({ role: 'assistant', ts, text });
    } else if (role === 'tool') messages.push({ role: 'tool_result', ts, name: m.author.name || 'tool', text });
  }
  const users = messages.filter((m) => m.role === 'user');
  const createdAt = sec(c.create_time) || messages[0]?.ts || 0;
  const updatedAt = sec(c.update_time) || messages.at(-1)?.ts || createdAt;
  return {
    id: safeId(c.conversation_id || c.id), title: String(c.title || '').trim() || null, createdAt, updatedAt, model,
    archived: !!c.is_archived, messages,
    prompts: users.length, firstPrompt: users[0]?.text.slice(0, 2000) || null, lastPrompt: users.at(-1)?.text.slice(0, 2000) || null,
    hours: [...new Set(users.map((m) => Math.floor(m.ts / 3600000)).filter(Boolean))],
  };
}

/** Write conversations into `dir` (created 0700, files 0600). Same id → replaced; others kept. */
export function writeImport(dir, list) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const index = new Map(readIndexIn(dir).map((c) => [c.id, c]));
  let added = 0, updated = 0, empty = 0;
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const c = normalizeConversation(raw);
    if (!c.messages.length) { empty++; continue; }
    const file = path.join(dir, `${c.id}.json`);
    const body = JSON.stringify({ v: 1, ...c, hours: undefined });
    fs.writeFileSync(file, body, { mode: 0o600 });
    if (index.has(c.id)) updated++; else added++;
    const { messages, ...meta } = c;
    index.set(c.id, { ...meta, file: path.basename(file), bytes: Buffer.byteLength(body) });
  }
  const importedAt = Date.now();
  const tmp = path.join(dir, `${INDEX}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify({ v: 1, importedAt, conversations: [...index.values()] }), { mode: 0o600 });
  fs.renameSync(tmp, path.join(dir, INDEX));
  return { added, updated, skippedEmpty: empty, total: index.size, importedAt };
}

export function readIndexIn(dir) {
  try { const d = JSON.parse(fs.readFileSync(path.join(dir, INDEX), 'utf8')); return Array.isArray(d.conversations) ? d.conversations : []; } catch { return []; }
}
