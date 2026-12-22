import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type Handoff, type Job, type Session } from '../api';
import { useOrbit } from '../ctx';
import { ago, usd } from '../util';

/*
 * Home: only what needs you next. At most three steps, each one sentence with one button, ranked by
 * who is blocked: an agent waiting for your answer, a background agent waiting on a decision, a note
 * you left, then the work you were last on. Below: start something, and what happened recently.
 */

type Step = {
  key: string; tone: 'need' | 'note' | 'resume' | 'start';
  kicker: string; title: string; quote?: string; body?: string;
  primary: { label: string; run: () => void; disabled?: boolean }; secondary?: { label: string; run: () => void };
};

const DAY = 864e5;
const isWaiting = (s: Session) => !!s.live && s.live.status !== 'busy';
/**
 * A background agent's state, only while it is recent. Claude Code keeps reporting agents as "blocked"
 * months after anyone looked at them; those are abandoned, not waiting, so they stay in the Library.
 */
const jobState = (j: Job, live: boolean) => (Date.now() - new Date(j.updatedAt).getTime() < 3 * DAY ? (live ? j.live : j.state) ?? j.state : null);
const since = (ts: number) => ago(ts).replace(/ ago$/, '');
const firstPara = (t: string) => t.trim().split(/\n\s*\n/)[0].replace(/\s+/g, ' ');
/** Shorten at a word boundary, with an ellipsis. */
const clipWords = (t: string, n: number) => { const x = t.replace(/\s+/g, ' ').trim(); if (x.length <= n) return x; const c = x.slice(0, n); return c.slice(0, Math.max(c.lastIndexOf(' '), n * 0.6)).replace(/[\s,;:.\-–—]+$/, '') + '…'; };
const greeting = (h: number) => (h < 5 ? 'Working late.' : h < 12 ? 'Good morning.' : h < 18 ? 'Good afternoon.' : 'Good evening.');

