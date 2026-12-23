import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import fastifyWs from '@fastify/websocket';
import open from 'open';
import { Auth } from './auth.js';
import { Indexer } from './indexer.js';
import { TermManager, ptyAvailable, ptyLoadError, which } from './pty.js';
import { loadFileVersions, loadTranscriptEvents } from './sources/transcripts.js';
import { HandoffIndex } from './handoffIndex.js';
import { SearchIndex, TOOLS } from './search.js';
import { Summarizer } from './summarize.js';
import { readHandoffContent } from './sources/handoffs.js';
import { claudeDirs, orbitDir } from './config.js';
import { readAccount } from './sources/account.js';
import { readToolkit, McpStatus } from './sources/toolkit.js';
import { Archive } from './archive.js';
import { buildHandoff, handoffFileName, saveHandoff } from './export.js';
import { readJobs, runClaude, JobStatus, JOB_ID } from './sources/jobs.js';
import { readMemory, readMemoryFile, memoryMeta } from './sources/memory.js';
import { Remotes } from './remote.js';
import { readConfig, writeConfig } from './sources/handoffs.js';
import { withProvider, capabilitiesOf, providerOf, PROVIDERS } from './providers.js';
import { importChatGPT, removeImports } from './sources/chatgpt.js';
import { zstdAvailable } from './sources/codex.js';
import { Workbook } from './store.js';
import { usageReport } from './usage.js';
import { continuation, projectOutputs } from './continuation.js';
import { Exclusions } from './privacy.js';
import { EventCache, sessionEvidence, projectDecisions, hash } from './continuity.js';
import { overlaps } from './evidence.js';
import { suggestObjectives } from './objectives.js';
import { backupPath, diffLines, readSide } from './versions.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.join(here, '..', 'dist', 'web');
const REFRESH_MS = 4000;
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8')).version; } catch { return null; } })();
const ARCHIVE_MS = 10 * 60 * 1000;

