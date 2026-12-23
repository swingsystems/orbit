import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { summarizeCodex, loadCodexEvents, cleanCodexPrompt, unwrapShell, listCodexFiles, readCodexTitles, readCodexProjectNames, isCodexFile, zstdAvailable } from '../server/sources/codex.js';
import { normalizeConversation, readExport, writeImport, readIndexIn } from '../server/sources/chatgpt-format.js';
import { zipEntries } from '../server/zip.js';
import { capabilitiesOf, providerOf } from '../server/providers.js';
import { extractEvidence, labelOutcome } from '../server/evidence.js';
import { continuation } from '../server/continuation.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-p5-'));
const jl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const T = (m) => new Date(Date.UTC(2026, 11, 20, 10, m)).toISOString();

function rollout({ id = '019b0000-0000-7000-8000-000000000001', cwd = '/work/app', helper = false, legacy = false } = {}) {
  const rows = [
    { timestamp: T(0), type: 'session_meta', payload: { id, cwd, originator: 'Codex Desktop', cli_version: '0.160.1', thread_source: helper ? 'subagent' : 'user' } },
    { timestamp: T(0), type: 'turn_context', payload: { model: 'gpt-5.5' } },
    // The model-facing copy of the prompt, with Codex's injected context: must not count as a second prompt.
    { timestamp: T(1), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>\n<cwd>/work/app</cwd>\n</environment_context>' }, { type: 'input_text', text: 'Fix the failing date test' }] } },
    { timestamp: T(1), type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Looking.' }] } },
  ];
  if (!legacy) rows.push(
    { timestamp: T(1), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: '<in-app-browser-context source="x">page</in-app-browser-context>\nFix the failing date test' }] } } },
    { timestamp: T(2), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', id: 'c1', command: ['/bin/zsh', '-lc', 'npm test'], exit_code: 1, status: 'failed', aggregated_output: 'Tests: 1 failed, 9 passed' } } },
    { timestamp: T(3), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'FileChange', id: 'f1', status: 'completed', changes: { '/work/app/src/date.ts': { type: 'update' } } } } },
    { timestamp: T(4), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', id: 'c2', command: ['/bin/zsh', '-lc', 'npm test'], exit_code: 0, status: 'completed', aggregated_output: 'Tests: 10 passed' } } },
    { timestamp: T(5), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'a1', content: [{ type: 'Text', text: 'Fixed. All tests pass.' }] } } },
  );
  rows.push({ timestamp: T(5), type: 'token_usage_record', payload: { usage: { input_tokens: 1000, cached_input_tokens: 600, cache_write_input_tokens: 0, output_tokens: 50 } } });
  return jl(rows);
}

