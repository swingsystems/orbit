#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const portArg = args.find((a) => a.startsWith('--port='));
const port = portArg ? Number(portArg.split('=')[1]) : 4777;

if (flag('--help') || flag('-h')) {
  console.log(`orbit — mission control for Claude Code (unofficial)

  orbit             start (or reopen) Orbit in your browser
  orbit --demo      try Orbit on generated sample data (your real sessions are not read)
  orbit --no-open   start without opening a browser
  orbit --port=N    preferred port (default 4777)
  orbit --version   print version`);
  process.exit(0);
}

if (flag('--version') || flag('-v')) {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  console.log(pkg.version);
  process.exit(0);
}

// Demo must be configured before any server module reads the environment.
if (flag('--demo')) {
  const { makeDemo } = await import('../server/demo.js');
  const d = makeDemo();
  // Remember the user's own Claude config so claude itself (terminals, summaries) still finds their login.
  process.env.ORBIT_USER_CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR || '';
  Object.assign(process.env, { ORBIT_DEMO: '1', ORBIT_DISPLAY_HOME: d.home, ORBIT_HOME: d.orbitHome, CLAUDE_CONFIG_DIR: d.claude, ORBIT_DESKTOP_DIR: d.desktop });
  console.log(`  Demo data generated in ${d.root} (deleted by your OS temp cleanup).`);
}

const { orbitDir } = await import('../server/config.js');
const open = (await import('open')).default;

// Already running? Reopen it with the current one-time link instead of starting a second server.
if (!flag('--demo')) {
  try {
    const info = JSON.parse(fs.readFileSync(path.join(orbitDir, 'server.json'), 'utf8'));
    process.kill(info.pid, 0);
    const link = fs.readFileSync(path.join(orbitDir, 'link'), 'utf8').trim();
    console.log(`Orbit already running (pid ${info.pid}) at http://127.0.0.1:${info.port}`);
    if (!flag('--no-open')) await open(link);
    else console.log(`Sign-in link: ${link}`);
    process.exit(0);
  } catch {}
}

const { startServer } = await import('../server/index.js');
await startServer({ port: flag('--demo') && !portArg ? 4778 : port, openBrowser: !flag('--no-open') });
