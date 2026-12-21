import os from 'node:os';
import { spawn } from 'node:child_process';
import { which } from './pty.js';
import fs from 'node:fs';
import path from 'node:path';
import { readConfig, writeConfig } from './sources/handoffs.js';
import { orbitDir } from './config.js';

/*
 * Remote machines over the user's own SSH. Orbit runs `<command> export` on the other machine
 * (Orbit installed there; no server, no open port) and merges what comes back. Resume opens
 * `ssh -t host "cd <folder> && claude --resume <id>"` in a local terminal.
 *
 * Hosts are what you'd type after `ssh` (an alias from ~/.ssh/config, user@host, host:port is not
 * supported; use an alias). BatchMode: no password prompts, so keys or an agent are required.
 */

export const HOST = /^(?!-)[A-Za-z0-9._@-]{1,253}$/;
const NAME = /^[A-Za-z0-9 ._-]{1,40}$/;
const CMD = /^[A-Za-z0-9 ._/~@=+:-]{1,300}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REFRESH_MS = 2 * 60 * 1000;

/** POSIX single-quote for the remote shell. */
export const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

export function sshArgs(host, remoteCommand, { tty = false } = {}) {
  if (!HOST.test(host)) throw new Error('Not a valid ssh host');
  return [...(tty ? ['-t'] : ['-C']), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '--', host, remoteCommand];
}

function ssh(host, remoteCommand, { timeout = 60000, max = 20 * 1024 * 1024 } = {}) {
  // --demo: a pretend second computer, no network.
  if (process.env.ORBIT_DEMO && host.startsWith('demo-')) return demoAnswer(remoteCommand);
  const bin = which('ssh');
  if (!bin) return Promise.reject(new Error('ssh was not found on this computer.'));
  return new Promise((resolve, reject) => {
    let out = '', err = '';
    const p = spawn(bin, sshArgs(host, remoteCommand), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const t = setTimeout(() => { p.kill(); reject(new Error('Timed out talking to the machine')); }, timeout);
    p.stdout.on('data', (d) => { out += d; if (out.length > max) p.kill(); });
    p.stderr.on('data', (d) => { if (err.length < 20000) err += d; });
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => {
      clearTimeout(t);
      if (code === 0) return resolve(out);
      const last = err.trim().split('\n').filter(Boolean).at(-1) || `ssh exited with ${code}`;
      reject(new Error(/not found|No such file/i.test(last) ? `Orbit is not installed on that machine (or not on its PATH). Run "npm install -g orbit-cc" there, or set the full path to orbit. (${last})` : last));
    });
  });
}

function parseJson(text) {
  const i = text.indexOf('{');
  if (i < 0) throw new Error('The machine sent no data. Is Orbit installed there?');
  return JSON.parse(text.slice(i));
}

export class Remotes {
  constructor() {
    this.data = new Map(); // name → { ok, error, at, sessions, projects, machine }
    this.running = new Map();
    this.details = new Map(); // key → { at, value }
    this.onChange = null;
    this.timer = null;
  }

  list() {
    const r = readConfig().remotes;
    return Array.isArray(r) ? r.filter((x) => x && NAME.test(x.name) && HOST.test(x.host)) : [];
  }

  save(list) { writeConfig({ remotes: list }); }

  add({ name, host, command }) {
    host = String(host || '').trim();
    name = String(name || host).trim();
    command = String(command || 'orbit').trim();
    if (!HOST.test(host)) throw new Error('Enter the host as you would after "ssh", like devbox or me@devbox.local');
    if (!NAME.test(name)) throw new Error('Use letters, numbers, spaces, dots or dashes for the name');
    if (!CMD.test(command)) throw new Error('The command can only contain a path and plain words');
    const list = this.list().filter((r) => r.name !== name);
    list.push({ name, host, command });
    this.save(list);
    this.refresh(name).catch(() => {});
    return list;
  }

  remove(name) {
    this.save(this.list().filter((r) => r.name !== name));
    this.data.delete(name);
    if (this.onChange) this.onChange();
  }

  get(name) { return this.list().find((r) => r.name === name) || null; }

  start() {
    this.refreshAll();
    this.timer = setInterval(() => this.refreshAll(), REFRESH_MS);
  }
  stop() { clearInterval(this.timer); }
  refreshAll() { return Promise.all(this.list().map((r) => this.refresh(r.name).catch(() => {}))); }

