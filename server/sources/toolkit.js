import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { profileFile } from './account.js';
import { which, spawnSpec, cleanEnv } from '../pty.js';

/*
 * Inventory of what Claude Code can use: plugins, skills, MCP servers, claude.ai connectors and hooks.
 * Read-only. Only display fields leave this module: names, descriptions, scopes, a server's host or
 * program name. Never env values, headers, args, tokens or full commands.
 */

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const list = (p) => { try { return fs.readdirSync(p); } catch { return []; } };

/** name/description from a SKILL.md or agent/command front matter. */
export function frontmatter(file) {
  let txt = '';
  try { const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(8192); const n = fs.readSync(fd, b, 0, 8192, 0); fs.closeSync(fd); txt = b.subarray(0, n).toString('utf8'); } catch { return {}; }
  const m = txt.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const out = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^(name|description):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    if (/^[|>][-+]?$/.test(v)) {
      // YAML block scalar: the value is the following indented lines.
      const body = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === '')) body.push(lines[++i].trim());
      v = body.join(v.startsWith('|') ? '\n' : ' ').trim();
    }
    out[kv[1]] = v.replace(/^["']|["']$/g, '').trim();
  }
  return out;
}

/** Skills directly under `dir` (dir/<skill>/SKILL.md). */
function skillsIn(dir, source, extra = {}) {
  const out = [];
  for (const n of list(dir)) {
    const f = path.join(dir, n, 'SKILL.md');
    if (!fs.existsSync(f)) continue;
    const fm = frontmatter(f);
    out.push({ name: fm.name || n, description: (fm.description || '').slice(0, 600), source, ...extra });
  }
  return out;
}

/** "Where" a server points, without secrets: URL host, or the program's base name. */
function target(cfg) {
  if (!cfg || typeof cfg !== 'object') return null;
  if (cfg.url) { try { return new URL(cfg.url).host; } catch { return 'remote'; } }
  if (cfg.command) {
    const prog = path.basename(String(cfg.command));
    const first = Array.isArray(cfg.args) ? cfg.args.find((a) => typeof a === 'string' && !a.startsWith('-')) : null;
    return first && /^(npx|uvx|node|python3?|bunx?|deno|docker)$/.test(prog) ? `${prog} ${path.basename(first).slice(0, 60)}` : prog;
  }
  return null;
}
const transport = (cfg) => cfg?.type || (cfg?.url ? 'http' : 'stdio');

function serversFrom(obj, scope, extra = {}) {
  return Object.entries(obj || {}).map(([name, cfg]) => ({ name, scope, transport: transport(cfg), target: target(cfg), ...extra }));
}

