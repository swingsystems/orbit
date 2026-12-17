#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import open from 'open';
import { orbitDir } from '../server/config.js';

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const portArg = args.find((a) => a.startsWith('--port='));
const port = portArg ? Number(portArg.split('=')[1]) : 4777;

if (flag('--help') || flag('-h')) {
  console.log(`orbit — mission control for Claude Code

  orbit             start (or reopen) Orbit in your browser
  orbit --no-open   start without opening a browser
  orbit --port=N    preferred port (default 4777)`);
  process.exit(0);
}

// Already running? Reopen it with the current one-time link instead of starting a second server.
try {
  const info = JSON.parse(fs.readFileSync(path.join(orbitDir, 'server.json'), 'utf8'));
  process.kill(info.pid, 0);
  const link = fs.readFileSync(path.join(orbitDir, 'link'), 'utf8').trim();
  console.log(`Orbit already running (pid ${info.pid}). Opening ${`http://127.0.0.1:${info.port}`}`);
  if (!flag('--no-open')) await open(link);
  else console.log(`Sign-in link: ${link}`);
  process.exit(0);
} catch {}

const { startServer } = await import('../server/index.js');
await startServer({ port, openBrowser: !flag('--no-open') });
