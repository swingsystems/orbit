import fs from 'node:fs';
import path from 'node:path';

/*
 * Session → handoff note (markdown). Built from what Orbit already has: the AI summary when there is
 * one, the prompts, files edited, and Claude's last reply. No model call.
 */

const day = (ts) => (ts ? new Date(ts).toISOString().slice(0, 10) : '');
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const list = (items) => items.map((t) => `- ${oneLine(t)}`).join('\n');

export function buildHandoff(s, { events = null, summary = null, home = null } = {}) {
  const tilde = (p) => (home && p && (p === home || p.startsWith(home + '/') || p.startsWith(home + '\\')) ? '~' + p.slice(home.length) : p);
  const title = oneLine(s.displayTitle || s.title || s.aiTitle || s.firstPrompt || 'Session').slice(0, 120);
  const out = [];
  out.push(`# Session handoff: ${title}`, '');
  const facts = [
    day(s.lastActiveAt),
    s.cwd ? `\`${tilde(s.cwd)}\`` : null,
    s.gitBranch ? `branch \`${s.gitBranch}\`` : null,
    s.model ? s.model.replace(/^claude-/, '') : null,
    s.prompts || s.userTurns ? `${s.prompts || s.userTurns} prompts` : null,
    s.costUSD ? `$${s.costUSD.toFixed(2)}` : null,
  ].filter(Boolean);
  out.push(facts.join(' · '));
  out.push(`Session \`${s.id}\` · resume with \`claude --resume ${s.id}\``, '');

  const prompts = (s.promptLog?.length ? s.promptLog.map((p) => p.text) : (events || []).filter((e) => e.kind === 'user').map((e) => e.text)).filter(Boolean);
  const lastReply = [...(events || [])].reverse().find((e) => e.kind === 'assistant' && e.text)?.text;

  out.push('## Where things stand', '');
  if (summary?.summary) {
    out.push(summary.summary, '');
    if (summary.stale) out.push('_The session continued after this summary was written; check the last reply below._', '');
  } else {
    out.push(prompts.length ? `Started with: “${clip(oneLine(prompts[0]), 300)}”` : 'No summary available.', '');
  }
  if (summary?.done?.length) out.push('## Done', '', list(summary.done), '');
  if (summary?.decisions?.length) out.push('## Decisions', '', list(summary.decisions), '');
  if (summary?.open?.length) out.push('## Still open', '', list(summary.open), '');

  const files = (s.filesTouched || []).slice(0, 40);
  if (files.length) {
    // Either separator: a remote (POSIX) session can be shown on Windows and vice versa.
    const rel = (f) => (s.cwd && (f.startsWith(s.cwd + '/') || f.startsWith(s.cwd + '\\')) ? f.slice(s.cwd.length + 1) : f);
    out.push('## Files changed', '', files.map((f) => `- \`${rel(f)}\``).join('\n'));
    if ((s.filesTouched || []).length > files.length) out.push(`- …and ${s.filesTouched.length - files.length} more`);
    out.push('');
  }
  if (prompts.length) {
    const recent = prompts.slice(-8);
    out.push(prompts.length > recent.length ? `## Last ${recent.length} of ${prompts.length} prompts` : '## Prompts', '');
    out.push(recent.map((p, i) => `${i + 1}. ${clip(oneLine(p), 400)}`).join('\n'), '');
  }
  if (lastReply) {
    out.push('## Claude\'s last reply', '');
    out.push(clip(lastReply.trim(), 3000).split('\n').map((l) => `> ${l}`).join('\n'), '');
  }
  out.push('## To continue', '');
  out.push(summary?.open?.length
    ? 'Pick up the open items above. Check the files listed before changing them; the code may have moved on since this note.'
    : 'Re-read the files listed above, confirm what state they are in, then continue from the last prompt.');
  out.push('', `_Written by Orbit from session ${s.id} on ${day(Date.now())}._`, '');
  return out.join('\n');
}

export function handoffFileName(s, now = Date.now()) {
  const slug = oneLine(s.displayTitle || s.title || 'session').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'session';
  return `SESSION-HANDOFF-${day(now)}-${slug}.md`;
}

/** Write next to the project, never overwriting: name.md, name-2.md, … */
export function saveHandoff(dir, name, text) {
  const ext = path.extname(name), stem = name.slice(0, -ext.length);
  for (let i = 1; i < 100; i++) {
    const file = path.join(dir, i === 1 ? name : `${stem}-${i}${ext}`);
    try { fs.writeFileSync(file, text, { flag: 'wx' }); return file; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  throw new Error('Too many handoff notes with this name today');
}
