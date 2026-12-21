import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const SCROLLBACK = 256 * 1024;

let pty = null;
let ptyError = null;
try {
  // node-pty ships prebuilt spawn-helper without +x on some installs (posix_spawnp failed). Repair it.
  if (process.platform !== 'win32') {
    const root = path.dirname(require.resolve('node-pty/package.json'));
    for (const dir of ['prebuilds', 'build/Release']) {
      const p = path.join(root, dir);
      if (!fs.existsSync(p)) continue;
      for (const sub of fs.readdirSync(p)) {
        const helper = path.join(p, sub, 'spawn-helper');
        const direct = path.join(p, 'spawn-helper');
        for (const h of [helper, direct]) {
          try { if (fs.existsSync(h)) fs.chmodSync(h, 0o755); } catch {}
        }
      }
    }
  }
  pty = require('node-pty');
} catch (e) {
  ptyError = e.message;
}

export const ptyAvailable = () => !!pty;
export const ptyLoadError = () => ptyError;

/** Find an executable on PATH without invoking a shell. Handles Windows PATHEXT (.cmd shims). */
export function which(cmd) {
  const exts = process.platform === 'win32' ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : [''];
  const extra = [path.join(os.homedir(), '.claude', 'local'), path.join(os.homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  for (const dir of [...(process.env.PATH || '').split(path.delimiter), ...extra]) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = path.join(dir, cmd + ext.toLowerCase());
      const P = path.join(dir, cmd + ext);
      for (const c of [p, P]) {
        try { fs.accessSync(c, fs.constants.X_OK); if (fs.statSync(c).isFile()) return c; } catch {}
      }
    }
  }
  return null;
}

function defaultShell() {
  if (process.platform === 'win32') return { file: which('pwsh') || 'powershell.exe', args: ['-NoLogo'] };
  return { file: process.env.SHELL || '/bin/bash', args: ['-l'] };
}

/** On Windows, .cmd/.bat shims must run through cmd.exe. Args are passed as an array, never a string. */
export function spawnSpec(file, args) {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(file)) {
    return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', file, ...args] };
  }
  return { file, args };
}

class Term {
  constructor({ title, cwd, command, args, fallbackShell }) {
    this.id = crypto.randomBytes(8).toString('hex');
    this.title = title;
    this.cwd = cwd;
    this.buffer = '';
    this.clients = new Set();
    this.cols = 120;
    this.rows = 30;
    this.exited = false;
    this.fallbackShell = fallbackShell;
    this.createdAt = Date.now();
    this.start(command, args);
  }

  start(command, args) {
    const spec = spawnSpec(command, args);
    const env = { ...cleanEnv(), TERM: 'xterm-256color', COLORTERM: 'truecolor', ORBIT: '1' };
    this.proc = pty.spawn(spec.file, spec.args, { name: 'xterm-256color', cols: this.cols, rows: this.rows, cwd: this.cwd, env });
    this.proc.onData((d) => this.emit(d));
    this.proc.onExit(({ exitCode }) => {
      if (this.fallbackShell && !this.closed) {
        this.fallbackShell = false;
        this.emit(`\r\n\x1b[38;5;244m── claude exited (${exitCode}). Shell ready in ${this.cwd} ──\x1b[0m\r\n`);
        const sh = defaultShell();
        try { this.start(sh.file, sh.args); return; } catch {}
      }
      this.exited = true;
      this.emit(`\r\n\x1b[38;5;244m── process exited (${exitCode}) ──\x1b[0m\r\n`);
      for (const c of this.clients) try { c.send(JSON.stringify({ type: 'exit', code: exitCode })); } catch {}
    });
  }

  emit(data) {
    this.buffer += data;
    if (this.buffer.length > SCROLLBACK) this.buffer = this.buffer.slice(-SCROLLBACK);
    for (const c of this.clients) try { c.send(data); } catch {}
  }

