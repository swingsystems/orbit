import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type ContinueOption, type Handoff, type ProjectDetail, type Session } from '../api';
import { useOrbit } from '../ctx';
import { FolderToolkit } from '../components/FolderToolkit';
import { Spark } from '../components/bits';
import { tokens } from '../components/UsageMeter';
import { ago, avatarColor, initials, tildify, usd, when } from '../util';

/*
 * A project's page: where it stands, its conversations, what Claude produced, what Claude knows here,
 * decisions reported so far, and its tools and usage. "Continue" recommends how to carry on, with
 * evidence, and shows the exact text a new session would start with.
 */

type TabId = 'overview' | 'conversations' | 'outputs' | 'knowledge' | 'decisions' | 'more';
const TYPE: Record<string, string> = { user: 'About you', feedback: 'How to work', project: 'Project fact', reference: 'Reference' };

export function ProjectPage({ cwd }: { cwd: string }) {
  const o = useOrbit();
  const [d, setD] = useState<ProjectDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>('overview');
  const [cont, setCont] = useState(false);
  const p = o.data.projects.find((x) => x.cwd === cwd);
  const stamp = p ? `${p.lastActiveAt}|${p.live}|${p.sessions}` : '';

  useEffect(() => { setTab('overview'); setCont(false); }, [cwd]);
  useEffect(() => {
    let alive = true;
    api.project(cwd).then((r) => { if (alive) { setD(r); setErr(null); } }).catch((e) => alive && setErr(e.message));
    return () => { alive = false; };
  }, [cwd, stamp]);

  if (err) return <div className="pane-empty error">{err}</div>;
  if (!d || !p) return <div className="pane-empty"><div className="spinner" /> Reading the project…</div>;

  const sessions = d.sessions;
  const latestWithSummary = sessions.find((s) => d.summaries[s.key]);
  const sum = latestWithSummary ? d.summaries[latestWithSummary.key] : null;
  const open = [...new Set(sessions.slice(0, 5).flatMap((s) => d.summaries[s.key]?.open ?? []))].slice(0, 8);
  const decisions = sessions.flatMap((s) => (d.summaries[s.key]?.decisions ?? []).map((text) => ({ text, s, at: d.summaries[s.key].at })));
  const notes = [...d.notes].sort((a, b) => b.mtime - a.mtime);
  const knowledgeCount = (d.memory?.instructions.length ?? 0) + (d.memory?.notes.length ?? 0) + notes.length;
  const tabs: [TabId, string, number | null][] = [
    ['overview', 'Overview', null], ['conversations', 'Conversations', sessions.length], ['outputs', 'Outputs', d.outputs.length],
    ['knowledge', 'Knowledge', knowledgeCount], ['decisions', 'Decisions', decisions.length], ['more', 'More', null],
  ];

  return (
    <div className="proj">
      <div className="proj-page">
        <header className="proj-head">
          <span className="pav huge" style={{ background: avatarColor(p.name) }} aria-hidden>{initials(p.name)}</span>
          <div className="proj-title">
            <h2>{p.name}{d.excluded && <span className="chip-private" title="Left out of search, AI summaries and new-session text">Private</span>}</h2>
            <p className="faint">{tildify(p.cwd, o.home)} · {p.sessions} session{p.sessions === 1 ? '' : 's'}{p.costUSD ? ` · ${usd(p.costUSD)}` : ''} · last active {ago(p.lastActiveAt)}{p.exists ? '' : ' · folder no longer exists'}</p>
          </div>
          <div className="proj-acts">
            <button className="primary" onClick={() => setCont(true)}>Continue</button>
            <button disabled={!p.exists || !o.canTerm} onClick={() => o.newHere(p.cwd)}>New session</button>
            <button className="ghost" disabled={!p.exists || !o.canTerm} onClick={() => o.shellHere(p.cwd)}>Shell</button>
            <button className="ghost" disabled={!p.exists} onClick={() => o.reveal(p.cwd!)}>Show in folder</button>
          </div>
        </header>

        <nav className="proj-tabs" role="tablist" aria-label="Project">
          {tabs.map(([id, label, n]) => (
            <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
              {label}{n ? <span className="faint"> {n}</span> : null}
            </button>
          ))}
        </nav>

        {tab === 'overview' && (
          <div className="proj-grid">
            <section className="proj-sec">
              <h3 className="now-label">Where this stands</h3>
              {sum && latestWithSummary ? (
                <div className="stand">
                  <p className="stand-sum">{sum.summary}</p>
                  {sum.done.length > 0 && <><p className="stand-k">Done</p><ul>{sum.done.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
                  {sum.decisions.length > 0 && <><p className="stand-k">Decided</p><ul>{sum.decisions.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
                  <p className="stand-src">Reported by the AI summary of <button className="linkish" onClick={() => o.openSession(latestWithSummary)}>“{latestWithSummary.displayTitle}”</button>, {ago(sum.at)}{sum.stale ? '. The session continued after this summary.' : '.'}</p>
                </div>
              ) : (
                <div className="stand empty">
                  <p>No summary yet. {sessions[0]?.lastPrompt ? <>Last request: “{sessions[0].lastPrompt.slice(0, 200)}”.</> : null}</p>
                  {sessions[0]?.transcript && <button className="small" onClick={() => o.summarize([sessions[0].key])}>Summarize the latest session</button>}
                </div>
              )}
              {open.length > 0 && <><h3 className="now-label">Still open</h3><ul className="open-list">{open.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
            </section>
            <aside className="proj-side">
              <h3 className="now-label">Recent conversations</h3>
              {sessions.slice(0, 5).map((s) => <SessionRow key={s.key} s={s} headline={o.data.headlines?.[s.key]} compact />)}
              {notes.length > 0 && (
                <>
                  <h3 className="now-label" style={{ marginTop: 20 }}>Notes and plans</h3>
                  {notes.slice(0, 3).map((h) => <NoteRow key={h.id} h={h} />)}
                </>
              )}
              <div className="proj-activity"><Spark activity={p.activity} live={p.live} h={34} /><span className="faint">Activity, last 30 days</span></div>
            </aside>
          </div>
        )}

        {tab === 'conversations' && (
          <section className="proj-sec">
            {sessions.map((s) => <SessionRow key={s.key} s={s} headline={o.data.headlines?.[s.key]} />)}
          </section>
        )}

        {tab === 'outputs' && (
          <section className="proj-sec">
            <p className="faint proj-note">Files Claude edited in this project, as recorded in its conversations. Earlier versions of each file are listed in a session's Changes tab.</p>
            {d.outputs.length === 0 && <p className="dim">Claude has not edited files here yet.</p>}
            <ul className="out-list">
              {d.outputs.map((f) => {
                const last = sessions.find((s) => s.key === f.sessions[f.sessions.length - 1]) ?? sessions.find((s) => f.sessions.includes(s.key));
                return (
                  <li key={f.path} className="out-row">
                    <span className="out-name"><b>{f.name}</b><span className="faint">{f.inside ? f.rel : tildify(f.path, o.home)}</span></span>
                    <span className="faint">{f.sessions.length} session{f.sessions.length === 1 ? '' : 's'}</span>
                    <span className="faint">{ago(f.lastAt)}</span>
                    <span className="out-acts">
                      {last && <button className="small ghost" onClick={() => o.openSession(last)}>Open session</button>}
                      <button className="small ghost" onClick={() => o.reveal(f.path)}>Show</button>
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {tab === 'knowledge' && (
          <div className="proj-grid">
            <section className="proj-sec">
              <h3 className="now-label">What Claude remembers here</h3>
              {d.memory?.instructions.map((f) => (
                <div key={f.id} className="kn-row"><b>Project rules</b><span>{f.file} · read at the start of every session</span><button className="small ghost" onClick={() => api.revealMemory(f.id).catch((e) => o.flash(e.message))}>Show file</button></div>
              ))}
              {d.memory?.notes.map((n) => (
                <div key={n.id} className="kn-row"><b>{n.description || n.name || n.file}</b><span>{TYPE[n.type ?? ''] ?? 'Note'} · saved {ago(n.mtime)}</span><button className="small ghost" onClick={() => api.revealMemory(n.id).catch((e) => o.flash(e.message))}>Show file</button></div>
              ))}
              {!d.memory?.instructions.length && !d.memory?.notes.length && <p className="dim">Nothing saved here yet. Tell Claude “remember …” in a session and it appears here.</p>}
              <button className="linkish" onClick={() => o.setPage('memory')}>Everything Claude knows, across projects</button>
            </section>
            <aside className="proj-side">
              <h3 className="now-label">Notes and plans</h3>
              {notes.length ? notes.map((h) => <NoteRow key={h.id} h={h} />) : <p className="dim">No notes yet. Write one from a session (Handoff note) to make continuing easier.</p>}
            </aside>
          </div>
        )}

        {tab === 'decisions' && (
          <section className="proj-sec">
            <p className="faint proj-note">Decisions reported by AI summaries of this project's sessions. They are what the summaries say was decided, not something you have confirmed.</p>
            {decisions.length === 0 && <p className="dim">No decisions reported yet. Summaries list decisions when a session makes one.</p>}
            {decisions.map((x, i) => (
              <div key={i} className="dec-row">
                <p>{x.text}</p>
                <span className="faint">Reported · <button className="linkish" onClick={() => o.openSession(x.s)}>{x.s.displayTitle}</button> · {when(x.at)}</span>
              </div>
            ))}
          </section>
        )}

        {tab === 'more' && (
          <div className="proj-grid">
            <section className="proj-sec">
              <h3 className="now-label">What Claude can use here</h3>
              {p.cwd && <FolderToolkit cwd={p.cwd} />}
            </section>
            <aside className="proj-side">
              <h3 className="now-label">Usage</h3>
              <p className="kv-line"><span>Last 5 hours</span><b>{tokens(d.usage.fiveHour)}</b></p>
              <p className="kv-line"><span>This week</span><b>{tokens(d.usage.week)}</b></p>
              {d.usage.byModel.map((m) => <p key={m.model} className="kv-line"><span>{m.model}</span><b>{Math.round(m.share * 100)}%</b></p>)}
              <p className="faint small">Input, output and cache-write tokens. Cache reads this week: {tokens(d.usage.cacheReads)}.</p>
              <h3 className="now-label" style={{ marginTop: 20 }}>Privacy</h3>
              <p className="small">{d.excluded ? 'Private: left out of search, AI summaries and new-session text.' : 'Included in search, AI summaries and new-session text.'} <button className="linkish" onClick={() => o.openSettings('privacy')}>Change</button></p>
              <h3 className="now-label" style={{ marginTop: 20 }}>Folder</h3>
              <p className="mono small wrap">{tildify(p.cwd, o.home)}</p>
              <p className="faint small">{Object.entries(p.origins).map(([k, v]) => `${v} from ${k === 'cli' ? 'the terminal' : k === 'ide' ? 'an IDE' : k === 'desktop' ? 'the desktop app' : k}`).join(', ')}</p>
            </aside>
          </div>
        )}
      </div>
      {cont && <ContinuePanel d={d} onClose={() => setCont(false)} />}
    </div>
  );
}

function SessionRow({ s, headline, compact = false }: { s: Session; headline?: string; compact?: boolean }) {
  const o = useOrbit();
  const st = s.live ? (s.live.status !== 'busy' ? 'need' : 'work') : '';
  return (
    <div className={`srow ${compact ? 'compact' : ''}`}>
      {st === 'need' ? <i className="st-wait" aria-hidden /> : st === 'work' ? <i className="st-work" aria-hidden /> : <i className="st-done" aria-hidden />}
      <button className="srow-main" onClick={() => o.openSession(s)}>
        <b>{headline ?? s.displayTitle}</b>
        <span>{headline && headline !== s.displayTitle ? `${s.displayTitle} · ` : ''}{ago(s.lastActiveAt)}{!compact && (s.prompts || s.userTurns) ? ` · ${s.prompts || s.userTurns} prompts` : ''}{!compact && s.costUSD ? ` · ${usd(s.costUSD)}` : ''}{s.live ? (st === 'need' ? ' · waiting for you' : ' · working') : ''}</span>
      </button>
      {!compact && s.capabilities?.resume && <button className="small" disabled={!o.canTerm} onClick={() => o.resume(s)}>Resume</button>}
    </div>
  );
}

function NoteRow({ h }: { h: Handoff }) {
  const o = useOrbit();
  return (
    <div className="srow compact">
      <i className="st-note" aria-hidden />
      <button className="srow-main" onClick={() => o.openHandoff(h)}><b>{h.title}</b><span>{h.kind === 'plan' ? 'Plan' : 'Note'} · {ago(h.mtime)}{h.sessionsSince ? ` · ${h.sessionsSince} newer session${h.sessionsSince === 1 ? '' : 's'}` : ''}</span></button>
    </div>
  );
}

/** How to carry on: a recommendation with its reasons, every honest alternative, and the exact text a new session would receive. */
function ContinuePanel({ d, onClose }: { d: ProjectDetail; onClose: () => void }) {
  const o = useOrbit();
  const c = d.continuation;
  const [brief, setBrief] = useState(c.brief);
  const [showBrief, setShowBrief] = useState(c.recommended === 'new');
  const ta = useRef<HTMLTextAreaElement>(null);
  const ordered = useMemo(() => [...c.options].sort((a, b) => (a.id === c.recommended ? -1 : b.id === c.recommended ? 1 : 0)), [c]);
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  useEffect(() => { if (showBrief) ta.current?.focus(); }, [showBrief]);

  const run = (opt: ContinueOption) => {
    const s = opt.sessionKey ? o.data.sessions.find((x) => x.key === opt.sessionKey) : undefined;
    if (opt.id === 'running' && s) { o.openSession(s); onClose(); }
    else if (opt.id === 'resume' && s) { o.resume(s); onClose(); }
    else if (opt.id === 'note') { const h = d.notes.find((n) => n.id === opt.noteId); if (h) { o.continueHandoff(h); onClose(); } }
    else if (opt.id === 'new') setShowBrief(true);
  };
  const startNew = async () => {
    // Exactly the text in the box: nothing added, nothing hidden.
    const t = await o.openTermHere({ mode: 'new', cwd: d.project.cwd, prompt: brief });
    if (t) { o.focusTab({ type: 'term', id: t.id }); onClose(); }
  };

  return (
    <div className="sheet-veil" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={`Continue ${d.project.name}`} onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head"><h3>Continue {d.project.name}</h3><button className="ghost small" onClick={onClose} aria-label="Close">Close</button></header>
        <p className="sheet-why"><b>Recommended:</b> {c.why}</p>
        <div className="cont-opts">
          {ordered.map((opt) => (
            <div key={opt.id} className={`cont-opt ${opt.id === c.recommended ? 'rec' : ''} ${opt.available ? '' : 'off'}`}>
              <div className="cont-text">
                <b>{opt.label}{opt.id === c.recommended && <span className="rec-tag">Recommended</span>}</b>
                {opt.title && <span className="cont-title">“{opt.title}”</span>}
                <ul>{opt.evidence.map((e, i) => <li key={i}>{e}</li>)}</ul>
                {!opt.available && opt.unavailable && <p className="cont-off">{opt.unavailable}</p>}
              </div>
              <button className={opt.id === c.recommended ? 'primary' : ''} disabled={!opt.available || (opt.id !== 'running' && !o.canTerm)} onClick={() => run(opt)}>
                {opt.id === 'running' ? 'Go to it' : opt.id === 'resume' ? 'Resume' : opt.id === 'note' ? 'Continue from note' : 'Review the summary'}
              </button>
            </div>
          ))}
        </div>
        {showBrief && (
          <div className="brief">
            <p className="brief-k">What the new session will receive. Edit anything; this exact text is sent.{c.excluded ? ' This project is private, so nothing from its history is included.' : ''}</p>
            <textarea ref={ta} value={brief} onChange={(e) => setBrief(e.target.value)} rows={14} aria-label="Opening message for the new session" />
            <div className="brief-acts">
              <button className="ghost small" onClick={() => setBrief(c.brief)} disabled={brief === c.brief}>Reset</button>
              <button className="primary" disabled={!o.canTerm || !brief.trim() || !d.project.exists} onClick={startNew}>Start new session</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