function hookList(hooks, source, extra = {}) {
  const out = [];
  for (const [event, groups] of Object.entries(hooks || {})) {
    for (const g of Array.isArray(groups) ? groups : []) {
      for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
        // Program and script names only (commands can embed tokens).
        const cmd = String(h.command || h.type || '');
        const parts = cmd.split(/\s+/).filter((t) => t && !t.startsWith('-') && !t.includes('=')).slice(0, 2).map((t) => path.basename(t.replace(/["']/g, '')));
        out.push({ event, matcher: g.matcher || null, run: parts.join(' ').slice(0, 80) || h.type || 'hook', source, ...extra });
      }
    }
  }
  return out;
}

function readPlugins(claudeDir, settings) {
  const inst = readJson(path.join(claudeDir, 'plugins', 'installed_plugins.json'));
  const enabled = settings?.enabledPlugins || {};
  const plugins = [], skills = [], mcp = [], hooks = [];
  for (const [id, installs] of Object.entries(inst?.plugins || {})) {
    const i = (Array.isArray(installs) ? installs : [installs]).filter(Boolean).at(-1);
    if (!i) continue;
    const [name, marketplace] = id.split('@');
    const dir = i.installPath;
    const meta = readJson(path.join(dir, '.claude-plugin', 'plugin.json')) || {};
    const pSkills = skillsIn(path.join(dir, 'skills'), 'plugin', { plugin: name });
    const mcpCfg = readJson(path.join(dir, '.mcp.json'));
    const pMcp = serversFrom(mcpCfg?.mcpServers || mcpCfg || meta.mcpServers, 'plugin', { plugin: name })
      .filter((s) => s.transport && (s.target || s.name));
    const pHooks = hookList(readJson(path.join(dir, 'hooks', 'hooks.json'))?.hooks, 'plugin', { plugin: name });
    const md = (sub) => list(path.join(dir, sub)).filter((f) => f.endsWith('.md')).length;
    const on = enabled[id] === true;
    plugins.push({
      id, name, marketplace: marketplace || null, version: i.version || meta.version || null, scope: i.scope || 'user',
      enabled: on, installedAt: i.installedAt || null, updatedAt: i.lastUpdated || null,
      description: String(meta.description || '').slice(0, 400), author: typeof meta.author === 'string' ? meta.author : meta.author?.name || null,
      counts: { skills: pSkills.length, commands: md('commands'), agents: md('agents'), hooks: pHooks.length, mcp: pMcp.length },
    });
    if (on) { skills.push(...pSkills); mcp.push(...pMcp); hooks.push(...pHooks); }
  }
  plugins.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));
  return { plugins, skills, mcp, hooks };
}

/** Full inventory for one Claude config dir plus the project folders Orbit knows. */
export function readToolkit(claudeDir, projectDirs = []) {
  const settings = readJson(path.join(claudeDir, 'settings.json')) || {};
  const profile = readJson(profileFile(claudeDir)) || {};
  const p = readPlugins(claudeDir, settings);

  const skills = [...skillsIn(path.join(claudeDir, 'skills'), 'user')];
  for (const acct of list(path.join(claudeDir, 'skills', 'synced'))) skills.push(...skillsIn(path.join(claudeDir, 'skills', 'synced', acct), 'claude.ai'));
  skills.push(...p.skills);

  const mcp = [...serversFrom(profile.mcpServers, 'user'), ...p.mcp];
  const hooks = [...hookList(settings.hooks, 'user'), ...p.hooks];
  const projects = {};
  const add = (cwd, k, items) => { if (!items.length) return; (projects[cwd] ??= { skills: [], mcp: [], hooks: [] })[k].push(...items); };
  for (const [cwd, pr] of Object.entries(profile.projects || {})) add(cwd, 'mcp', serversFrom(pr?.mcpServers, 'local', { project: cwd }));
  for (const cwd of projectDirs) {
    if (!cwd || !isDir(cwd)) continue;
    const pj = readJson(path.join(cwd, '.mcp.json'));
    add(cwd, 'mcp', serversFrom(pj?.mcpServers, 'project', { project: cwd }));
    add(cwd, 'skills', skillsIn(path.join(cwd, '.claude', 'skills'), 'project', { project: cwd }));
    for (const f of ['settings.json', 'settings.local.json']) add(cwd, 'hooks', hookList(readJson(path.join(cwd, '.claude', f))?.hooks, 'project', { project: cwd }));
  }
  for (const pr of Object.values(projects)) { mcp.push(...pr.mcp); skills.push(...pr.skills); hooks.push(...pr.hooks); }

  const connectors = (Array.isArray(profile.claudeAiMcpEverConnected) ? profile.claudeAiMcpEverConnected : [])
    .filter((n) => typeof n === 'string').map((n) => ({ name: n.replace(/^claude\.ai\s+/, ''), id: n }));

  return { plugins: p.plugins, skills, mcp, hooks, connectors, projects: Object.keys(projects) };
}

/** Parse `claude mcp list`: "name: <target> - ✔ Connected". Returns name → status. */
export function parseMcpList(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^(.+?):\s.*\s-\s(.+)$/);
    if (!m) continue;
    const s = m[2].toLowerCase();
    out[m[1].trim()] = s.includes('connected') ? 'connected' : s.includes('auth') ? 'auth' : s.includes('pending') || s.includes('approv') ? 'pending' : s.includes('fail') || s.includes('✘') ? 'failed' : 'unknown';
  }
  return out;
}

/** Live connection status from the user's own `claude mcp list` (it briefly starts each server). */
export class McpStatus {
  constructor() { this.items = {}; this.checkedAt = 0; this.running = null; this.error = null; }
  state() { return { items: this.items, checkedAt: this.checkedAt, running: !!this.running, error: this.error }; }
  check(cwd) {
    if (this.running) return this.running;
    if (process.env.ORBIT_DEMO) {
      this.items = { 'claude.ai Gmail': 'connected', 'claude.ai Google Drive': 'connected', 'claude.ai Notion': 'auth', 'plugin:docs-helper:search': 'connected', github: 'connected', postgres: 'failed' };
      this.checkedAt = Date.now();
      return Promise.resolve(this.state());
    }
    const bin = which('claude');
    if (!bin) { this.error = 'The claude command was not found.'; return Promise.resolve(this.state()); }
    const spec = spawnSpec(bin, ['mcp', 'list']);
    this.running = new Promise((resolve) => {
      let out = '';
      const p = spawn(spec.file, spec.args, { cwd: cwd || undefined, env: cleanEnv(), windowsHide: true });
      const t = setTimeout(() => p.kill(), 60000);
      p.stdout.on('data', (d) => { out += d; });
      p.stderr.on('data', (d) => { out += d; });
      p.on('error', (e) => { this.error = e.message; });
      p.on('close', () => {
        clearTimeout(t);
        const parsed = parseMcpList(out);
        if (Object.keys(parsed).length) { this.items = parsed; this.error = null; } else if (!this.error) this.error = out.trim().split('\n').at(-1)?.slice(0, 200) || 'No servers reported';
        this.checkedAt = Date.now();
        this.running = null;
        resolve(this.state());
      });
    });
    return this.running;
  }
}
