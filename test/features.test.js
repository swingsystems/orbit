import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildHandoff, handoffFileName, saveHandoff } from '../server/export.js';
import { readJobs, readTimeline } from '../server/sources/jobs.js';
import { readMemory, memoryMeta } from '../server/sources/memory.js';
import { sshArgs, sq, HOST } from '../server/remote.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-feat-'));
const w = (p, d) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, d); };

const s = {
  id: '11111111-2222-4333-8444-555555555555', key: 'k', displayTitle: 'Fix the webhook retries', cwd: '/work/pay', gitBranch: 'main',
  model: 'claude-opus-5-5', prompts: 3, costUSD: 1.234, lastActiveAt: Date.UTC(2026, 11, 1), filesTouched: ['/work/pay/src/a.ts', '/elsewhere/b.ts'],
  promptLog: [{ ts: 1, text: 'fix the webhook retries' }, { ts: 2, text: 'run the tests' }],
};

describe('handoff export', () => {
  it('builds a note from the summary, files, prompts and last reply', () => {
    const md = buildHandoff(s, {
      events: [{ kind: 'user', text: 'x' }, { kind: 'assistant', text: 'All green.\nNext: deploy.' }],
      summary: { summary: 'Retries now back off.', done: ['Added backoff'], decisions: ['Keep Redis'], open: ['Deploy'], stale: false },
    });
    expect(md).toMatch(/^# Session handoff: Fix the webhook retries/);
    expect(md).toContain('claude --resume 11111111-2222-4333-8444-555555555555');
    expect(md).toContain('## Still open\n\n- Deploy');
    expect(md).toContain('- `src/a.ts`');
    expect(md).toContain('- `/elsewhere/b.ts`');
    expect(md).toContain('> All green.\n> Next: deploy.');
  });
  it('works without a summary or transcript', () => {
    const md = buildHandoff({ ...s, filesTouched: [] });
    expect(md).toContain('Started with: “fix the webhook retries”');
  });
  it('saves next to the project without overwriting', () => {
    const name = handoffFileName(s, Date.UTC(2026, 11, 2));
    expect(name).toBe('SESSION-HANDOFF-2026-12-02-fix-the-webhook-retries.md');
    const a = saveHandoff(tmp, name, 'one');
    const b = saveHandoff(tmp, name, 'two');
    expect(path.basename(b)).toBe('SESSION-HANDOFF-2026-12-02-fix-the-webhook-retries-2.md');
    expect(fs.readFileSync(a, 'utf8')).toBe('one');
  });
});

describe('background jobs', () => {
  const claude = path.join(tmp, 'claude');
  w(path.join(claude, 'jobs', 'abcd1234', 'state.json'), JSON.stringify({
    state: 'blocked', needs: 'type /clear', intent: 'check the n8n flows', name: 'n8n check', tokens: 1200,
    sessionId: 'sess-1', cwd: '/work', createdAt: '2026-07-06T06:00:00Z', updatedAt: '2026-07-06T06:10:00Z',
    providerEnv: { ANTHROPIC_API_KEY: 'sk-ant-SECRET' }, respawnFlags: ['--mcp-config', '/secret/path.json'],
    sessionPermissionRules: { allow: ['Read(/private/**)'] },
  }));
  w(path.join(claude, 'jobs', 'abcd1234', 'timeline.jsonl'), [
    JSON.stringify({ at: '2026-07-06T06:01:00Z', state: 'working', detail: 'reading', text: '' }), '{torn',
    JSON.stringify({ at: '2026-07-06T06:09:00Z', state: 'blocked', detail: 'needs you', text: 'out' }),
  ].join('\n'));
  w(path.join(claude, 'jobs', 'pins.json'), '[]');

  it('reads display fields and never secrets', () => {
    const [j] = readJobs(claude, { timeline: true });
    expect(j).toMatchObject({ id: 'abcd1234', name: 'n8n check', state: 'blocked', needs: 'type /clear', tokens: 1200 });
    expect(j.timeline).toHaveLength(2);
    const dump = JSON.stringify(j);
    expect(dump).not.toContain('SECRET');
    expect(dump).not.toContain('/secret/path');
    expect(dump).not.toContain('private');
  });
  it('tails the timeline', () => {
    expect(readTimeline(path.join(claude, 'jobs', 'abcd1234', 'timeline.jsonl'), 1)[0].state).toBe('blocked');
  });
});

describe('memory', () => {
  const claude = path.join(tmp, 'claude2');
  const proj = path.join(tmp, 'Projects', 'my app');
  const enc = proj.replace(/[^A-Za-z0-9]/g, '-');
  w(path.join(claude, 'CLAUDE.md'), '# Global rules');
  w(path.join(claude, 'projects', enc, 'memory', 'MEMORY.md'), '- [Style](style.md)');
  w(path.join(claude, 'projects', enc, 'memory', 'style.md'), '---\nname: style\ndescription: Keep answers short\nmetadata:\n  type: feedback\n---\n\nBe brief.');
  w(path.join(proj, 'CLAUDE.md'), '# Project rules');

  it('parses front matter including nested type', () => {
    const m = memoryMeta('---\nname: a\ndescription: "b"\nmetadata:\n  type: user\n---\nbody');
    expect(m).toMatchObject({ name: 'a', description: 'b', type: 'user', body: 'body' });
  });
  it('groups notes and CLAUDE.md files by folder, using real folder names', () => {
    const { groups, files } = readMemory([claude], [proj]);
    const g = groups.find((x) => x.cwd === proj);
    expect(g.notes.map((n) => n.name)).toEqual(['style']);
    expect(g.notes[0].type).toBe('feedback');
    expect(g.index.file).toBe('MEMORY.md');
    expect(g.instructions.map((f) => f.file)).toEqual(['CLAUDE.md']);
    expect(groups[0].cwd).toBe(null); // global first
    expect(files.every((f) => /^[0-9a-f]{16}$/.test(f.id))).toBe(true);
  });
});

describe('remote machines', () => {
  it('refuses hosts that would be read as ssh options', () => {
    expect(HOST.test('-oProxyCommand=evil')).toBe(false);
    expect(HOST.test('me@devbox.local')).toBe(true);
    expect(() => sshArgs('-oProxyCommand=x', 'orbit export')).toThrow();
    const a = sshArgs('devbox', 'orbit export');
    expect(a.indexOf('--')).toBe(a.indexOf('devbox') - 1);
    expect(a).toContain('BatchMode=yes');
  });
  it('quotes folders for the remote shell', () => {
    expect(sq("/home/me/it's $HOME")).toBe(`'/home/me/it'\\''s $HOME'`);
  });
});

describe('reply box', () => {
  it('turns terminal output into plain text', async () => {
    const { stripAnsi } = await import('../server/pty.js');
    expect(stripAnsi('\x1b[1mDo you want to proceed?\x1b[22m\r\n\x1b[36m❯ 1. Yes\x1b[39m\r\n  2. No\r\n')).toBe('Do you want to proceed?\n❯ 1. Yes\n  2. No\n');
  });
  it('reads a permission question and its choices from the end of the screen', async () => {
    const { readChoices } = await import('../web/src/choices.ts');
    const screen = 'old output\n\nBash command\n  rm -rf build\n\nDo you want to proceed?\n❯ 1. Yes\n  2. Yes, and don\'t ask again for rm commands\n  3. No, and tell Claude what to do differently (esc)\n';
    const r = readChoices(screen);
    expect(r.question).toBe('Do you want to proceed?');
    expect(r.choices.map((c) => c.key)).toEqual(['1', '2', '3']);
    expect(r.choices[2].label).toBe('No, and tell Claude what to do differently');
    expect(readChoices('Do you want to proceed?\n❯ 1. Yes\n  2. No\n' + 'x'.repeat(1200))).toBe(null);
    expect(readChoices('All done. Tests pass.\n> ')).toBe(null);
  });
});