describe('Codex adapter', () => {
  it('summarises a rollout like a Claude Code transcript', async () => {
    const dir = tmp();
    const f = path.join(dir, 'rollout-2026-12-20T10-00-00-019b0000-0000-7000-8000-000000000001.jsonl');
    fs.writeFileSync(f, rollout());
    const s = await summarizeCodex(f);
    expect(s.id).toBe('019b0000-0000-7000-8000-000000000001');
    expect(s.cwd).toBe('/work/app');
    expect(s.model).toBe('gpt-5.5');
    expect(s.userTurns).toBe(1); // the model-facing copy is not a second prompt
    expect(s.firstPrompt).toBe('Fix the failing date test');
    expect(s.filesTouched).toEqual(['/work/app/src/date.ts']);
    // OpenAI counts cached input inside input_tokens: Orbit splits it out.
    expect(s.tokens).toEqual({ input: 400, output: 50, cacheRead: 600, cacheWrite: 0 });
    expect(s.usage[0].slice(2)).toEqual([450, 600]);
    expect(s.subagent).toBe(false);
  });

  it('flags helper threads and falls back to messages in older rollouts', async () => {
    const dir = tmp();
    const a = path.join(dir, 'rollout-a-019b0000-0000-7000-8000-00000000000a.jsonl');
    fs.writeFileSync(a, rollout({ helper: true }));
    expect((await summarizeCodex(a)).subagent).toBe(true);
    const b = path.join(dir, 'rollout-b-019b0000-0000-7000-8000-00000000000b.jsonl');
    fs.writeFileSync(b, rollout({ legacy: true }));
    const s = await summarizeCodex(b);
    expect(s.userTurns).toBe(1);
    expect(s.firstPrompt).toBe('Fix the failing date test');
    expect((await loadCodexEvents(b)).map((e) => e.kind)).toEqual(['user', 'assistant']);
  });

  it.skipIf(!zstdAvailable)('reads zstd-compressed rollouts', async () => {
    const dir = tmp();
    const f = path.join(dir, 'rollout-z-019b0000-0000-7000-8000-00000000000c.jsonl.zst');
    fs.writeFileSync(f, zlib.zstdCompressSync(Buffer.from(rollout())));
    expect((await summarizeCodex(f)).userTurns).toBe(1);
    expect(isCodexFile(f)).toBe(true);
  });

  it('turns commands into tool calls with real exit codes, so evidence labels work', async () => {
    const dir = tmp();
    const f = path.join(dir, 'rollout-e-019b0000-0000-7000-8000-00000000000d.jsonl');
    fs.writeFileSync(f, rollout());
    const ev = await loadCodexEvents(f);
    const failed = ev.find((e) => e.kind === 'tool_result' && e.error);
    expect(failed.text).toMatch(/^Exit code 1\n/);
    const e = extractEvidence(ev);
    expect(e.commands.map((c) => [c.cmd, c.ok])).toEqual([['npm test', false], ['npm test', true]]);
    expect(e.writes.map((w) => w.file)).toEqual(['/work/app/src/date.ts']);
    expect(labelOutcome('All tests pass.', e).label).toBe('verified');
  });

  it('lists files, titles and project names', () => {
    const dir = tmp();
    const day = path.join(dir, 'sessions', '2026', '12', '20');
    fs.mkdirSync(day, { recursive: true });
    fs.mkdirSync(path.join(dir, 'archived_sessions'), { recursive: true });
    fs.writeFileSync(path.join(day, 'rollout-x.jsonl'), '');
    fs.writeFileSync(path.join(dir, 'archived_sessions', 'rollout-y.jsonl'), '');
    fs.writeFileSync(path.join(day, 'notes.txt'), '');
    expect(listCodexFiles(dir).files.map((x) => x.archived).sort()).toEqual([false, true]);
    fs.writeFileSync(path.join(dir, 'session_index.jsonl'), jl([{ id: 'a', thread_name: 'Old' }, { id: 'a', thread_name: 'New' }]) + 'not json\n');
    expect(readCodexTitles(dir).get('a')).toBe('New');
    const inside = path.join(dir, '.chatgpt-projects', 'g-p-1');
    fs.writeFileSync(path.join(dir, '.codex-global-state.json'), JSON.stringify({ 'local-projects': {
      a: { name: 'Legal things', rootPaths: [inside] }, b: { name: 'Renamed', rootPaths: ['/Users/x/Projects/app'] } } }));
    const names = readCodexProjectNames(dir);
    expect(names.get(inside)).toBe('Legal things');
    expect(names.has('/Users/x/Projects/app')).toBe(false); // your own folders keep their names
  });

  it('keeps only what the person typed and shows the command, not the shell wrapper', () => {
    expect(cleanCodexPrompt('<recommended_plugins>\nx\n</recommended_plugins>\nHello')).toBe('Hello');
    expect(cleanCodexPrompt('<environment_context><cwd>/a</cwd></environment_context>')).toBe('');
    expect(cleanCodexPrompt('Use <b>bold</b> here')).toBe('Use <b>bold</b> here'); // HTML you typed stays
    expect(cleanCodexPrompt('<image name=[Image #1] path="/a.png">\n</image>\nWhat is this?')).toBe('What is this?');
    expect(unwrapShell(['/bin/zsh', '-lc', 'npm test'])).toBe('npm test');
    expect(unwrapShell(['/bin/bash', '-c', '"echo \\"hi\\""'])).toBe('echo "hi"');
    expect(unwrapShell(['git', 'status'])).toBe('git status');
  });
});

