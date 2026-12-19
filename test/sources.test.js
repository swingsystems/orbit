import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readHistory } from '../server/sources/history.js';
import { summarizeTranscript, loadTranscriptEvents, originFromEntrypoint, decodeProjectDir } from '../server/sources/transcripts.js';
import { readDesktopSessions } from '../server/sources/desktop.js';
import { readLive } from '../server/sources/live.js';
import { cleanPrompt } from '../server/text.js';
import { cleanEnv } from '../server/pty.js';
import { Auth } from '../server/auth.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-test-'));
const claude = path.join(tmp, '.claude');
const w = (p, lines) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n')); };

beforeAll(() => {
  w(path.join(claude, 'history.jsonl'), [
    { display: '/clear', timestamp: 1000, project: '/work/a', sessionId: 's1' },
    { display: 'fix the login bug', timestamp: 2000, project: '/work/a', sessionId: 's1' },
    { display: 'old prompt without id', timestamp: 3000, project: '/work/b' },
    { display: 'same old session', timestamp: 3000 + 60_000, project: '/work/b' },
    { display: 'new old session', timestamp: 3000 + 3 * 3600_000, project: '/work/b' },
    '{"display":"torn line',
  ]);
  w(path.join(claude, 'projects', '-work-a', 's1.jsonl'), [
    { type: 'ai-title', aiTitle: 'Login bug', sessionId: 's1' },
    { type: 'api-request-blob', message: 'x'.repeat(1000) },
    { type: 'user', cwd: '/work/a', sessionId: 's1', entrypoint: 'claude-vscode', timestamp: '2026-01-01T00:00:00Z', message: { role: 'user', content: 'fix the login bug' } },
    { type: 'assistant', cwd: '/work/a', timestamp: '2026-01-01T00:01:00Z', message: { model: 'claude-opus-5-5', usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 5 }, content: [{ type: 'text', text: 'Done' }, { type: 'tool_use', name: 'Edit', input: { file_path: '/work/a/login.js' } }] } },
    { type: 'cost-state', totalCostUSD: 1.25, totalLinesAdded: 3, totalLinesRemoved: 1 },
    '{"type":"user","partial',
  ]);
});

describe('history', () => {
  it('groups by sessionId, splits id-less rows by 1h gaps, skips torn lines and slash noise', async () => {
    const h = await readHistory(claude);
    expect(h.get('s1').prompts).toBe(2);
    expect(h.get('s1').cwd).toBe('/work/a');
    const b = [...h.values()].filter((s) => s.cwd === '/work/b');
    expect(b.map((s) => s.prompts)).toEqual([2, 1]);
  });
});

describe('transcripts', () => {
  it('summarizes titles, usage, cost, files and origin', async () => {
    const s = await summarizeTranscript(path.join(claude, 'projects', '-work-a', 's1.jsonl'));
    expect(s.aiTitle).toBe('Login bug');
    expect(s.cwd).toBe('/work/a');
    expect(s.tokens).toEqual({ input: 10, output: 20, cacheRead: 5, cacheWrite: 0 });
    expect(s.costUSD).toBe(1.25);
    expect(s.filesTouched).toEqual(['/work/a/login.js']);
    expect(originFromEntrypoint(s.entrypoint)).toBe('ide');
  });
  it('builds viewer events', async () => {
    const ev = await loadTranscriptEvents(path.join(claude, 'projects', '-work-a', 's1.jsonl'));
    expect(ev.map((e) => e.kind)).toEqual(['user', 'assistant', 'tool_use']);
  });
  it('decodes encoded dirs best-effort incl. Windows', () => {
    expect(decodeProjectDir('-Users-me-x')).toBe('/Users/me/x');
    expect(decodeProjectDir('C--Users-me-x')).toBe('C:\\Users\\me\\x');
  });
});

describe('desktop + live', () => {
  it('reads Desktop app sessions and their transcripts, exposing only safe fields', () => {
    const base = path.join(tmp, 'Claude', 'local-agent-mode-sessions', 'acct', 'org');
    w(path.join(base, 'local_abc.json'), [{ sessionId: 'local_abc', cliSessionId: 'c1', title: 'T', userSelectedFolders: ['/work/a'], createdAt: 5, lastActivityAt: 9, systemPrompt: 'SECRET', emailAddress: 'x@y' }]);
    w(path.join(base, 'local_abc', '.claude', 'projects', 'enc', 'c1.jsonl'), [{ type: 'user' }]);
    const [d] = readDesktopSessions(path.join(tmp, 'Claude'));
    expect(d).toMatchObject({ id: 'local_abc', title: 'T', cwd: '/work/a', lastActiveAt: 9 });
    expect(d.transcript).toMatch(/c1\.jsonl$/);
    expect(JSON.stringify(d)).not.toMatch(/SECRET|x@y/);
  });
  it('ignores live files whose pid is dead', () => {
    w(path.join(claude, 'sessions', '1.json'), [{ pid: process.pid, sessionId: 'alive', status: 'busy' }]);
    w(path.join(claude, 'sessions', '2.json'), [{ pid: 2 ** 22 + 7, sessionId: 'dead' }]);
    const l = readLive(claude);
    expect(l.has('alive')).toBe(true);
    expect(l.has('dead')).toBe(false);
  });
});

describe('safety', () => {
  it('cleanPrompt drops reminders and keeps command names', () => {
    expect(cleanPrompt('<system-reminder>x</system-reminder>')).toBeNull();
    expect(cleanPrompt('<command-name>/review</command-name><command-args>pr 3</command-args>')).toBe('/review pr 3');
  });
  it('cleanEnv gives launched claude the real config dir in demo mode', () => {
    expect(cleanEnv({ CLAUDE_CONFIG_DIR: '/demo/.claude', ORBIT_USER_CLAUDE_CONFIG_DIR: '/real' }).CLAUDE_CONFIG_DIR).toBe('/real');
    const e = cleanEnv({ CLAUDE_CONFIG_DIR: '/demo/.claude', ORBIT_USER_CLAUDE_CONFIG_DIR: '', ORBIT_HOME: '/demo/.orbit' });
    expect(e.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(e.ORBIT_HOME).toBeUndefined();
  });

  it('cleanEnv strips parent Claude session markers but keeps user config', () => {
    const e = cleanEnv({ CLAUDE_CODE_CHILD_SESSION: '1', CLAUDECODE: '1', CLAUDE_CODE_MESSAGING_TOKEN: 't', CLAUDE_CONFIG_DIR: '/c', ANTHROPIC_API_KEY: 'k', PATH: '/bin' });
    expect(Object.keys(e).sort()).toEqual(['ANTHROPIC_API_KEY', 'CLAUDE_CONFIG_DIR', 'PATH']);
  });
  it('auth tokens are one-time and hosts/origins are pinned', () => {
    const a = new Auth(); a.setPort(5555);
    const t = a.bootToken;
    const sid = a.exchange(t);
    expect(sid).toBeTruthy();
    expect(a.exchange(t)).toBeNull();
    expect(a.valid({ [a.cookieName]: sid })).toBe(true);
    expect(a.valid({ orbit_sid_1: sid })).toBe(false); // another port's cookie name
    expect(a.allowedHost('127.0.0.1:5555')).toBe(true);
    expect(a.allowedHost('evil.com:5555')).toBe(false);
    expect(a.allowedOrigin('null')).toBe(false);
    expect(a.allowedOrigin('https://evil.com')).toBe(false);
  });
});