  refresh(name) {
    if (this.running.has(name)) return this.running.get(name);
    const r = this.get(name);
    if (!r) return Promise.reject(new Error('Unknown machine'));
    const job = ssh(r.host, `${r.command} export`)
      .then((txt) => {
        const d = parseJson(txt);
        if (!Array.isArray(d.sessions)) throw new Error('Unexpected answer from Orbit on that machine');
        this.data.set(name, { ok: true, error: null, at: Date.now(), ...transform(r, d) });
      })
      .catch((e) => {
        const prev = this.data.get(name);
        this.data.set(name, { ...(prev || { sessions: [], projects: [] }), ok: false, error: e.message, at: Date.now() });
      })
      .finally(() => { this.running.delete(name); if (this.onChange) this.onChange(); });
    this.running.set(name, job);
    return job;
  }

  status() {
    return this.list().map((r) => {
      const d = this.data.get(r.name);
      return { name: r.name, host: r.host, command: r.command, checking: this.running.has(r.name),
        ok: d ? d.ok : null, error: d?.error || null, at: d?.at || 0, sessions: d?.sessions.length || 0,
        machine: d?.machine || null };
    });
  }

  sessions() { return [...this.data.values()].flatMap((d) => d.sessions || []); }
  projects() { return [...this.data.values()].flatMap((d) => d.projects || []); }
  find(key) {
    if (!String(key).startsWith('r:')) return null;
    for (const d of this.data.values()) { const s = (d.sessions || []).find((x) => x.key === key); if (s) return s; }
    return null;
  }

  /** Full session (with conversation) from the other machine; cached briefly. */
  async detail(s) {
    const hit = this.details.get(s.key);
    if (hit && Date.now() - hit.at < 60000) return hit.value;
    const r = this.get(s.machine);
    if (!r) throw new Error('That machine was removed');
    const d = parseJson(await ssh(r.host, `${r.command} export --session ${sq(s.remoteKey)}`));
    const value = { ...d, ...pick(s) };
    this.details.set(s.key, { at: Date.now(), value });
    return value;
  }

  /** ssh arguments that resume a remote session in a local terminal. */
  resumeArgs(s) {
    const r = this.get(s.machine);
    if (!r) throw new Error('That machine was removed');
    if (!UUID.test(s.id) || !s.remoteCwd) throw new Error('This session cannot be resumed');
    const restore = s.archive?.state === 'only' ? `${r.command} restore ${s.id} && ` : '';
    return sshArgs(r.host, `${restore}cd ${sq(s.remoteCwd)} && claude --resume ${s.id}`, { tty: true });
  }
}

const pick = (s) => ({ key: s.key, machine: s.machine, remoteKey: s.remoteKey, remoteCwd: s.remoteCwd, cwd: s.cwd, cwdExists: false, resumable: s.resumable });

/** Remote sessions get a key and folder that can't collide with local ones: "devbox:/home/me/app". */
function transform(r, d) {
  const where = (cwd) => (cwd ? `${r.name}:${cwd}` : null);
  const sessions = d.sessions.slice(0, 5000).map((s) => ({
    ...s, key: `r:${r.name}:${s.key}`, remoteKey: s.key, machine: r.name, remoteCwd: s.cwd, cwd: where(s.cwd),
    cwdExists: false, resumable: !!(s.resumable && s.origin !== 'desktop' && UUID.test(s.id)), live: s.live || null,
  }));
  const projects = (d.projects || []).filter((p) => p.cwd).map((p) => ({ ...p, cwd: where(p.cwd), name: `${r.name} · ${p.name}`, exists: false, machine: r.name }));
  return { sessions, projects, machine: { hostname: String(d.hostname || '').slice(0, 100), platform: String(d.platform || '').slice(0, 20), version: String(d.version || '').slice(0, 20) } };
}

function demoAnswer(cmd) {
  const d = JSON.parse(fs.readFileSync(path.join(orbitDir, 'demo-remote.json'), 'utf8'));
  const m = cmd.match(/--session '([^']+)'/);
  if (!m) return new Promise((r) => setTimeout(() => r(JSON.stringify(d)), 600));
  const s = d.sessions.find((x) => x.key === m[1]);
  const events = [
    { kind: 'user', ts: s.startedAt, text: s.firstPrompt },
    { kind: 'assistant', ts: s.startedAt + 60000, text: 'Reading the training config and the data loader first.\n\n**Plan**\n1. Check the click-log schema\n2. Update the feature pipeline\n3. Train and compare against last week' },
    { kind: 'user', ts: s.lastActiveAt - 60000, text: 'Run the tests' },
    { kind: 'assistant', ts: s.lastActiveAt, text: 'All 48 tests pass on this machine.' },
  ];
  return Promise.resolve(JSON.stringify({ ...s, events, filesTouched: ['/home/alex/ml-train/train.py'], promptLog: null, summary: null, transcriptPath: null }));
}

export const thisMachine = () => ({ hostname: os.hostname(), platform: process.platform });