export async function startServer({ port = 4777, openBrowser = true } = {}) {
  const auth = new Auth();
  const archive = new Archive();
  // Orbit's own record of what the user tells it (accepted, reviewed, decisions…). Used from 2.0 Phase 1.
  const workbook = new Workbook(path.join(orbitDir, 'workbook'));
  const indexer = new Indexer(archive);
  const remotes = new Remotes();
  /** A session from this computer or from a remote machine. */
  const getSession = (key) => indexer.get(String(key || '')) || remotes.find(String(key || ''));
  const terms = new TermManager();
  await indexer.refresh();
  const handoffs = new HandoffIndex(indexer);
  handoffs.scan();
  const summaries = new Summarizer(indexer);
  const search = new SearchIndex(indexer, handoffs, summaries);
  summaries.onChange = () => { search.builtAt = 0; };
  // "Don't send to AI" projects: never sent to Claude for summaries, never copied into a new session's brief.
  // Search stays complete: it is local and yours.
  const exclusions = new Exclusions(workbook);
  summaries.isExcluded = (cwd) => exclusions.has(cwd);
  archive.onChange = () => { indexer.refresh().then(() => { search.builtAt = 0; }).catch(() => {}); };
  search.refresh();

  const app = Fastify({ logger: false, bodyLimit: 1024 * 1024 });
  // Raw uploads (a ChatGPT export) arrive as bytes; only routes that raise bodyLimit accept large ones.
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (req, body, done) => done(null, body));
  await app.register(fastifyCookie);
  await app.register(fastifyWs);

  // ---- security gate -------------------------------------------------------
  app.addHook('onRequest', async (req, reply) => {
    if (!auth.allowedHost(req.headers.host)) return reply.code(403).send('Bad host');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Content-Security-Policy', [
      "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:",
      "font-src 'self' data:", `connect-src 'self' ws://127.0.0.1:${auth.port} ws://localhost:${auth.port}`,
      "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'",
    ].join('; '));
    const url = req.url;
    const guarded = url.startsWith('/api') || url.startsWith('/ws');
    if (!guarded) return;
    if (!auth.allowedOrigin(req.headers.origin)) return reply.code(403).send({ error: 'Bad origin' });
    if (!auth.valid(req.cookies)) return reply.code(401).send({ error: 'Not signed in. Open Orbit from the link in your terminal.' });
    if (req.method !== 'GET' && req.headers['x-orbit'] !== '1') return reply.code(403).send({ error: 'Missing X-Orbit header' });
  });

  app.get('/auth', async (req, reply) => {
    const sid = auth.exchange(req.query.t);
    if (!sid) return reply.code(403).type('text/html').send(page('This sign-in link was already used. Run <code>orbit</code> in your terminal to get a fresh one.'));
    reply.setCookie(auth.cookieName, sid, { httpOnly: true, sameSite: 'strict', path: '/', maxAge: auth.ttlSeconds });
    return reply.redirect('/');
  });

  // ---- data ---------------------------------------------------------------
  app.get('/api/index', async () => ({
    ...indexer.state,
    ...mergeRemote(indexer.state, remotes),
    machines: remotes.status(),
    terminal: { available: ptyAvailable(), error: ptyLoadError(), claude: !!which('claude') },
    retention: readRetention(),
    demo: !!process.env.ORBIT_DEMO,
    headlines: summaries.headlines(),
    archive: archive.status(),
    account: claudeDirs()[0] ? readAccount(claudeDirs()[0]) : null,
    home: process.env.ORBIT_DISPLAY_HOME || os.homedir(),
    version: VERSION,
  }));

  app.get('/api/session', async (req, reply) => {
    const s = getSession(req.query.key);
    if (!s) return reply.code(404).send({ error: 'Session not found' });
    if (s.machine) {
      try { return await remotes.detail(s); } catch (e) { return reply.code(502).send({ error: `Couldn't read it from ${s.machine}: ${e.message}` }); }
    }
    const events = s.transcript ? await loadTranscriptEvents(s.transcript) : null;
    const { configDir, ...rest } = s;
    return { ...withProvider(rest), transcript: !!s.transcript, transcriptPath: s.transcript, events, summary: summaries.get(s) };
  });

  // ---- 2.0 additions (existing /api routes stay unchanged) ---------------------------
  // Usage meter: what you used, where it went; never a guess at the provider's limit.
  app.get('/api/v2/usage', async () => {
    const names = new Map(indexer.state.projects.map((p) => [p.cwd || '', p.name]));
    const t = workbook.get('prefs', 'usage-thresholds') || {};
    // Claude's meter counts Claude only. Other tools have their own limits, so they are reported beside it, never added in.
    const all = indexer.all();
    const report = usageReport(all.filter((s) => !['codex', 'chatgpt'].includes(providerOf(s))), { thresholds: { fiveHour: t.fiveHour, week: t.week }, names });
    const weekStart = Math.floor(Date.now() / 3600000) - 167;
    const codex = all.filter((s) => providerOf(s) === 'codex').reduce((n, s) => n + (s.usage || []).filter(([h]) => h >= weekStart).reduce((m, u) => m + u[2], 0), 0);
    report.otherTools = codex ? [{ provider: 'codex', label: 'Codex', weekTokens: codex, note: 'Recorded in Codex\'s own session files. Counted separately: Codex has its own limits at OpenAI.' }] : [];
    return report;
  });
  app.get('/api/v2/prefs', async () => ({ usageThresholds: pickThresholds(workbook.get('prefs', 'usage-thresholds')) }));
  app.post('/api/v2/prefs', async (req, reply) => {
    const u = req.body?.usageThresholds;
    if (!u || typeof u !== 'object') return reply.code(400).send({ error: 'Nothing to save' });
    const ok = (v) => v == null || (Number.isFinite(v) && v > 0 && v < 1e12);
    if (!ok(u.fiveHour) || !ok(u.week)) return reply.code(400).send({ error: 'Thresholds must be positive numbers of tokens' });
    workbook.put('prefs', { id: 'usage-thresholds', fiveHour: u.fiveHour ?? null, week: u.week ?? null });
    return { usageThresholds: pickThresholds(workbook.get('prefs', 'usage-thresholds')) };
  });
  // "What changed since you last looked": a review mark plus per-item acknowledgements.
  app.get('/api/v2/reviews', async () => {
    let mark = workbook.get('prefs', 'review-mark');
    // First visit: show the last day, not the whole history and not nothing.
    if (!mark) mark = workbook.put('prefs', { id: 'review-mark', since: Date.now() - 24 * 3600e3 });
    const acks = {};
    for (const r of workbook.list('reviews')) acks[r.id] = r.at;
    return { since: mark.since, acks };
  });
  app.post('/api/v2/reviews', async (req, reply) => {
    const b = req.body || {};
    if (b.all === true) {
      workbook.put('prefs', { id: 'review-mark', since: Date.now() });
      for (const r of workbook.list('reviews')) workbook.del('reviews', r.id);
      return { ok: true };
    }
    const keys = Array.isArray(b.keys) ? b.keys.filter((k) => typeof k === 'string' && k.length < 300).slice(0, 500) : [];
    if (!keys.length) return reply.code(400).send({ error: 'No items to mark as seen' });
    for (const k of keys) workbook.put('reviews', { id: k });
    return { ok: true };
  });

  // One project's page: sessions, where it stands, outputs, knowledge, usage, and how to continue.
  app.get('/api/v2/project', async (req, reply) => {
    const cwd = String(req.query.cwd || '');
    const project = indexer.state.projects.find((p) => p.cwd === cwd);
    if (!cwd || !project) return reply.code(404).send({ error: 'Project not found' });
    const full = indexer.all().filter((x) => x.cwd === cwd);
    const excluded = exclusions.has(cwd);
    const light = indexer.state.sessions.filter((x) => x.cwd === cwd);
    const sums = {};
    for (const x of full) { const sm = summaries.get(x); if (sm) sums[x.key] = sm; }
    const notes = (handoffs.state().items || []).filter((h) => h.project === cwd);
    const group = memory().groups.find((g) => g.cwd === cwd) || null;
    // Claude usage only, like the meter; Codex tokens in this project are reported beside it.
    const u = usageReport(full.filter((x) => providerOf(x) !== 'codex'), { names: new Map([[cwd, project.name]]) });
    const cu = usageReport(full.filter((x) => providerOf(x) === 'codex'));
    return {
      project, sessions: light, summaries: sums, notes,
      memory: group ? { instructions: group.instructions, notes: group.notes, index: group.index } : null,
      usage: { week: u.week.tokens, fiveHour: u.fiveHour.tokens, byModel: u.week.byModel, cacheReads: u.week.cacheReads, codexWeek: cu.week.tokens },
      outputs: projectOutputs(full, cwd).slice(0, 300),
      excluded,
      continuation: continuation({ project, sessions: full.map(withProvider), summaries: sums, notes, excluded }),
    };
  });

  // Privacy: which projects are never sent to AI (summaries and continuation briefs).
  // ---- Phase 5: other tools ------------------------------------------------------------
  // What Orbit reads besides Claude Code, and what it can (and cannot) do with each.
  const sourcesState = () => {
    const src = indexer.state.sources || {};
    const matrix = Object.values(PROVIDERS).map((p) => ({ ...p, capabilities: capabilitiesOf({ origin: p.id === 'claude-desktop' ? 'desktop' : p.id === 'claude-code' ? 'cli' : p.id, machine: p.id === 'remote' ? 'x' : null, transcript: 'x', tokens: p.id === 'chatgpt' ? null : {}, resumable: p.id !== 'claude-desktop' }) }));
    return { codex: { ...(src.codex || { found: false, enabled: true }), dir: undefined, zstd: zstdAvailable }, chatgpt: src.chatgpt || { conversations: 0 }, providers: matrix };
  };
  app.get('/api/v2/sources', async () => sourcesState());
  app.post('/api/v2/sources', async (req, reply) => {
    const { codex } = req.body || {};
    if (typeof codex !== 'boolean') return reply.code(400).send({ error: 'Say whether to read Codex sessions' });
    writeConfig({ sources: { ...(readConfig().sources || {}), codex } });
    await indexer.refresh(); search.builtAt = 0;
    return sourcesState();
  });
  // ChatGPT export: the file the person chose, sent as raw bytes. Parsed here, kept under ~/.orbit only.
  app.post('/api/v2/import/chatgpt', { bodyLimit: 512 * 1024 * 1024 }, async (req, reply) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) return reply.code(400).send({ error: 'Choose your ChatGPT export (the .zip, or conversations.json from inside it).' });
    try {
      const r = importChatGPT(req.body);
      await indexer.refresh(); search.builtAt = 0;
      return { ...r, sources: sourcesState() };
    } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
  app.post('/api/v2/import/chatgpt/remove', async (req, reply) => {
    if (req.body?.confirm !== true) return reply.code(400).send({ error: 'Confirm first' });
    const r = removeImports();
    await indexer.refresh(); search.builtAt = 0;
    return { ...r, sources: sourcesState() };
  });

  app.get('/api/v2/privacy', async () => ({ exclusions: exclusions.list() }));
  app.post('/api/v2/privacy', async (req, reply) => {
    const b = req.body || {};
    const cwd = String(b.cwd || '');
    if (b.excluded && !indexer.state.projects.some((p) => p.cwd === cwd)) return reply.code(400).send({ error: 'Pick one of your projects' });
    try { exclusions.set(cwd, !!b.excluded); } catch (e) { return reply.code(400).send({ error: e.message }); }
    search.builtAt = 0;
    return { exclusions: exclusions.list() };
  });
  // Delete Orbit's own copies of sessions (never Claude Code's files). The UI confirms first; so does the API.
  app.post('/api/v2/archive/forget', async (req, reply) => {
    const b = req.body || {};
    if (b.confirm !== true) return reply.code(400).send({ error: 'Confirm before deleting Orbit\'s copies' });
    const pick = Array.isArray(b.keys) ? b.keys.map((k) => indexer.get(String(k))).filter(Boolean)
      : b.project ? indexer.all().filter((s) => s.cwd === String(b.project)) : [];
    const mine = pick.filter((s) => s.archive && !s.machine);
    if (!mine.length) return reply.code(404).send({ error: 'Orbit has no copies of these sessions' });
    const byDir = new Map();
    for (const s of mine) { const d = s.configDir || claudeDirs()[0]; if (!byDir.has(d)) byDir.set(d, []); byDir.get(d).push(s.id); }
    const out = { sessions: 0, files: 0, bytes: 0 };
    for (const [d, ids] of byDir) { const r = archive.forget(ids, d); out.sessions += r.sessions; out.files += r.files; out.bytes += r.bytes; }
    await indexer.refresh();
    search.builtAt = 0;
    return out;
  });

  // ---- Phase 4: continuity ---------------------------------------------------------------
  const events4 = new EventCache();
  const claudeDirOf = (s) => s.configDir || path.resolve(path.dirname(s.transcript), '..', '..');
  // Outcomes with evidence labels, decisions with sources, checks run, and an outline of your requests.
  app.get('/api/v2/session/evidence', async (req, reply) => {
    const s = indexer.get(String(req.query.key || ''));
    if (!s) return reply.code(404).send({ error: 'Session not found' });
    const events = s.transcript ? await events4.get(s.transcript) : null;
    return sessionEvidence(s, events, summaries.get(s), workbook);
  });
  app.post('/api/v2/outcomes', async (req, reply) => {
    const { key, text, state } = req.body || {};
    const s = indexer.get(String(key || ''));
    if (!s || typeof text !== 'string') return reply.code(400).send({ error: 'Unknown outcome' });
    const id = `${s.key}:${hash(text)}`;
    if (state === 'accepted' || state === 'needs-review') workbook.put('outcomes', { id, key: s.key, text: text.slice(0, 300), state });
    else if (state == null) { if (workbook.get('outcomes', id)) workbook.del('outcomes', id); }
    else return reply.code(400).send({ error: 'Unknown state' });
    return { ok: true };
  });
  app.get('/api/v2/project/decisions', async (req, reply) => {
    const cwd = String(req.query.cwd || '');
    if (!indexer.state.projects.some((p) => p.cwd === cwd)) return reply.code(404).send({ error: 'Project not found' });
    const full = indexer.all().filter((x) => x.cwd === cwd);
    const sums = {};
    for (const x of full) { const sm = summaries.get(x); if (sm) sums[x.key] = sm; }
    return projectDecisions({ cwd, sessions: full, summaries: sums, workbook, cache: events4 });
  });
  app.post('/api/v2/decisions', async (req, reply) => {
    const { id, cwd, text, action, correction, supersededBy } = req.body || {};
    if (typeof id !== 'string' || !/^[0-9a-f]{12}:[0-9a-f]{12}$/.test(id) || typeof cwd !== 'string' || id.split(':')[0] !== hash(cwd)) return reply.code(400).send({ error: 'Unknown decision' });
    if (action === 'reset') { if (workbook.get('decisions', id)) workbook.del('decisions', id); return { ok: true }; }
    const base = { id, cwd, text: String(text || '').slice(0, 300) };
    if (action === 'accept') workbook.put('decisions', { ...base, state: 'accepted' });
    else if (action === 'supersede') workbook.put('decisions', { ...base, state: 'superseded', supersededBy: typeof supersededBy === 'string' ? supersededBy.slice(0, 40) : null });
    else if (action === 'correct') {
      if (typeof correction !== 'string' || !correction.trim()) return reply.code(400).send({ error: 'Write the corrected decision' });
      workbook.put('decisions', { ...base, state: 'corrected', correction: correction.trim().slice(0, 500) });
    } else return reply.code(400).send({ error: 'Unknown action' });
    return { ok: true };
  });
  // Compare one saved version of a file with the next saved version (or the file as it is now).
  app.get('/api/v2/session/compare', async (req, reply) => {
    const s = indexer.get(String(req.query.key || ''));
    if (!s || s.machine || !s.transcript || !capabilitiesOf(s).versions) return reply.code(404).send({ error: 'Session not found' });
    const file = String(req.query.path || ''), version = Number(req.query.version);
    const claudeDir = claudeDirOf(s);
    const all = (await loadFileVersions(s.transcript, { sessionId: s.id, claudeDir })).filter((v) => v.path === file);
    const i = all.findIndex((v) => v.version === version);
    if (i < 0) return reply.code(404).send({ error: 'Claude Code has no such version' });
    const from = readSide(backupPath(claudeDir, s.id, all[i].backup) || '');
    const next = all[i + 1];
    const abs = path.isAbsolute(file) ? file : path.join(s.cwd || '', file);
    const to = next ? readSide(backupPath(claudeDir, s.id, next.backup) || '') : readSide(abs);
    const toLabel = next ? `Version ${next.version}` : 'The file now';
    const diff = from.text != null && to.text != null ? diffLines(from.text, to.text) : null;
    const accepted = workbook.get('accepted-versions', `${s.key}:${hash(file)}`);
    return { path: file, from: { label: `Version ${version}`, at: all[i].at, ...from }, to: { label: toLabel, at: next?.at ?? null, ...to }, diff, accepted: accepted ? { version: accepted.version, at: accepted.at } : null };
  });
  app.post('/api/v2/versions/accept', async (req, reply) => {
    const { key, path: file, version } = req.body || {};
    const s = indexer.get(String(key || ''));
    if (!s || typeof file !== 'string' || !capabilitiesOf(s).versions) return reply.code(400).send({ error: 'Unknown file' });
    const id = `${s.key}:${hash(file)}`;
    if (version == null) { if (workbook.get('accepted-versions', id)) workbook.del('accepted-versions', id); return { ok: true }; }
    if (!Number.isFinite(version) && version !== 'now') return reply.code(400).send({ error: 'Unknown version' });
    workbook.put('accepted-versions', { id, key: s.key, path: file, version });
    return { ok: true };
  });
  // Objectives: groups of sessions that are one piece of work. Suggested by Orbit, confirmed by you.
  app.get('/api/v2/project/objectives', async (req, reply) => {
    const cwd = String(req.query.cwd || '');
    if (!indexer.state.projects.some((p) => p.cwd === cwd)) return reply.code(404).send({ error: 'Project not found' });
    const known = workbook.list('objectives').filter((r) => r.cwd === cwd);
    const sessions = indexer.all().filter((x) => x.cwd === cwd && !x.machine);
    return { suggested: suggestObjectives(sessions, { known }), confirmed: known.filter((r) => r.state === 'confirmed').map(({ op, ...r }) => r) };
  });
  app.post('/api/v2/objectives', async (req, reply) => {
    const { action, id, cwd, name, sessions } = req.body || {};
    if (typeof id !== 'string' || !/^[0-9a-f]{12}$/.test(id) || !indexer.state.projects.some((p) => p.cwd === cwd)) return reply.code(400).send({ error: 'Unknown objective' });
    if (action === 'delete') { if (workbook.get('objectives', id)) workbook.del('objectives', id); return { ok: true }; }
    const keys = Array.isArray(sessions) ? sessions.map(String).filter((k) => indexer.get(k)?.cwd === cwd).slice(0, 50) : [];
    if (action === 'dismiss') { workbook.put('objectives', { id, cwd, state: 'dismissed', sessions: keys }); return { ok: true }; }
    if (action === 'confirm' || action === 'rename') {
      const prev = workbook.get('objectives', id);
      const title = String(name || prev?.name || '').trim().slice(0, 120);
      if (!title) return reply.code(400).send({ error: 'Give the objective a name' });
      if (!keys.length && !prev) return reply.code(400).send({ error: 'Pick its sessions' });
      workbook.put('objectives', { id, cwd, state: 'confirmed', name: title, sessions: keys.length ? keys : prev.sessions });
      return { ok: true };
    }
    return reply.code(400).send({ error: 'Unknown action' });
  });

  // Files two sessions edited within a day of each other (one may overwrite the other).
  app.get('/api/v2/overlaps', async (req) => {
    const cwd = req.query.cwd ? String(req.query.cwd) : null;
    return { overlaps: overlaps(indexer.all().filter((x) => !x.machine && (!cwd || x.cwd === cwd))) };
  });

  // ---- 2.0 read-only additions ---------------------------------------------------------
  // Earlier versions of files Claude edited in a session, from Claude Code's file history (index only).
  app.get('/api/v2/session/versions', async (req, reply) => {
    const s = getSession(req.query.key);
    if (!s) return reply.code(404).send({ error: 'Session not found' });
    if (s.machine || !s.transcript || !capabilitiesOf(s).versions) return { versions: [] };
    const claudeDir = s.configDir || path.resolve(path.dirname(s.transcript), '..', '..');
    return { versions: await loadFileVersions(s.transcript, { sessionId: s.id, claudeDir }) };
  });

  // ---- export a session as a handoff note -----------------------------------------
  const handoffFor = async (key) => {
    const s = indexer.get(String(key || ''));
    if (!s) return null;
    const events = s.transcript ? await loadTranscriptEvents(s.transcript) : null;
    return { s, markdown: buildHandoff(s, { events, summary: summaries.get(s), home: process.env.ORBIT_DISPLAY_HOME || os.homedir() }) };
  };
  app.get('/api/session/handoff', async (req, reply) => {
    const h = await handoffFor(req.query.key);
    if (!h) return reply.code(404).send({ error: 'Session not found' });
    return { markdown: h.markdown, fileName: handoffFileName(h.s), folder: h.s.cwdExists ? h.s.cwd : null };
  });
  app.post('/api/session/handoff', async (req, reply) => {
    const h = await handoffFor(req.body && req.body.key);
    if (!h) return reply.code(404).send({ error: 'Session not found' });
    if (!h.s.cwdExists || !knownFolder(indexer, h.s.cwd)) return reply.code(400).send({ error: 'The session\'s folder no longer exists' });
    try {
      const file = saveHandoff(h.s.cwd, handoffFileName(h.s), h.markdown);
      handoffs.scan();
      return { path: file };
    } catch (e) { return reply.code(500).send({ error: e.message }); }
  });

  // ---- background jobs ----------------------------------------------------------
  const jobStatus = new JobStatus();
  const allJobs = (opts) => claudeDirs().flatMap((d) => readJobs(d, opts));
  const findJob = (id) => (JOB_ID.test(String(id)) ? allJobs({ timeline: true }).find((j) => j.id === id) : null);
  const jobView = (j, live) => {
    const { configDir, ...rest } = j;
    const sess = j.sessionId ? indexer.get(j.sessionId) : null;
    return { ...rest, live: live[j.id] || null, sessionKey: sess ? sess.key : null };
  };
  app.get('/api/jobs', async (req) => {
    const live = req.query.fresh ? await jobStatus.get(0) : await jobStatus.get();
    return { jobs: allJobs().map((j) => jobView(j, live)), available: !!which('claude') };
  });
  app.get('/api/job', async (req, reply) => {
    const j = findJob(req.query.id);
    if (!j) return reply.code(404).send({ error: 'Background session not found' });
    return jobView(j, await jobStatus.get());
  });
  app.post('/api/jobs/:id/:action', async (req, reply) => {
    const j = findJob(req.params.id);
    if (!j) return reply.code(404).send({ error: 'Background session not found' });
    const action = req.params.action;
    try {
      if (action === 'logs') return { text: (await runClaude(['logs', j.id])).slice(-60000) };
      if (action === 'stop') { await runClaude(['stop', j.id]); jobStatus.invalidate(); return { ok: true }; }
      if (action === 'rm') { await runClaude(['rm', j.id]); jobStatus.invalidate(); return { ok: true }; }
      return reply.code(400).send({ error: 'Unknown action' });
    } catch (e) { return reply.code(500).send({ error: e.message }); }
  });
  app.post('/api/jobs', async (req, reply) => {
    const { cwd, prompt } = req.body || {};
    if (typeof prompt !== 'string' || !prompt.trim()) return reply.code(400).send({ error: 'Say what the background session should do' });
    if (cwd && !knownFolder(indexer, cwd)) return reply.code(400).send({ error: 'Unknown folder' });
    try {
      const out = await runClaude(['--bg', prompt.slice(0, 8000)], { cwd: cwd || os.homedir(), timeout: 60000 });
      jobStatus.invalidate();
      return { ok: true, output: out.trim().slice(0, 2000) };
    } catch (e) { return reply.code(500).send({ error: e.message }); }
  });

  // ---- remote machines -------------------------------------------------------------
  app.get('/api/machines', async () => remotes.status());
  app.post('/api/machines', async (req, reply) => {
    try { remotes.add(req.body || {}); return remotes.status(); } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
  app.post('/api/machines/:name/refresh', async (req) => { await remotes.refresh(req.params.name).catch(() => {}); return remotes.status(); });
  app.delete('/api/machines/:name', async (req) => { remotes.remove(req.params.name); return remotes.status(); });

  // ---- cloud sessions (claude.ai/code) -------------------------------------------------
  app.get('/api/cloud', async () => ({ recent: (readConfig().cloud || []).slice(0, 30), claude: !!which('claude') }));

  // ---- memory ----------------------------------------------------------------------
  const memory = () => {
    const enc = new Map();
    for (const s of indexer.byKey.values()) if (s.transcript && s.cwd && s.cwdConfidence === 'high' && providerOf(s) === 'claude-code') enc.set(path.basename(path.dirname(s.transcript)), s.cwd);
    return readMemory(claudeDirs(), indexer.state.projects.map((p) => p.cwd).filter(Boolean), enc);
  };
  app.get('/api/memory', async () => {
    const { groups } = memory();
    return { groups: groups.map(({ dir, ...g }) => g) };
  });
  app.get('/api/memory/file', async (req, reply) => {
    const f = memory().files.find((x) => x.id === String(req.query.id || ''));
    const text = f ? readMemoryFile(f.path) : null;
    if (text == null) return reply.code(404).send({ error: 'File not found or too large to show' });
    return { ...f, body: f.kind === 'memory' ? memoryMeta(text).body : text };
  });

  // ---- search ---------------------------------------------------------------
  const KINDS = new Set(['title', 'summary', 'prompt', 'reply', 'handoff', 'plan']);
  // Project search: projects whose sessions, notes or summaries mention the words, with why they matched.
  app.get('/api/v2/projects/search', async (req) => {
    await search.ensure();
    return search.projects({ q: String(req.query.q || '').slice(0, 200) });
  });
  app.get('/api/search', async (req) => {
    await search.ensure();
    const q = String(req.query.q || '').slice(0, 500);
    const kinds = String(req.query.kinds || '').split(',').filter((k) => KINDS.has(k));
    const since = Number(req.query.since) || 0;
    const cwd = req.query.cwd ? String(req.query.cwd) : null;
    const tool = TOOLS.has(String(req.query.tool)) ? String(req.query.tool) : null;
    return search.search({ q, kinds, cwd, since, tool });
  });

  // ---- toolkit -----------------------------------------------------------------
  const mcpStatus = new McpStatus();
  app.get('/api/toolkit', async () => {
    const dir = claudeDirs()[0];
    const tk = dir ? readToolkit(dir, indexer.state.projects.map((p) => p.cwd)) : { plugins: [], skills: [], mcp: [], hooks: [], connectors: [], projects: [] };
    // Connectors the live check saw but the profile never listed (e.g. ones that still need sign-in).
    const known = new Set(tk.connectors.map((c) => c.id));
    for (const n of Object.keys(mcpStatus.items)) if (n.startsWith('claude.ai ') && !known.has(n)) tk.connectors.push({ name: n.slice(10), id: n });
    // Servers Claude Code reported that the file scan didn't find (it looks in more places than Orbit reads).
    const have = new Set(tk.mcp.map((m) => (m.scope === 'plugin' ? `plugin:${m.plugin}:${m.name}` : m.name)));
    for (const n of Object.keys(mcpStatus.items)) {
      if (!n.startsWith('claude.ai ') && !have.has(n)) tk.mcp.push({ name: n.replace(/^plugin:[^:]+:/, ''), scope: 'detected', transport: '', target: null });
    }
    return { ...tk, status: mcpStatus.state() };
  });
  app.post('/api/toolkit/check', async () => mcpStatus.check(os.homedir()));

  // ---- summaries --------------------------------------------------------------
  app.get('/api/summaries', async () => {
    const c = summaries.candidates();
    return { ...summaries.status(), missing: c.keys.length, estTokens: c.estTokens };
  });
  app.post('/api/summaries/settings', async (req) => summaries.configure(req.body || {}));
  app.post('/api/summaries/run', async (req, reply) => {
    const b = req.body || {};
    const keys = b.all ? summaries.candidates().keys : Array.isArray(b.keys) ? b.keys.map(String).slice(0, 1000) : [];
    try { return { added: summaries.enqueue(keys), ...summaries.status() }; } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
  app.post('/api/summaries/cancel', async () => { summaries.cancel(); return summaries.status(); });

  // ---- archive -------------------------------------------------------------
  app.get('/api/archive', async () => archive.status());
  app.post('/api/archive/settings', async (req) => { const r = archive.configure(req.body || {}); if (r.enabled) archive.sync(); return archive.status(); });
  app.post('/api/archive/sync', async () => archive.sync({ force: true }));
  app.post('/api/archive/restore', async (req, reply) => {
    const b = req.body || {};
    try {
      if (b.all) { const r = await archive.restoreAll(); await indexer.refresh(); return r; }
      const s = indexer.get(String(b.key || ''));
      if (!s || !s.archive) return reply.code(404).send({ error: 'This session is not in the archive' });
      const r = await archive.restore(s.id, s.configDir || undefined);
      await indexer.refresh();
      return r;
    } catch (e) { return reply.code(500).send({ error: e.message }); }
  });

  // ---- handoffs ------------------------------------------------------------
  app.get('/api/handoffs', async () => handoffs.state());

  app.post('/api/handoffs/roots', async (req, reply) => {
    const roots = req.body && req.body.roots;
    if (!Array.isArray(roots) || roots.length > 200) return reply.code(400).send({ error: 'Send a list of folders' });
    handoffs.setRoots(roots);
    return handoffs.state();
  });

  app.post('/api/handoffs/rescan', async () => { await indexer.refresh(); return handoffs.scan(); });

  app.get('/api/handoff', async (req, reply) => {
    const h = handoffs.get(String(req.query.id || ''));
    if (!h) return reply.code(404).send({ error: 'Handoff not found. It may have been moved; rescan.' });
    const content = readHandoffContent(h.path);
    if (content == null) return reply.code(410).send({ error: 'File is gone or too large to show.' });
    return { ...h, content };
  });

  // ---- terminals ------------------------------------------------------------
  app.get('/api/terminals', async () => terms.list());

  app.post('/api/terminals', async (req, reply) => {
    const { mode, key, cwd, prompt } = req.body || {};
    try {
      if (mode === 'resume') {
        const s = getSession(key);
        // Two Claude processes writing one session corrupts it: never resume one that is still running.
        if (s && s.live) return reply.code(409).send({ error: 'This session is still running in another terminal. Answer it there, or wait until it ends.' });
        if (s && s.machine) {
          if (!s.resumable) return reply.code(400).send({ error: 'This session cannot be resumed.' });
          return terms.create({ mode: 'ssh', args: remotes.resumeArgs(s), title: `${s.machine} · ${shortTitle(s)}` });
        }
        if (!s || !s.resumable) return reply.code(400).send({ error: 'This session cannot be resumed (transcript gone or folder missing).' });
        // Deleted by Claude Code but kept by Orbit: put it back first, then resume as usual.
        if (s.archive?.state === 'only') { await archive.restore(s.id, s.configDir || undefined); await indexer.refresh(); }
        return terms.create({ mode, sessionId: s.id, cwd: s.cwd, title: shortTitle(s) });
      }
      if (mode === 'handoff') {
        const h = handoffs.get(String(req.body.id || ''));
        if (!h) return reply.code(400).send({ error: 'Unknown handoff' });
        const dir = h.project && fs.existsSync(h.project) ? h.project : h.dir;
        const rel = path.relative(dir, h.path) || h.path;
        const prompt = `Read the handoff note at ${JSON.stringify(rel)} and continue the work it describes. `
          + 'Start by summarizing where things stand and the next steps in a few lines, then ask me which to do first.';
        return terms.create({ mode: 'new', cwd: dir, prompt, title: `handoff · ${path.basename(dir)}` });
      }
      if (mode === 'cloud') {
        const { action, ref, prompt: desc } = req.body;
        let args, title;
        if (action === 'new') {
          if (typeof desc !== 'string' || !desc.trim()) return reply.code(400).send({ error: 'Describe the task for the cloud session' });
          args = ['--cloud', desc.slice(0, 4000)]; title = `cloud · ${desc.slice(0, 20)}`;
        } else if (action === 'attach' || action === 'teleport') {
          const r = cloudRef(ref);
          if (!r) return reply.code(400).send({ error: 'Paste a claude.ai/code link or a session id' });
          args = action === 'attach' ? ['--cloud', r] : ['--teleport', r]; title = `${action === 'attach' ? 'cloud' : 'teleport'} · ${r.slice(-8)}`;
        } else return reply.code(400).send({ error: 'Unknown cloud action' });
        if (cwd && !knownFolder(indexer, cwd)) return reply.code(400).send({ error: 'Unknown folder' });
        rememberCloud({ action, ref: action === 'new' ? null : cloudRef(ref), title: action === 'new' ? desc.slice(0, 200) : null, cwd: cwd || null });
        return terms.create({ mode: 'claude', cwd, args, title });
      }
      if (mode === 'attach') {
        const j = findJob(req.body.id);
        if (!j) return reply.code(400).send({ error: 'Unknown background session' });
        return terms.create({ mode: 'claude', cwd: j.cwd, args: ['attach', j.id], title: `bg · ${(j.name || j.id).slice(0, 24)}` });
      }
      if (mode === 'new' || mode === 'shell') {
        // A folder Claude Code has used, or (first run, nothing used yet) any existing folder inside your home folder.
        if (cwd && !knownFolder(indexer, cwd) && !folderInHome(cwd)) return reply.code(400).send({ error: 'Pick a folder inside your home folder' });
        return terms.create({ mode, cwd, prompt: typeof prompt === 'string' ? prompt.slice(0, 8000) : undefined,
          title: `${mode === 'shell' ? 'shell' : 'claude'} · ${cwd ? path.basename(cwd) : '~'}` });
      }
      return reply.code(400).send({ error: 'Unknown mode' });
    } catch (e) {
      return reply.code(500).send({ error: e.message });
    }
  });

  app.delete('/api/terminals/:id', async (req) => { terms.close(req.params.id); return { ok: true }; });

  // Reply box: the user's own words, sent to an agent running in one of Orbit's terminals.
  app.post('/api/terminals/:id/reply', async (req, reply) => {
    const t = terms.get(req.params.id);
    if (!t) return reply.code(404).send({ error: 'That agent is not running in Orbit.' });
    const { text, key } = req.body || {};
    try {
      if (typeof key === 'string') {
        if (!/^([1-9]|escape)$/.test(key)) return reply.code(400).send({ error: 'Unknown key' });
        t.key(key);
      } else {
        if (typeof text !== 'string' || !text.trim() || text.length > 20000) return reply.code(400).send({ error: 'Write a reply first (up to 20,000 characters).' });
        t.reply(text.replace(/\x1b/g, ''));
      }
    } catch (e) { return reply.code(409).send({ error: e.message }); }
    return { ok: true };
  });
  // The visible end of the terminal as plain text (used to spot "Do you want to proceed?" choices).
  app.get('/api/terminals/:id/screen', async (req, reply) => {
    const t = terms.get(req.params.id);
    if (!t) return reply.code(404).send({ error: 'That agent is not running in Orbit.' });
    return { text: t.screen(), exited: t.exited };
  });

  app.get('/ws/term/:id', { websocket: true }, (socket, req) => {
    const t = terms.get(req.params.id);
    if (!t) return socket.close(4404, 'no such terminal');
    t.attach(socket);
  });

  // ---- actions ---------------------------------------------------------------
  app.post('/api/reveal', async (req, reply) => {
    const hid = req.body && req.body.handoff;
    const h = hid ? handoffs.get(String(hid)) : null;
    const mid = req.body && req.body.memory;
    const mf = mid ? memory().files.find((x) => x.id === String(mid)) : null;
    const p = h ? h.dir : mf ? path.dirname(mf.path) : req.body && req.body.path;
    if (typeof p !== 'string' || (!h && !mf && !knownFolder(indexer, p)) || !fs.existsSync(p)) return reply.code(400).send({ error: 'Unknown folder' });
    await open(p);
    return { ok: true };
  });

  app.post('/api/retention', async (req, reply) => {
    const days = Number(req.body && req.body.days);
    if (!Number.isInteger(days) || days < 30 || days > 3650) return reply.code(400).send({ error: 'Pick between 30 and 3650 days' });
    try { return writeRetention(days); } catch (e) { return reply.code(500).send({ error: e.message }); }
  });

  // ---- UI -----------------------------------------------------------------
  if (fs.existsSync(webDir)) {
    await app.register(fastifyStatic, { root: webDir, index: false, wildcard: false });
    app.get('/*', async (req, reply) => {
      if (!auth.valid(req.cookies)) return reply.type('text/html').send(page('Open Orbit from the link printed in your terminal (or run <code>orbit</code> again).'));
      return reply.sendFile('index.html');
    });
  } else {
    app.get('/', async (req, reply) => reply.type('text/html').send(page('UI not built. Run <code>npm run build</code>.')));
  }

  // ---- listen ----------------------------------------------------------------
  let bound = 0;
  for (let p = port; p < port + 20 && !bound; p++) {
    try { await app.listen({ host: '127.0.0.1', port: p }); bound = p; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  if (!bound) throw new Error(`No free port in ${port}-${port + 19}`);
  auth.setPort(bound);

  const timer = setInterval(() => indexer.refresh().then(() => handoffs.link()).catch(() => {}), REFRESH_MS);
  archive.sync().catch(() => {});
  remotes.start();
  const archTimer = setInterval(() => archive.sync().catch(() => {}), ARCHIVE_MS);
  const shutdown = () => { clearInterval(timer); clearInterval(archTimer); remotes.stop(); terms.closeAll(); app.close().finally(() => process.exit(0)); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  const url = auth.bootUrl();
  console.log(`\n  Orbit is running → http://127.0.0.1:${bound}`);
  console.log(`  ${indexer.state.sessions.length} sessions in ${indexer.state.projects.length} folders`);
  if (!ptyAvailable()) console.log(`  Terminal disabled: ${ptyLoadError()}`);
  console.log(`\n  Sign-in link (one use): ${url}\n`);
  if (openBrowser) open(url).catch(() => {});
  return { app, port: bound, auth };
}

/** Local + remote sessions and folders in one list, newest first, live first. */
function pickThresholds(t) { return { fiveHour: t?.fiveHour ?? null, week: t?.week ?? null }; }

function mergeRemote(state, remotes) {
  const rs = remotes.sessions();
  if (!rs.length) return {};
  const sessions = [...state.sessions, ...rs.map(withProvider)].sort((a, b) => (b.live ? 1 : 0) - (a.live ? 1 : 0) || b.lastActiveAt - a.lastActiveAt);
  return { sessions, projects: [...state.projects, ...remotes.projects()] };
}

/** A claude.ai/code URL or a bare cloud session id. */
function cloudRef(ref) {
  const s = String(ref || '').trim();
  if (/^https:\/\/claude\.ai\/code\/[A-Za-z0-9_/-]{4,200}$/.test(s)) return s;
  if (/^[A-Za-z0-9_-]{6,100}$/.test(s)) return s;
  return null;
}

function rememberCloud(item) {
  const list = (readConfig().cloud || []).filter((x) => !(item.ref && x.ref === item.ref));
  writeConfig({ cloud: [{ ...item, at: Date.now() }, ...list].slice(0, 30) });
}

function knownFolder(indexer, p) {
  return indexer.state.projects.some((x) => x.cwd === p) || indexer.state.sessions.some((s) => s.desktop?.outputsDir === p);
}

function folderInHome(p) {
  if (typeof p !== 'string' || !path.isAbsolute(p)) return false;
  try {
    const real = fs.realpathSync(p);
    const home = fs.realpathSync(os.homedir());
    return fs.statSync(real).isDirectory() && (real === home || real.startsWith(home + path.sep));
  } catch { return false; }
}

function shortTitle(s) {
  const t = s.displayTitle || s.id;
  return t.length > 28 ? t.slice(0, 27) + '…' : t;
}

function settingsFile() { return path.join(claudeDirs()[0] || '', 'settings.json'); }

function readRetention() {
  try {
    const d = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    const v = d.cleanupPeriodDays;
    return { days: Number.isFinite(v) ? v : 30, explicit: Number.isFinite(v), file: settingsFile() };
  } catch {
    return { days: 30, explicit: false, file: settingsFile() };
  }
}

/** Patch one key in settings.json: backup, atomic write, re-validate. */
function writeRetention(days) {
  const file = settingsFile();
  let raw = '{}';
  try { raw = fs.readFileSync(file, 'utf8'); } catch {}
  const data = JSON.parse(raw); // throws on invalid file: we refuse to touch it
  const backup = `${file}.orbit-backup-${Date.now()}`;
  if (fs.existsSync(file)) fs.copyFileSync(file, backup);
  data.cleanupPeriodDays = days;
  const tmp = `${file}.orbit-${process.pid}-${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  JSON.parse(fs.readFileSync(tmp, 'utf8'));
  fs.renameSync(tmp, file);
  return { ...readRetention(), backup };
}

function page(msg) {
  return `<!doctype html><meta charset="utf-8"><title>Orbit</title><style>body{font:16px system-ui;background:#0f1420;color:#e6e8ee;display:grid;place-items:center;height:100vh;margin:0}code{background:#1d2433;padding:2px 6px;border-radius:4px}</style><p>${msg}</p>`;
}
