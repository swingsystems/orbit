import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseMcpList, readToolkit, frontmatter } from '../server/sources/toolkit.js';
import { makeDemo } from '../server/demo.js';

describe('toolkit', () => {
  it('parses claude mcp list', () => {
    const s = parseMcpList(`Checking MCP server health…

claude.ai Gmail: https://x/mcp - ✔ Connected
claude.ai Canva: https://y - ! Needs authentication
plugin:ctx:ctx: node /a/start.mjs - ✔ Connected
tv: node /b/server.js - ⏸ Pending approval (run \`claude\` to approve)
db: npx thing - ✘ Failed to connect`);
    expect(s).toEqual({ 'claude.ai Gmail': 'connected', 'claude.ai Canva': 'auth', 'plugin:ctx:ctx': 'connected', tv: 'pending', db: 'failed' });
  });

  it('reads the demo inventory', () => {
    const d = makeDemo();
    const tk = readToolkit(d.claude, [path.join(d.home, 'Projects', 'acme-api')]);
    expect(tk.plugins.map((p) => `${p.name}:${p.enabled}`)).toEqual(['docs-helper:true', 'review-kit:true', 'release-notes:false']);
    expect(tk.plugins.find((p) => p.name === 'review-kit').counts).toMatchObject({ skills: 2, agents: 1 });
    // Skills from a disabled plugin are not available to Claude, so they are not listed.
    expect(tk.skills.map((s) => s.name).sort()).toEqual(['api-conventions', 'changelog-style', 'cite-docs', 'review-pr', 'security-pass']);
    expect(tk.mcp.map((m) => `${m.name}/${m.scope}`).sort()).toEqual(['github/user', 'postgres/user', 'search/plugin', 'staging-db/project']);
    expect(tk.connectors.map((c) => c.name)).toEqual(['Gmail', 'Google Drive', 'Notion']);
    expect(tk.hooks.map((h) => h.event).sort()).toEqual(['PostToolUse', 'Stop']);
  });

  it('never exposes env, headers, tokens, URL paths or full commands', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-tk-'));
    fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ mcpServers: {
      a: { type: 'http', url: 'https://api.example.com/mcp?token=SECRET1', headers: { Authorization: 'Bearer SECRET2' } },
      b: { command: '/usr/bin/node', args: ['--key=SECRET3', '/srv/server.js'], env: { API_KEY: 'SECRET4' } },
    } }));
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'curl -H "X: SECRET5" TOKEN=SECRET6 https://h' }] }] } }));
    const json = JSON.stringify(readToolkit(dir, []));
    for (const s of ['SECRET1', 'SECRET2', 'SECRET3', 'SECRET4', 'SECRET5', 'SECRET6', '/mcp']) expect(json).not.toContain(s);
    expect(json).toContain('api.example.com');
    expect(json).toContain('node');
  });

  it('reads skill front matter', () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-fm-')), 'SKILL.md');
    fs.writeFileSync(f, '---\nname: x\ndescription: "Does y"\nlicense: MIT\n---\nbody');
    expect(frontmatter(f)).toEqual({ name: 'x', description: 'Does y' });
    fs.writeFileSync(f, '---\nname: z\ndescription: |\n  Line one\n  line two\nlicense: MIT\n---\n');
    expect(frontmatter(f)).toEqual({ name: 'z', description: 'Line one\nline two' });
  });
});