/** A tiny zip writer for tests (stored or deflated entries). */
function makeZip(entries, { deflate = true } = {}) {
  const locals = [], centrals = [];
  let off = 0;
  for (const [name, text] of entries) {
    const raw = Buffer.from(text), data = deflate ? zlib.deflateRawSync(raw) : raw, n = Buffer.from(name);
    const crc = zlib.crc32(raw);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(deflate ? 8 : 0, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(deflate ? 8 : 0, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, n, data); centrals.push(ch, n); off += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

function conversation(id = 'conv-000001') {
  return {
    id, conversation_id: id, title: 'Locks', create_time: 1797000000, update_time: 1797000300, current_node: 'a2', default_model_slug: 'gpt-5',
    mapping: {
      root: { id: 'root', message: null, parent: null, children: ['sys'] },
      sys: { id: 'sys', parent: 'root', children: ['u1', 'old'], message: { author: { role: 'system' }, content: { content_type: 'text', parts: ['hidden'] }, metadata: { is_visually_hidden_from_conversation: true } } },
      old: { id: 'old', parent: 'sys', children: [], message: { author: { role: 'user' }, create_time: 1797000000, content: { content_type: 'text', parts: ['abandoned wording'] } } },
      u1: { id: 'u1', parent: 'sys', children: ['th'], message: { author: { role: 'user' }, create_time: 1797000060, content: { content_type: 'multimodal_text', parts: ['When to use SKIP LOCKED?', { content_type: 'image_asset_pointer' }] } } },
      th: { id: 'th', parent: 'u1', children: ['call'], message: { author: { role: 'assistant' }, content: { content_type: 'thoughts', thoughts: [] } } },
      call: { id: 'call', parent: 'th', children: ['out'], message: { author: { role: 'assistant' }, recipient: 'python', content: { content_type: 'code', text: 'print(1)' } } },
      out: { id: 'out', parent: 'call', children: ['a2'], message: { author: { role: 'tool', name: 'python' }, content: { content_type: 'execution_output', text: '1' } } },
      a2: { id: 'a2', parent: 'out', children: [], message: { author: { role: 'assistant' }, create_time: 1797000120, content: { content_type: 'text', parts: ['When each job is a row.'] }, metadata: { model_slug: 'gpt-5.1' } } },
    },
  };
}

describe('ChatGPT import', () => {
  it('keeps the branch ChatGPT shows, without hidden or thinking messages', () => {
    const c = normalizeConversation(conversation());
    expect(c.messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'When to use SKIP LOCKED?\n[image]'], ['tool_use', 'print(1)'], ['tool_result', '1'], ['assistant', 'When each job is a row.'],
    ]);
    expect(c.model).toBe('gpt-5.1');
    expect(c.prompts).toBe(1);
    expect(c.createdAt).toBe(1797000000000);
  });

  it('reads a zip export or a bare conversations.json, and refuses anything else', () => {
    const json = JSON.stringify([conversation()]);
    expect(readExport(makeZip([['export/conversations.json', json], ['chat.html', '<html>']]))).toHaveLength(1);
    expect(readExport(makeZip([['conversations.json', json]], { deflate: false }))).toHaveLength(1);
    expect(readExport(Buffer.from(json))).toHaveLength(1);
    expect(() => readExport(makeZip([['chat.html', '<html>']]))).toThrow(/No conversations.json/);
    expect(() => readExport(Buffer.from('{"hello":1}'))).toThrow(/not a ChatGPT export/);
    expect(() => readExport(Buffer.from('nope'))).toThrow(/not valid JSON/);
  });

  it('zip reader refuses zip64 and damaged archives', () => {
    const z = makeZip([['conversations.json', '[]']]);
    const bad = Buffer.from(z); bad.writeUInt32LE(0xffffffff, bad.length - 6);
    expect(() => zipEntries(bad)).toThrow(/too large/);
    expect(() => zipEntries(Buffer.from('PK\x03\x04 nothing'))).toThrow(/not a readable zip/);
  });

  it('re-importing updates the same conversations and keeps the rest; files are private', () => {
    const dir = path.join(tmp(), 'chatgpt');
    expect(writeImport(dir, [conversation('conv-000001'), conversation('conv-000002')])).toMatchObject({ added: 2, updated: 0 });
    expect(writeImport(dir, [conversation('conv-000002'), { title: 'empty', mapping: {} }])).toMatchObject({ added: 0, updated: 1, skippedEmpty: 1, total: 2 });
    expect(readIndexIn(dir).map((c) => c.id).sort()).toEqual(['conv-000001', 'conv-000002']);
    if (process.platform !== 'win32') expect(fs.statSync(path.join(dir, 'conv-000001.json')).mode & 0o777).toBe(0o600);
    // Ids that are not plain become a hash: no path tricks.
    writeImport(dir, [conversation('../../evil')]);
    expect(fs.readdirSync(path.dirname(dir))).toEqual(['chatgpt']);
  });
});

describe('Capabilities across providers', () => {
  it('offers no action a tool does not support', () => {
    for (const origin of ['codex', 'chatgpt']) {
      const c = capabilitiesOf({ origin, transcript: '/x', resumable: true, tokens: {} });
      expect(providerOf({ origin })).toBe(origin);
      expect(c).toMatchObject({ resume: false, reply: 'none', live: false, versions: false, conversation: true, summarize: 'on-request' });
    }
    expect(capabilitiesOf({ origin: 'chatgpt', transcript: '/x', tokens: {} }).usage).toBe('none');
    expect(capabilitiesOf({ origin: 'cli', transcript: '/x', resumable: true }).summarize).toBe('auto');
  });

  it('continue: never offers to resume a Codex session; names it in the brief; portable brief names the folder', () => {
    const now = Date.UTC(2026, 11, 22);
    const project = { name: 'app', cwd: '/work/app', exists: true };
    const claude = { key: 'c1', origin: 'cli', transcript: '/t', resumable: true, cwdExists: true, lastActiveAt: now - 3 * 864e5, displayTitle: 'Claude work', prompts: 3 };
    const codex = { key: 'x1', origin: 'codex', transcript: '/r', resumable: false, cwdExists: true, lastActiveAt: now - 864e5, displayTitle: 'Codex work', lastPrompt: 'Fix the date test', filesTouched: ['/work/app/src/date.ts'] };
    const r = continuation({ project, sessions: [codex, claude], now });
    const resume = r.options.find((o) => o.id === 'resume');
    expect(resume.sessionKey).toBe('c1');
    expect(r.brief).toMatch(/last session \d{4}-\d\d-\d\d in Codex, “Codex work”/);
    expect(r.brief).not.toMatch(/Project folder/);
    expect(r.portable).toMatch(/^Continue work in this project: app\.\nProject folder: \/work\/app\n/);
    expect(r.portable).toMatch(/src\/date\.ts/);
    // A Claude-only project reads exactly as before.
    expect(continuation({ project, sessions: [claude], now }).brief).not.toMatch(/ in (Codex|ChatGPT)/);
  });
});
