#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

// Orbit needs a supported Node.js (20 reached end of life in April 2026). Say so plainly instead of failing later.
const major = Number(process.versions.node.split('.')[0]);
if (major < 22) {
  console.error(`Orbit needs Node.js 22 or newer. You have ${process.versions.node}.\nInstall the current LTS from https://nodejs.org, then run Orbit again.`);
  process.exit(1);
}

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
  orbit --version   print version

  orbit archive               back up new and changed transcripts now, then show the archive
  orbit restore <session-id>  put an archived session back so \`claude --resume <id>\` works
  orbit restore --all         put back every session Claude Code has deleted
  orbit export                print this machine's sessions as JSON (used by Orbit on another
                              computer to show this one over ssh)`);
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
  Object.assign(process.env, { ORBIT_DEMO: '1', ORBIT_DISPLAY_HOME: d.home, ORBIT_HOME: d.orbitHome, CLAUDE_CONFIG_DIR: d.claude, ORBIT_DESKTOP_DIR: d.desktop, ORBIT_CODEX_DIR: d.codex });
  console.log(`  Demo data generated in ${d.root} (deleted by your OS temp cleanup).`);
}

const cmd = args.find((a) => !a.startsWith('-'));
if (cmd === 'export') {
  // Machine-readable, for a remote Orbit reading this computer over ssh. Prints JSON only.
  const os = await import('node:os');
  const { Archive } = await import('../server/archive.js');
  const { Indexer } = await import('../server/indexer.js');
  const { orbitDir } = await import('../server/config.js');
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const indexer = new Indexer(new Archive());
  const st = await indexer.refresh();
  let sums = {};
  try { sums = JSON.parse(fs.readFileSync(path.join(orbitDir, 'summaries.json'), 'utf8')).items || {}; } catch {}
  const i = args.indexOf('--session');
  let out;
  if (i >= 0) {
    const s = indexer.get(String(args[i + 1] || ''));
    if (!s) { console.error('Session not found'); process.exit(1); }
    const { loadTranscriptEvents } = await import('../server/sources/transcripts.js');
    const { configDir, ...rest } = s;
    const sum = sums[s.key];
    out = { ...rest, transcript: !!s.transcript, transcriptPath: null, events: s.transcript ? await loadTranscriptEvents(s.transcript) : null,
      summary: sum ? { ...sum, stale: false } : null };
  } else {
    const headlines = Object.fromEntries(Object.entries(sums).map(([k, v]) => [k, v.headline || '']));
    out = { v: 1, version: pkg.version, hostname: os.hostname(), platform: process.platform, generatedAt: Date.now(),
      sessions: st.sessions.map((s) => (headlines[s.key] ? { ...s, headline: headlines[s.key] } : s)), projects: st.projects };
  }
  // Exit only after a piped stdout (ssh) has flushed everything.
  process.stdout.write(JSON.stringify(out), () => process.exit(0));
  await new Promise(() => {});
}
if (cmd === 'archive' || cmd === 'restore') {
  const { Archive } = await import('../server/archive.js');
  const a = new Archive();
  const mb = (n) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;
  if (cmd === 'archive') {
    process.stdout.write('Backing up transcripts… ');
    const st = await a.sync({ force: true });
    console.log(`done (${st.last.copied} copied${st.last.failed ? `, ${st.last.failed} failed: ${st.last.error}` : ''}).`);
    console.log(`\n  ${st.sessions} sessions in ${st.dir}`);
    console.log(`  ${mb(st.bytes)} on disk (transcripts are ${mb(st.originalBytes)} uncompressed)`);
    console.log(`  ${st.onlyHere} of them were deleted by Claude Code and exist only in the archive.`);
    if (st.onlyHere) console.log(`  Put them back with: orbit restore --all`);
  } else {
    const id = args.filter((x) => !x.startsWith('-'))[1];
    if (flag('--all')) {
      const r = await a.restoreAll();
      console.log(r.sessions ? `Restored ${r.sessions} sessions (${r.files} files) to Claude Code.` : 'Nothing to restore: Claude Code still has every archived session.');
      if (r.failed) console.log(`${r.failed} could not be restored.`);
    } else if (id) {
      try {
        const r = await a.restore(id);
        console.log(r.restored ? `Restored to ${r.path}\nResume it with: claude --resume ${id}` : 'Claude Code already has this session. Nothing was changed.');
      } catch (e) { console.error(e.message); process.exit(1); }
    } else {
      console.error('Usage: orbit restore <session-id>   or   orbit restore --all');
      process.exit(1);
    }
  }
  process.exit(0);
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
