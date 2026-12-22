import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type Handoff, type Job, type Session, type SessionDetail, type TEvent } from '../api';
import { useOrbit } from '../ctx';
import { OverlapNote } from './Project';
import { activity } from '../activity';
import { ago, duration, usd } from '../util';

/*
 * Now: what needs you, what changed while you were away, what to continue, what is working, and a
 * place to start something. Sections without content disappear; when nothing is going on, starting
 * new work becomes the page. Actions come from each session's capabilities, never from guesses.
 */

const DAY = 864e5;
const WEEK = 7 * DAY;
const isWaiting = (s: Session) => !!s.live && s.live.status !== 'busy';
const jobState = (j: Job) => j.live ?? j.state;
const since = (ts: number) => ago(ts).replace(/ ago$/, '');
const firstPara = (t: string) => t.trim().split(/\n\s*\n/)[0].replace(/\s+/g, ' ');
const clipWords = (t: string, n: number) => { const x = t.replace(/\s+/g, ' ').trim(); if (x.length <= n) return x; const c = x.slice(0, n); return c.slice(0, Math.max(c.lastIndexOf(' '), n * 0.6)).replace(/[\s,;:.\-–—]+$/, '') + '…'; };
const greeting = (h: number) => (h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening');

type Change = { key: string; ts: number; kind: 'finished' | 'failed' | 'done' | 'note'; title: string; detail: string; open: () => void };

export function Home() {
  const o = useOrbit();
  const { data } = o;
  const [jobs, setJobs] = useState<Job[]>([]);
  const [ev, setEv] = useState<Record<string, { at: number; events: TEvent[]; summary: SessionDetail['summary'] }>>({});
  const [review, setReview] = useState<{ since: number; acks: Record<string, number> } | null>(null);
  const [longOpen, setLongOpen] = useState(false);
  const [allChanges, setAllChanges] = useState(false);
  const names = useMemo(() => new Map(data.projects.map((p) => [p.cwd ?? '', p.name])), [data.projects]);
  const nameOf = (cwd: string | null | undefined) => names.get(cwd ?? '') ?? (cwd ? cwd.split(/[\\/]/).filter(Boolean).pop()! : 'No folder');

  useEffect(() => {
    let alive = true;
    const load = () => api.jobs().then((r) => alive && setJobs(r.jobs)).catch(() => {});
    load(); const t = setInterval(load, 20e3);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const loadReview = () => api.reviews().then(setReview).catch(() => {});
  useEffect(() => { loadReview(); }, []);

  const now = Date.now();
  const live = data.sessions.filter((s) => s.live);
  const waiting = live.filter(isWaiting).sort((a, b) => (a.live!.updatedAt || a.lastActiveAt) - (b.live!.updatedAt || b.lastActiveAt));
  const working = live.filter((s) => !isWaiting(s));
  const blocked = jobs.filter((j) => jobState(j) === 'blocked');
  const blockedRecent = blocked.filter((j) => now - new Date(j.updatedAt).getTime() < WEEK);
  const blockedLong = blocked.filter((j) => now - new Date(j.updatedAt).getTime() >= WEEK).sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  const bgWorking = jobs.filter((j) => jobState(j) === 'working');
  const covered = new Set(live.map((s) => s.cwd ?? ''));
  const cont = data.sessions.find((s) => !s.live && s.capabilities?.resume && !covered.has(s.cwd ?? '') && now - s.lastActiveAt < 14 * DAY) ?? null;

  // Conversation tails: Claude's question for waiting sessions, what working ones are doing, open items to continue.
  const want = [...waiting.slice(0, 4), ...working.slice(0, 6), ...(cont ? [cont] : [])];
  const wantKey = want.map((s) => `${s.key}@${s.lastActiveAt}`).join('|');
  useEffect(() => {
    let alive = true;
    for (const s of want) {
      if (ev[s.key]?.at === s.lastActiveAt) continue;
      api.session(s.key).then((d) => alive && setEv((x) => ({ ...x, [s.key]: { at: s.lastActiveAt, events: (d.events ?? []).slice(-40), summary: d.summary } }))).catch(() => {});
    }
    return () => { alive = false; };
  }, [wantKey]);
  const said = (s: Session) => { const t = [...(ev[s.key]?.events ?? [])].reverse().find((e) => e.kind === 'assistant' && e.text)?.text; return t ? clipWords(firstPara(t), 320) : null; };
  const canAnswerHere = (s: Session) => s.capabilities?.reply === 'orbit-terminal' && !!o.termOf(s);

  // What changed since you last looked: grounded in recorded times, acknowledged per item.
  const changes = useMemo<Change[]>(() => {
    if (!review) return [];
    const out: Change[] = [];
    for (const s of data.sessions) {
      if (s.live || !s.transcript || s.lastActiveAt <= review.since) continue;
      out.push({ key: `fin:${s.key}:${s.lastActiveAt}`, ts: s.lastActiveAt, kind: 'finished', title: data.headlines?.[s.key] ?? s.displayTitle, detail: `${nameOf(s.cwd)} · finished`, open: () => o.openSession(s) });
    }
    for (const j of jobs) {
      const t = new Date(j.updatedAt).getTime(); const st = jobState(j);
      if (t <= review.since || (st !== 'done' && st !== 'failed')) continue;
      out.push({ key: `job:${j.id}:${st}`, ts: t, kind: st === 'failed' ? 'failed' : 'done', title: j.name ?? j.intent ?? 'Background agent', detail: st === 'failed' ? 'Background agent failed' : 'Background agent finished', open: () => o.setPage('agents') });
    }
    for (const h of o.handoffs?.items ?? []) {
      if (h.mtime <= review.since) continue;
      out.push({ key: `note:${h.id}:${h.mtime}`, ts: h.mtime, kind: 'note', title: h.title, detail: `${h.kind === 'plan' ? 'Plan' : 'Note'} written${h.project ? ` · ${nameOf(h.project)}` : ''}`, open: () => o.openHandoff(h as Handoff) });
    }
    return out.filter((c) => !review.acks[c.key]).sort((a, b) => b.ts - a.ts);
  }, [review, data.sessions, jobs, o.handoffs, data.headlines]);
  const seen = async (keys: string[] | 'all') => {
    try { await api.markSeen(keys === 'all' ? { all: true } : { keys }); await loadReview(); } catch (e) { o.flash((e as Error).message); }
  };

  const needCount = waiting.length + blockedRecent.length;
  const busy = working.length + bgWorking.length;
  const quiet = !needCount && !busy;
  const status = [
    needCount ? `${needCount === 1 ? 'One agent is' : `${needCount} agents are`} waiting for you.` : 'Nothing needs you right now.',
    busy ? `${busy === 1 ? 'One is' : `${busy} are`} working.` : '',
  ].join(' ');
  const recent = data.sessions.filter((s) => !s.live && s.transcript && s.key !== cont?.key).slice(0, 5);
  const awayFor = review ? now - review.since : 0;
  // Nothing waits for you: continuing and starting lead the page, then where the week went.
  const calm = needCount === 0;

  const continueCard = cont && (
    <section className="now-sec" aria-labelledby="sec-continue">
      <h3 id="sec-continue" className="now-label">Continue where you left off</h3>
      <article className="now-card soft">
        <p className="now-k">{nameOf(cont.cwd)} · {ago(cont.lastActiveAt)}</p>
        <h4>{data.headlines?.[cont.key] ?? cont.displayTitle}</h4>
        {(ev[cont.key]?.summary?.open?.length ?? 0) > 0
          ? <ul className="now-open">{ev[cont.key]!.summary!.open.slice(0, 3).map((x, i) => <li key={i}>{x}</li>)}</ul>
          : cont.lastPrompt ? <p className="now-q">Your last request: “{clipWords(cont.lastPrompt, 160)}”</p> : null}
        <div className="now-acts">
          <button className="primary" disabled={!o.canTerm} onClick={() => o.resume(cont)}>Continue</button>
          <button className="ghost" onClick={() => o.openSession(cont)}>See what happened</button>
        </div>
      </article>
    </section>
  );
  const longFold = blockedLong.length > 0 && (
    <section className="now-sec">
      <button className="now-fold" aria-expanded={longOpen} onClick={() => setLongOpen((v) => !v)}>
        <span aria-hidden>{longOpen ? '▾' : '▸'}</span> Waiting a long time ({blockedLong.length})
        <span className="faint"> · background agents parked for more than a week; they can still be answered</span>
      </button>
      {longOpen && blockedLong.map((j) => (
        <div key={j.id} className="now-row">
          <div className="now-row-main"><b>{j.name ?? j.intent ?? 'Background agent'}</b><span>{j.needs ? clipWords(j.needs, 120) : 'Waiting for your answer'} · {ago(new Date(j.updatedAt).getTime())}</span></div>
          <button className="small" disabled={!o.canTerm} onClick={() => o.attachJob(j.id, j.name ?? undefined)}>Answer</button>
        </div>
      ))}
    </section>
  );

  return (
    <div className="now">
      <div className={`now-page ${quiet ? 'quiet' : ''}`}>
        <header className="now-head">
          <h2 className="now-hi">{data.sessions.length ? greeting(new Date(now).getHours()) : 'Welcome to Orbit'}</h2>
          <p className="now-lede">{data.sessions.length ? status : 'Orbit shows every Claude Code session on this computer and helps you pick the next step.'}</p>
        </header>

        {data.sessions.length > 0 && <Welcome />}
        <LiveOverlaps />
        {!data.sessions.length && <FirstRun />}

        {data.retention.days < 90 && <RetentionNote days={data.retention.days} file={data.retention.file} archived={!!data.archive?.enabled} />}

        {calm && quiet && !cont && <Composer hero />}
        {calm && (cont || !quiet) && (
          <div className="now-lead">
            {continueCard}
            <Composer />
          </div>
        )}
        {calm && <ThisWeek nameOf={nameOf} />}

        <div className="now-grid">
          <div className="now-main">
            {(waiting.length > 0 || blockedRecent.length > 0) && (
              <section className="now-sec" aria-labelledby="sec-needs">
                <h3 id="sec-needs" className="now-label">Needs you</h3>
                {waiting.map((s) => {
                  const here = canAnswerHere(s); const q = said(s);
                  return (
                    <article key={s.key} className="now-card">
                      <p className="now-k need"><i className="st-wait" aria-hidden />Waiting · {since(s.live!.updatedAt || s.lastActiveAt)}{s.machine ? ` · on ${s.machine}` : ''}</p>
                      <h4>{s.displayTitle}</h4>
                      {q && <p className="now-q">“{q}”</p>}
                      <p className="now-meta"><span>{nameOf(s.cwd)}</span>{s.gitBranch && <span>{s.gitBranch}</span>}{s.costUSD ? <span>{usd(s.costUSD)}</span> : null}</p>
                      <div className="now-acts">
                        <button className="primary" onClick={() => o.openSession(s)}>{here ? 'Answer' : 'Open'}</button>
                        <button className="ghost" onClick={() => o.openSession(s)}>See what it changed</button>
                        {!here && <span className="now-hint">It runs in another terminal{s.machine ? ` on ${s.machine}` : ''}, so answer it there.</span>}
                      </div>
                    </article>
                  );
                })}
                {blockedRecent.map((j) => (
                  <article key={j.id} className="now-card">
                    <p className="now-k need"><i className="st-wait" aria-hidden />Waiting · {since(new Date(j.updatedAt).getTime())} · background agent</p>
                    <h4>{j.name ?? j.intent ?? 'Background agent'}</h4>
                    {j.needs && <p className="now-q">“{clipWords(j.needs, 320)}”</p>}
                    <div className="now-acts">
                      <button className="primary" disabled={!o.canTerm} onClick={() => o.attachJob(j.id, j.name ?? undefined)}>Answer</button>
                      <button className="ghost" onClick={() => o.setPage('agents')}>See what it did</button>
                    </div>
                  </article>
                ))}
              </section>
            )}

            {!calm && longFold}

            {changes.length > 0 && (
              <section className="now-sec" aria-labelledby="sec-changed">
                <div className="now-label-row">
                  <h3 id="sec-changed" className="now-label">{awayFor > 3 * 3600e3 ? 'While you were away' : 'Since you last looked'}</h3>
                  <button className="linkish" onClick={() => seen('all')}>Mark all as seen</button>
                </div>
                {(allChanges ? changes : changes.slice(0, 6)).map((c) => (
                  <div key={c.key} className={`now-row change ${c.kind}`}>
                    <i className={`chg ${c.kind}`} aria-hidden />
                    <button className="now-row-main" onClick={c.open}><b>{c.title}</b><span>{c.detail} · {ago(c.ts)}</span></button>
                    <button className="ghost small" onClick={() => seen([c.key])} aria-label={`Mark “${c.title}” as seen`} title="Mark as seen">Seen</button>
                  </div>
                ))}
                {changes.length > 6 && !allChanges && <button className="linkish now-more" onClick={() => setAllChanges(true)}>Show {changes.length - 6} more</button>}
              </section>
            )}

            {!calm && <Composer />}
            {calm && longFold}
          </div>

          <div className="now-side">
            {(working.length > 0 || bgWorking.length > 0) && (
              <section className="now-sec" aria-labelledby="sec-working">
                <h3 id="sec-working" className="now-label">Working</h3>
                {working.map((s) => {
                  const doing = activity(ev[s.key]?.events);
                  return (
                    <button key={s.key} className="now-row work" onClick={() => o.openSession(s)}>
                      <i className="st-work" aria-hidden />
                      <span className="now-row-main"><b>{s.displayTitle}</b><span>{doing ? `${doing} · ` : ''}{nameOf(s.cwd)}{s.machine ? ` on ${s.machine}` : ''} · {duration(s.startedAt, now)}</span></span>
                    </button>
                  );
                })}
                {bgWorking.map((j) => (
                  <button key={j.id} className="now-row work" onClick={() => o.setPage('agents')}>
                    <i className="st-work" aria-hidden />
                    <span className="now-row-main"><b>{j.name ?? j.intent ?? 'Background agent'}</b><span>{j.detail ?? 'Working'} · background</span></span>
                  </button>
                ))}
              </section>
            )}

            {!calm && continueCard}

            {recent.length > 0 && (
              <section className="now-sec" aria-labelledby="sec-recent">
                <h3 id="sec-recent" className="now-label">Recently</h3>
                {recent.map((s) => (
                  <button key={s.key} className="now-row" onClick={() => o.openSession(s)}>
                    <span className="now-row-main"><b>{data.headlines?.[s.key] ?? s.displayTitle}</b><span>{nameOf(s.cwd)} · {ago(s.lastActiveAt)}</span></span>
                  </button>
                ))}
              </section>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Where the week went: projects with sessions in the last 7 days, what is running, what was done last, tokens used. */
function ThisWeek({ nameOf }: { nameOf: (cwd: string | null | undefined) => string }) {
  const o = useOrbit();
  const [tok, setTok] = useState<Map<string, number> | null>(null);
  const [total, setTotal] = useState(0);
  const [all, setAll] = useState(false);
  useEffect(() => { api.usage().then((u) => { setTok(new Map(u.week.byProject.map((p) => [p.cwd ?? '', p.tokens]))); setTotal(u.week.tokens); }).catch(() => {}); }, []);
  const now = Date.now();
  const rows = useMemo(() => {
    const by = new Map<string, Session[]>();
    for (const s of o.data.sessions) {
      if (!s.cwd || s.machine || now - s.lastActiveAt > WEEK) continue;
      if (!by.has(s.cwd)) by.set(s.cwd, []);
      by.get(s.cwd)!.push(s);
    }
    return [...by.entries()].map(([cwd, list]) => {
      const last = list.reduce((a, b) => (b.lastActiveAt > a.lastActiveAt ? b : a));
      return { cwd, list, last, live: list.filter((s) => s.live).length, waiting: list.filter(isWaiting).length };
    }).sort((a, b) => b.live - a.live || b.last.lastActiveAt - a.last.lastActiveAt);
  }, [o.data.sessions]);
  if (!rows.length) return null;
  const shown = all ? rows : rows.slice(0, 6);
  return (
    <section className="now-sec week" aria-labelledby="sec-week">
      <div className="now-label-row">
        <h3 id="sec-week" className="now-label">This week</h3>
        <span className="faint small">{rows.length} project{rows.length === 1 ? '' : 's'}{total ? ` · ${compactTokens(total)} tokens` : ''}</span>
      </div>
      <ul className="week-list">
        {shown.map((r) => (
          <li key={r.cwd}>
            <button className="week-row" onClick={() => o.openProject(r.cwd)}>
              <span className="week-name">{nameOf(r.cwd)}</span>
              <span className="week-state">
                {r.waiting ? <span className="wk-wait">● {r.waiting} waiting</span> : r.live ? <span className="wk-work">● {r.live} working</span> : null}
                <span>{r.list.length} session{r.list.length === 1 ? '' : 's'}</span>
                {tok?.get(r.cwd) ? <span>{compactTokens(tok.get(r.cwd)!)} tokens</span> : null}
              </span>
              <span className="week-last">Last: {o.data.headlines?.[r.last.key] ?? r.last.displayTitle} · {ago(r.last.lastActiveAt)}</span>
            </button>
          </li>
        ))}
      </ul>
      {rows.length > 6 && <button className="linkish now-more" onClick={() => setAll((v) => !v)}>{all ? 'Show fewer' : `Show ${rows.length - 6} more`}</button>}
    </section>
  );
}
const compactTokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

function RetentionNote({ days, file, archived }: { days: number; file: string; archived: boolean }) {
  const o = useOrbit();
  const keep = async () => {
    if (!window.confirm(`Keep Claude Code sessions for 1 year instead of ${days} days?\n\nOrbit backs up ${file} first, then sets cleanupPeriodDays to 365.`)) return;
    try { await api.setRetention(365); o.flash('Conversations are now kept for 1 year.'); } catch (e) { o.flash((e as Error).message); }
  };
  return <p className="now-banner">Claude Code deletes sessions after {days} days.{archived ? ' Orbit keeps a copy of each one.' : ''} <button className="linkish" onClick={keep}>Keep them for a year</button></p>;
}

/** Start new work in plain words. The hero version is the page when nothing else is going on. */
function Composer({ hero = false }: { hero?: boolean }) {
  const o = useOrbit();
  const known = o.data.projects.filter((p) => p.cwd && p.exists && !p.machine);
  // First run: no project yet, so offer the home folder, or any folder inside it.
  const folders = known.length ? known : o.home ? [{ cwd: o.home, name: 'Home folder' }] : [];
  const [cwd, setCwd] = useState(folders[0]?.cwd ?? '');
  const [other, setOther] = useState(false);
  const [text, setText] = useState('');
  const [started, setStarted] = useState<{ id: string; name: string } | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const f = () => { ta.current?.focus(); ta.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }; window.addEventListener('orbit:new-work', f); return () => window.removeEventListener('orbit:new-work', f); }, []);
  const name = folders.find((p) => p.cwd === cwd)?.name ?? cwd.split(/[\\/]/).filter(Boolean).pop() ?? '';
  const go = async () => {
    if (!cwd || !text.trim()) { ta.current?.focus(); return; }
    const t = await o.openTermHere({ mode: 'new', cwd, prompt: text.trim() });
    if (t) { setStarted({ id: t.id, name }); setText(''); }
  };
  if (!folders.length) return null;
  return (
    <section className={`now-sec compose ${hero ? 'hero' : ''}`} aria-label="Start something">
      {hero ? <h3 className="compose-h">What would you like to get done?</h3> : <h3 className="now-label">Start something</h3>}
      <div className="compose-box">
        <textarea ref={ta} rows={hero ? 3 : 2} value={text} onChange={(e) => setText(e.target.value)} placeholder='Describe what you want, e.g. "turn sales.csv into a chart of weekly sign-ups"'
          onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); go(); } }} aria-label="What should Claude do?" />
        <div className="compose-row">
          {other
            ? <label>Folder <input className="field small mono" value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder={o.home ? `${o.home}/my-project` : '/path/to/folder'} aria-label="Folder to work in" /></label>
            : <label>{known.length ? 'Project' : 'Folder'} <select value={cwd} onChange={(e) => { if (e.target.value === '\u0000other') { setOther(true); return; } setCwd(e.target.value); }}>
                {folders.map((p) => <option key={p.cwd!} value={p.cwd!}>{p.name}</option>)}
                <option value={'\u0000other'}>Another folder…</option>
              </select></label>}
          <button className="primary" disabled={!o.canTerm} onClick={go}>Start <kbd>⌘↵</kbd></button>
        </div>
      </div>
      {started && <p className="compose-done">Claude started on it in {started.name}. It shows up under Needs you when it has a question. <button className="linkish" onClick={() => o.focusTab({ type: 'term', id: started.id })}>Watch it work</button></p>}
      {!o.canTerm && <p className="now-hint">Starting work needs Orbit's built-in terminal, which is not available on this computer.</p>}
    </section>
  );
}

/** Shown once, on the first visit, to someone who already has sessions: where things are. */
function Welcome() {
  const o = useOrbit();
  // Shown until "Got it", or for your first three visits at most: an experienced user should not keep seeing it.
  const [seen, setSeen] = useState(() => {
    try {
      if (localStorage.getItem('orbit.welcomed') === '1') return true;
      const v = Number(localStorage.getItem('orbit.visits') || 0) + 1;
      localStorage.setItem('orbit.visits', String(v));
      return v > 3;
    } catch { return true; }
  });
  if (seen) return null;
  const done = () => { try { localStorage.setItem('orbit.welcomed', '1'); } catch {} setSeen(true); };
  const n = o.data.sessions.length, p = o.data.projects.length;
  return (
    <section className="welcome" aria-label="Welcome to Orbit">
      <div className="grow">
        <h3>Orbit found {n} session{n === 1 ? '' : 's'} in {p} project{p === 1 ? '' : 's'}.</h3>
        <p><b>Now</b> (this page) shows what needs you and what is running. <b>Projects</b> shows where each piece of work stands and how to continue it. <b>History</b> finds anything you or Claude said.</p>
        {o.data.archive?.enabled === false && <p className="faint">Claude Code deletes sessions after {o.data.retention.days} days. <button className="linkish" onClick={() => o.openSettings('storage')}>Keep copies in Orbit</button></p>}
      </div>
      <div className="welcome-acts">
        <button onClick={() => { done(); o.showProjects(); }}>See projects</button>
        <button className="ghost" onClick={done}>Got it</button>
      </div>
    </section>
  );
}

/** Nothing has run yet: say what Orbit is for, and let the composer below start the first agent. */
function FirstRun() {
  const o = useOrbit();
  return (
    <section className="welcome first" aria-label="Getting started">
      <ol>
        <li>Describe what you want done below, in plain words.</li>
        <li>Press <b>Start</b>. Claude works in that folder; you can watch it, or come back later.</li>
        <li>When Claude has a question, it shows up here under <b>Needs you</b>.</li>
      </ol>
      {!o.canTerm && <p className="faint">You can also run <code>claude</code> in any terminal. Orbit picks it up automatically.</p>}
    </section>
  );
}

/** Only overlaps that involve a running session: the case where you can still stop one undoing the other. */
function LiveOverlaps() {
  const o = useOrbit();
  const [list, setList] = useState<import('../api').Overlap[]>([]);
  const live = o.data.sessions.filter((s) => s.live).map((s) => s.key).join(',');
  useEffect(() => { let alive = true; api.overlaps().then((r) => alive && setList(r.overlaps.filter((x) => x.live > 0))).catch(() => {}); return () => { alive = false; }; }, [live]);
  return list.length ? <OverlapNote list={list} /> : null;
}
