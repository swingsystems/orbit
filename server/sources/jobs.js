import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { which, spawnSpec, cleanEnv } from '../pty.js';
import { homeDir } from '../config.js';

/*
 * Background sessions (`claude --bg`, agent view): ~/.claude/jobs/<short-id>/{state.json,timeline.jsonl}.
 * Only display fields leave this module. state.json also holds providerEnv, respawnFlags and permission
 * rules, which can carry secrets or private paths, and are never read out.
 */

export const JOB_ID = /^[0-9a-f]{6,16}$/i;
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const str = (v, n = 600) => (typeof v === 'string' ? v.slice(0, n) : null);
const ts = (v) => (typeof v === 'number' ? v : v ? Date.parse(v) || 0 : 0);

/** Last `max` timeline entries; reads only the tail of big files. */
export function readTimeline(file, max = 60) {
  let txt = '';
  try {
    const st = fs.statSync(file);
    const len = Math.min(st.size, 512 * 1024);
    const fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(len);
    fs.readSync(fd, b, 0, len, st.size - len);
    fs.closeSync(fd);
    txt = b.toString('utf8');
    if (len < st.size) txt = txt.slice(txt.indexOf('\n') + 1);
  } catch { return []; }
  const out = [];
  for (const line of txt.split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      out.push({ at: ts(r.at), state: str(r.state, 40), detail: str(r.detail, 400), text: str(r.text, 1200) });
    } catch {}
  }
  return out.slice(-max);
}

export function readJobs(claudeDir, { timeline = false } = {}) {
  const root = path.join(claudeDir, 'jobs');
  let names = [];
  try { names = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && JOB_ID.test(d.name)).map((d) => d.name); } catch { return []; }
  const out = [];
  for (const id of names) {
    const s = readJson(path.join(root, id, 'state.json'));
    if (!s) continue;
    const tl = readTimeline(path.join(root, id, 'timeline.jsonl'), timeline ? 60 : 1);
    out.push({
      id, configDir: claudeDir,
      name: str(s.name, 200), intent: str(s.intent, 2000),
      state: str(s.state, 40) || 'unknown', detail: str(s.detail, 600), needs: str(s.needs, 600),
      suggestedReply: str(s.suggestedReply, 600),
      tokens: typeof s.tokens === 'number' ? s.tokens : null,
      sessionId: str(s.sessionId, 80), cwd: str(s.cwd, 1000),
      createdAt: ts(s.createdAt), updatedAt: Math.max(ts(s.updatedAt), tl.at(-1)?.at || 0),
      backend: str(s.backend, 40), version: str(s.cliVersion, 40),
      tasks: s.inFlight && typeof s.inFlight.tasks === 'number' ? s.inFlight.tasks : 0,
      ...(timeline ? { timeline: tl } : {}),
    });
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;

/** Run one short `claude …` command (agents --json, logs, stop) and collect its output. */
export function runClaude(args, { timeout = 30000, cwd = homeDir } = {}) {
  const bin = which('claude');
  if (!bin) return Promise.reject(new Error('The claude command was not found.'));
  const spec = spawnSpec(bin, args);
  return new Promise((resolve, reject) => {
    let out = '', err = '';
    const p = spawn(spec.file, spec.args, { cwd, env: cleanEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const t = setTimeout(() => p.kill(), timeout);
    p.stdout.on('data', (d) => { if (out.length < 400000) out += d; });
    p.stderr.on('data', (d) => { if (err.length < 20000) err += d; });
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => {
      clearTimeout(t);
      if (code === 0) resolve(out.replace(ANSI, ''));
      else reject(new Error((err || out).replace(ANSI, '').trim().split('\n').at(-1)?.slice(0, 300) || `claude exited with ${code}`));
    });
  });
}

/** Authoritative state from `claude agents --json --all` (the daemon knows when a job died). Cached. */
export class JobStatus {
  constructor() { this.map = {}; this.at = 0; this.pending = null; }
  async get(maxAge = 20000) {
    if (process.env.ORBIT_DEMO) return {};
    if (Date.now() - this.at < maxAge) return this.map;
    if (!this.pending) {
      this.pending = runClaude(['agents', '--json', '--all'], { timeout: 20000 })
        .then((txt) => {
          const list = JSON.parse(txt.slice(txt.indexOf('[')));
          this.map = Object.fromEntries(list.filter((x) => x.kind === 'background' && x.id).map((x) => [x.id, x.state]));
        })
        .catch(() => {})
        .finally(() => { this.at = Date.now(); this.pending = null; });
    }
    await this.pending;
    return this.map;
  }
  invalidate() { this.at = 0; }
}