  attach(ws) {
    this.clients.add(ws);
    if (this.buffer) ws.send(this.buffer);
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (msg.type === 'input' && typeof msg.data === 'string' && !this.exited) this.proc.write(msg.data);
      else if (msg.type === 'resize') {
        const cols = clamp(msg.cols, 20, 500), rows = clamp(msg.rows, 5, 200);
        this.cols = cols; this.rows = rows;
        if (!this.exited) try { this.proc.resize(cols, rows); } catch {}
      }
    });
    ws.on('close', () => this.clients.delete(ws));
  }

  kill() {
    this.closed = true;
    try { this.proc.kill(); } catch {}
    for (const c of this.clients) try { c.close(); } catch {}
  }

  info() { return { id: this.id, title: this.title, cwd: this.cwd, exited: this.exited, createdAt: this.createdAt }; }
}

/**
 * If Orbit itself was launched from inside a Claude Code session, the parent's per-session markers leak
 * into every terminal. CLAUDE_CODE_CHILD_SESSION in particular turns transcript saving OFF, and the
 * messaging socket/token belong to the parent. Strip them; keep user config (CLAUDE_CONFIG_DIR, ANTHROPIC_*, …).
 */
const SESSION_VARS = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_(ENTRYPOINT|MESSAGING_SOCKET|MESSAGING_TOKEN|EXECPATH|SESSION_ID|CHILD_SESSION|SESSION_ATTENDED|SSE_PORT))$/;
export function cleanEnv(src = process.env) {
  const env = {};
  for (const [k, v] of Object.entries(src)) if (!SESSION_VARS.test(k) && v !== undefined) env[k] = v;
  // --demo points Orbit's readers at fake data; the claude it launches must still use the real config (login).
  if ('ORBIT_USER_CLAUDE_CONFIG_DIR' in src) {
    if (src.ORBIT_USER_CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = src.ORBIT_USER_CLAUDE_CONFIG_DIR; else delete env.CLAUDE_CONFIG_DIR;
    for (const k of ['ORBIT_USER_CLAUDE_CONFIG_DIR', 'ORBIT_HOME', 'ORBIT_DESKTOP_DIR', 'ORBIT_DISPLAY_HOME']) delete env[k];
  }
  return env;
}

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, Number.isFinite(n) ? Math.floor(n) : lo));

export class TermManager {
  constructor() { this.terms = new Map(); }

  /**
   * mode 'resume' { sessionId, cwd }  → claude --resume <id> in cwd, then drop to shell
   * mode 'new'    { cwd, prompt? }    → claude [prompt] in cwd, then drop to shell
   * mode 'shell'  { cwd }             → login shell in cwd
   * mode 'claude' { cwd, args }       → claude <args> (attach, --cloud, --teleport…), then drop to shell
   * mode 'ssh'    { args }            → ssh <args> (remote machines)
   * Caller validates sessionId/cwd/args before calling.
   */
  create({ mode, cwd, sessionId, prompt, title, args: extra }) {
    if (!pty) throw new Error(`Terminal unavailable: ${ptyError}`);
    const dir = cwd && fs.existsSync(cwd) ? cwd : os.homedir();
    let command, args, fallbackShell = false;
    if (mode === 'shell') {
      ({ file: command, args } = defaultShell());
    } else if (mode === 'ssh') {
      command = which('ssh');
      if (!command) throw new Error('ssh was not found on PATH.');
      args = extra;
    } else {
      const claude = which('claude');
      if (!claude) throw new Error('Claude Code CLI not found on PATH. Install it, then try again.');
      command = claude;
      args = mode === 'resume' ? ['--resume', sessionId] : mode === 'claude' ? extra : prompt ? [prompt] : [];
      fallbackShell = true;
    }
    const t = new Term({ title: title || path.basename(dir), cwd: dir, command, args, fallbackShell });
    this.terms.set(t.id, t);
    return t.info();
  }

  get(id) { return this.terms.get(id); }
  list() { return [...this.terms.values()].map((t) => t.info()); }
  close(id) { const t = this.terms.get(id); if (t) { t.kill(); this.terms.delete(id); } }
  closeAll() { for (const id of this.terms.keys()) this.close(id); }
}
