/*
 * Continue with context. For a project, work out the honest ways to carry on, recommend one with the
 * evidence for it, and build the exact text that a new session would start with. The UI shows that text
 * in an editable preview and sends exactly what the person approves: nothing hidden, nothing added.
 */
import path from 'node:path';
import { capabilitiesOf } from './providers.js';

const DAY = 864e5;
// Named only when the last session was not in Claude Code, so a Claude brief reads as before.
const TOOL = { codex: 'Codex', chatgpt: 'ChatGPT', desktop: null };
const day = (ts) => (ts ? new Date(ts).toISOString().slice(0, 10) : 'unknown date');
const ago = (ts, now) => {
  const m = Math.round((now - ts) / 60000);
  if (m < 60) return `${Math.max(1, m)} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
};
const one = (t) => String(t || '').replace(/\s+/g, ' ').trim();
const clip = (t, n) => (t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t);
const rel = (f, cwd) => (cwd && (f.startsWith(cwd + '/') || f.startsWith(cwd + '\\')) ? f.slice(cwd.length + 1) : f);

/**
 * @param {object} a
 * @param {{ name: string, cwd: string, exists: boolean }} a.project
 * @param {object[]} a.sessions  full sessions of this project, any order
 * @param {Record<string, any>} a.summaries  session key -> summary (headline, summary, done, decisions, open)
 * @param {object[]} a.notes  handoff notes for this project (kind 'handoff')
 */
export function continuation({ project, sessions, summaries = {}, notes = [], now = Date.now(), excluded = false }) {
  const byRecent = [...sessions].sort((a, b) => b.lastActiveAt - a.lastActiveAt);
  const live = byRecent.filter((s) => s.live);
  const waiting = live.find((s) => s.live.status !== 'busy');
  // Resume is a Claude Code action: a Codex session is not offered as "the last session" to resume.
  const last = byRecent.find((s) => !s.live && s.transcript && s.origin !== 'codex' && s.origin !== 'chatgpt') || null;
  const note = [...notes].filter((n) => n.kind !== 'plan').sort((a, b) => b.mtime - a.mtime)[0] || null;
  const options = [];

  if (live.length) {
    const s = waiting || live[0];
    options.push({ id: 'running', available: true, sessionKey: s.key, title: s.displayTitle,
      label: waiting ? 'Answer the session that is waiting' : 'Watch the session that is working',
      evidence: [waiting ? 'Claude is waiting for your answer in it now.' : 'It is working now.', 'A running session cannot be resumed a second time.'] });
  }
  if (last) {
    const caps = capabilitiesOf(last);
    options.push({ id: 'resume', available: caps.resume, sessionKey: last.key, title: last.displayTitle,
      label: 'Resume the last session',
      evidence: [`Ended ${ago(last.lastActiveAt, now)}.`, `${last.prompts || last.userTurns || 0} prompts; the full conversation comes back.`],
      unavailable: caps.resume ? null : !last.cwdExists ? 'The project folder no longer exists.' : 'This session cannot be resumed.' });
  }
  if (note) {
    const newer = last && last.lastActiveAt > note.mtime;
    options.push({ id: 'note', available: !!project.exists, noteId: note.id, title: note.title,
      label: 'Continue from your latest note',
      evidence: [`Written ${ago(note.mtime, now)}.`, newer ? 'A session ran after it, so parts may be out of date.' : 'Nothing has run since it was written.'] });
  }
  options.push({ id: 'new', available: !!project.exists, label: 'Start a new session with this context',
    evidence: ['Claude starts fresh and reads the summary below first.', 'Use this when the last conversation got long or went off track.'],
    unavailable: project.exists ? null : 'The project folder no longer exists.' });

  let recommended = 'new';
  if (live.length) recommended = 'running';
  else if (note && (!last || note.mtime >= last.lastActiveAt)) recommended = 'note';
  else if (last && capabilitiesOf(last).resume && now - last.lastActiveAt < 7 * DAY) recommended = 'resume';
  const why = {
    running: 'A session in this project is still running, so go to it instead of starting another.',
    note: 'Your latest note is newer than the last session, so it is the most up-to-date record.',
    resume: 'The last session ended recently and can be resumed with its whole conversation.',
    new: last ? 'The last session is more than a week old or cannot be resumed, so a fresh start with a summary is cleaner.' : 'There is no earlier session to resume.',
  }[recommended];

  const brief = excluded ? privateBrief(project) : buildBrief({ project, byRecent, summaries, note, now });
  // The same context for any other assistant (Codex, ChatGPT, …): states the folder, since it may not start there.
  const portable = excluded ? privateBrief(project, { portable: true }) : buildBrief({ project, byRecent, summaries, note, now, portable: true });
  return { recommended, why, options, brief, portable, excluded };
}

/** The opening message for a new session: what Orbit knows, in plain text, editable before sending. */
export function buildBrief({ project, byRecent, summaries, note, now = Date.now(), portable = false }) {
  const lines = [`Continue work in this project: ${project.name}.`, ''];
  if (portable && project.cwd) lines.splice(1, 0, `Project folder: ${project.cwd}`);
  const withSummary = byRecent.filter((s) => summaries[s.key]);
  const latest = byRecent.find((s) => s.transcript) || byRecent[0];
  const sum = latest && summaries[latest.key];
  const tool = latest && TOOL[latest.origin];
  lines.push(`Where things stand (last session ${day(latest?.lastActiveAt)}${tool ? ` in ${tool}` : ''}${latest ? `, “${clip(one(latest.displayTitle), 80)}”` : ''}):`);
  if (sum?.summary) lines.push(clip(one(sum.summary), 600));
  else if (latest?.lastPrompt) lines.push(`The last request was: “${clip(one(latest.lastPrompt), 300)}”`);
  else lines.push('No summary is available yet.');
  lines.push('');

  const open = [...new Set(withSummary.slice(0, 3).flatMap((s) => summaries[s.key].open || []).map(one))].slice(0, 6);
  if (open.length) lines.push('Still open:', ...open.map((x) => `- ${clip(x, 200)}`), '');
  const decisions = [...new Set(withSummary.slice(0, 5).flatMap((s) => summaries[s.key].decisions || []).map(one))].slice(0, 6);
  if (decisions.length) lines.push('Decisions made so far:', ...decisions.map((x) => `- ${clip(x, 200)}`), '');

  const files = [];
  for (const s of byRecent.slice(0, 3)) for (const f of s.filesTouched || []) if (!files.includes(f)) files.push(f);
  if (files.length) lines.push('Files changed recently:', ...files.slice(0, 10).map((f) => `- ${rel(f, project.cwd)}`), '');
  if (note) lines.push(`My latest note is in ${rel(note.path, project.cwd)} (written ${day(note.mtime)}). Read it first.`, '');

  if (portable) lines.push('These notes come from my earlier sessions on this project. You cannot see those conversations, so ask if something is unclear.', '');
  lines.push('Before changing anything, check the current state of these files, then tell me what you plan to do next.');
  return lines.join('\n');
}

/** For a project excluded in Settings › Privacy: nothing from its history goes into the brief. */
export function privateBrief(project, { portable = false } = {}) {
  return [`Continue work in this project: ${project.name}.`, ...(portable && project.cwd ? [`Project folder: ${project.cwd}`] : []), '',
    'Look at the current state of the project first, then tell me what you plan to do next.'].join('\n');
}

/** Files Claude edited in this project, newest first, with the sessions that touched them. */
export function projectOutputs(sessions, cwd) {
  const by = new Map();
  for (const s of sessions) {
    for (const f of s.filesTouched || []) {
      const o = by.get(f) || { path: f, rel: rel(f, cwd), inside: !!cwd && f !== rel(f, cwd), lastAt: 0, sessions: [] };
      o.lastAt = Math.max(o.lastAt, s.lastActiveAt);
      if (!o.sessions.includes(s.key)) o.sessions.push(s.key);
      by.set(f, o);
    }
  }
  return [...by.values()].sort((a, b) => b.lastAt - a.lastAt).map((o) => ({ ...o, name: path.basename(o.path) }));
}