export function Home() {
  const o = useOrbit();
  const { data } = o;
  const [jobs, setJobs] = useState<Job[]>([]);
  const [jobsLive, setJobsLive] = useState(true);
  const [said, setSaid] = useState<Record<string, string>>({});
  const names = useMemo(() => new Map(data.projects.map((p) => [p.cwd ?? '', p.name])), [data.projects]);
  const nameOf = (cwd: string | null | undefined) => names.get(cwd ?? '') ?? (cwd ? cwd.split(/[\\/]/).filter(Boolean).pop()! : 'no folder');

  useEffect(() => {
    let alive = true;
    const load = () => api.jobs().then((r) => { if (alive) { setJobs(r.jobs); setJobsLive(r.available); } }).catch(() => {});
    load();
    const t = setInterval(load, 20e3);
    return () => { alive = false; clearInterval(t); };
  }, []);

  const now = Date.now();
  const live = data.sessions.filter((s) => s.live);
  const waiting = live.filter(isWaiting);
  const working = live.filter((s) => !isWaiting(s));

  // Claude's last words for the waiting sessions: shown as the question you are answering.
  const waitKey = waiting.slice(0, 4).map((s) => `${s.key}@${s.lastActiveAt}`).join('|');
  useEffect(() => {
    let alive = true;
    for (const s of waiting.slice(0, 4)) {
      api.session(s.key).then((d) => {
        const t = [...(d.events ?? [])].reverse().find((e) => e.kind === 'assistant' && e.text)?.text;
        if (alive && t) setSaid((x) => ({ ...x, [s.key]: firstPara(t) }));
      }).catch(() => {});
    }
    return () => { alive = false; };
  }, [waitKey]);

  const steps = useMemo<Step[]>(() => {
    const out: Step[] = [];
    const covered = new Set<string>(live.map((s) => s.cwd ?? ''));
    // 1. Agents waiting for you: a direct question first, then whoever has waited longest.
    const asks = (s: Session) => (said[s.key]?.trim().endsWith('?') ? 0 : 1);
    for (const s of [...waiting].sort((a, b) => asks(a) - asks(b) || (a.live!.updatedAt || a.lastActiveAt) - (b.live!.updatedAt || b.lastActiveAt))) {
      const inOrbit = !!o.termOf(s);
      out.push({
        key: s.key, tone: 'need', kicker: `Waiting for your answer · ${since(s.live!.updatedAt || s.lastActiveAt)}`,
        title: `${s.displayTitle}`, quote: said[s.key] ? clipWords(said[s.key], 320) : undefined,
        body: inOrbit ? undefined : `In ${nameOf(s.cwd)}. It runs in another terminal, so answer it there.`,
        primary: inOrbit ? { label: 'Answer it', run: () => o.openSession(s) } : { label: 'Read it', run: () => o.openSession(s) },
        secondary: { label: 'See what it changed', run: () => o.openSession(s) },
      });
    }
    // 2. Background agents waiting on a decision.
    for (const j of jobs.filter((x) => jobState(x, jobsLive) === 'blocked')) {
      out.push({
        key: `job:${j.id}`, tone: 'need', kicker: `Background agent waiting for you · ${since(j.updatedAt)}`,
        title: j.name ?? j.intent ?? 'A background agent', quote: j.needs ?? undefined,
        primary: { label: 'Answer it', run: () => o.attachJob(j.id, j.name ?? undefined), disabled: !o.canTerm },
        secondary: { label: 'See what it did', run: () => o.setPage('agents') },
      });
    }
    // 3. A note you left that nothing has picked up yet.
    const notes = (o.handoffs?.items ?? []).filter((h): h is Handoff => h.kind === 'handoff' && h.latest && h.sessionsSince === 0 && !!h.project && !covered.has(h.project) && now - h.mtime < 14 * DAY);
    for (const h of notes.slice(0, 1)) {
      covered.add(h.project!);
      out.push({
        key: `note:${h.id}`, tone: 'note', kicker: `Your note from ${ago(h.mtime)}`,
        title: `Continue ${nameOf(h.project)} from the note you left`, body: h.excerpt ? clipWords(h.excerpt, 220) : undefined,
        primary: { label: 'Continue from the note', run: () => o.continueHandoff(h), disabled: !o.canTerm },
        secondary: { label: 'Read the note', run: () => o.openHandoff(h) },
      });
    }
    // 4. The work you were last on.
    const last = data.sessions.find((s) => !s.live && s.resumable && !covered.has(s.cwd ?? '') && now - s.lastActiveAt < 3 * DAY);
    if (last) out.push({
      key: `resume:${last.key}`, tone: 'resume', kicker: `You were on this ${ago(last.lastActiveAt)}`,
      title: `Pick up ${last.displayTitle}`, body: data.headlines?.[last.key] ? `Last time: ${data.headlines[last.key]}.` : last.lastPrompt ? `Your last request: “${clipWords(last.lastPrompt, 160)}”` : undefined,
      primary: { label: 'Pick up where you left off', run: () => o.resume(last), disabled: !o.canTerm },
      secondary: { label: 'See what happened', run: () => o.openSession(last) },
    });
    return out.slice(0, 3);
  }, [waiting, jobs, jobsLive, said, o.handoffs, data.sessions, data.headlines, o.terms, o.termSession]);

  const needs = waiting.length + jobs.filter((j) => jobState(j, jobsLive) === 'blocked').length;
  const busy = working.length + jobs.filter((j) => jobState(j, jobsLive) === 'working').length;
  const lede = [
    needs ? `${needs === 1 ? 'One thing needs' : `${needs} things need`} you.` : 'Nothing needs you right now.',
    busy ? `${busy === 1 ? 'One agent is' : `${busy} agents are`} still working on ${busy === 1 ? 'its' : 'their'} own.` : '',
  ].join(' ');
  const recent = data.sessions.filter((s) => !s.live && s.transcript).slice(0, 5);

  const keepLonger = async () => {
    if (!window.confirm(`Keep Claude Code conversations for 1 year instead of ${data.retention.days} days?\n\nOrbit backs up ${data.retention.file} first, then sets cleanupPeriodDays to 365.`)) return;
    try { await api.setRetention(365); o.flash('Conversations are now kept for 1 year.'); } catch (e) { o.flash((e as Error).message); }
  };

  return (
    <div className="home">
      <div className="hm-page">
        {data.retention.days < 90 && (
          <p className="hm-banner">Claude Code deletes conversations after {data.retention.days} days.{data.archive?.enabled ? ' Orbit keeps a copy of each one.' : ''} <button className="hm-link" onClick={keepLonger}>Keep them for a year</button></p>
        )}
        <h1 className="hm-hi">{data.sessions.length ? greeting(new Date(now).getHours()) : 'Welcome to Orbit.'}</h1>
        <p className="hm-lede">{data.sessions.length ? lede : 'Orbit shows every Claude Code session on this computer and helps you pick the next step. Start one below, or run claude in any folder.'}</p>

        {steps.length > 0 && (
          <ol className="hm-steps">
            {steps.map((st, i) => (
              <li key={st.key} className={`hm-step ${st.tone}`}>
                <span className="hm-n" aria-hidden>{i + 1}</span>
                <div>
                  <p className={`hm-kicker ${st.tone}`}>{st.kicker}</p>
                  <h2>{st.title}</h2>
                  {st.quote && <p className="hm-quote">Claude: <q>{st.quote}</q></p>}
                  {st.body && <p className="hm-body">{st.body}</p>}
                  <div className="hm-acts">
                    <button className={`hm-btn ${st.tone === 'need' ? 'need' : ''}`} disabled={st.primary.disabled} onClick={st.primary.run}>{st.primary.label}</button>
                    {st.secondary && <button className="hm-link" onClick={st.secondary.run}>{st.secondary.label}</button>}
                  </div>
                </div>
              </li>
            ))}
          </ol>
        )}

        <StartBox />

        {recent.length > 0 && (
          <>
            <h3 className="hm-h3">Recently</h3>
            <ul className="hm-recent">
              {recent.map((s) => (
                <li key={s.key}>
                  <button onClick={() => o.openSession(s)}>
                    <span className="t">{data.headlines?.[s.key] ?? s.displayTitle}</span>
                    <span className="f">{nameOf(s.cwd)}</span>
                    <span className="w">{since(s.lastActiveAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}

        <p className="hm-quiet">
          {working.length > 0 && <><span className="hm-dot" aria-hidden />{working.slice(0, 2).map((s) => s.displayTitle).join(' and ')}{working.length > 2 ? ` and ${working.length - 2} more` : ''} {working.length === 1 ? 'is' : 'are'} working. <button className="hm-link" onClick={() => o.setPage('workspace')}>Watch in Work</button></>}
          {!working.length && <>This week: {data.sessions.filter((s) => now - s.lastActiveAt < 7 * DAY).length} sessions, {usd(data.sessions.filter((s) => now - s.lastActiveAt < 7 * DAY).reduce((a, s) => a + (s.costUSD || 0), 0))}. <button className="hm-link" onClick={() => o.setPage('search')}>Find anything you or Claude wrote</button></>}
        </p>
      </div>
    </div>
  );
}

/** Start an agent in plain words: what to do, and which work it is for. */
function StartBox() {
  const o = useOrbit();
  const folders = o.data.projects.filter((p) => p.cwd && p.exists && !p.machine);
  const [cwd, setCwd] = useState(folders[0]?.cwd ?? '');
  const [text, setText] = useState('');
  const [started, setStarted] = useState<{ id: string; name: string } | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const name = folders.find((p) => p.cwd === cwd)?.name ?? '';
  const go = async () => {
    if (!cwd || !text.trim()) { ta.current?.focus(); return; }
    const t = await o.openTermHere({ mode: 'new', cwd, prompt: text.trim() });
    if (t) { setStarted({ id: t.id, name }); setText(''); }
  };
  if (!folders.length) return null;
  return (
    <section className="hm-start" aria-label="Start something">
      <h3 className="hm-h3">Start something</h3>
      <div className="hm-ask">
        <textarea ref={ta} rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder='Ask Claude to… e.g. "turn sales.csv into a chart of weekly sign-ups"'
          onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); go(); } }} aria-label="What should Claude do?" />
        <div className="hm-ask-row">
          <label>Which work? <select value={cwd} onChange={(e) => setCwd(e.target.value)}>{folders.map((p) => <option key={p.cwd!} value={p.cwd!}>{p.name}</option>)}</select></label>
          <button className="hm-btn" disabled={!o.canTerm} onClick={go}>Start</button>
        </div>
      </div>
      {started && <p className="hm-started">Claude started on it in {started.name}. It shows up above when it needs you. <button className="hm-link" onClick={() => o.focusTab({ type: 'term', id: started.id })}>Watch it work</button></p>}
      {!o.canTerm && <p className="hm-body">Starting agents needs Orbit's built-in terminal, which is not available on this computer.</p>}
    </section>
  );
}
