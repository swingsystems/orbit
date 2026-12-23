import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type ContinueOption, type Decision, type Handoff, type Objective, type Overlap, type ProjectDetail, type Session } from '../api';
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
  const [dec, setDec] = useState<{ decisions: Decision[]; unsourced: number; excluded?: boolean } | null>(null);
  const [over, setOver] = useState<Overlap[]>([]);
  const [decTick, setDecTick] = useState(0);
  const p = o.data.projects.find((x) => x.cwd === cwd);
  const stamp = p ? `${p.lastActiveAt}|${p.live}|${p.sessions}` : '';

  useEffect(() => { setTab('overview'); setCont(false); }, [cwd]);
  useEffect(() => {
    let alive = true;
    api.project(cwd).then((r) => { if (alive) { setD(r); setErr(null); } }).catch((e) => alive && setErr(e.message));
    api.decisions(cwd).then((r) => { if (alive) setDec(r); }).catch(() => {});
    api.overlaps(cwd).then((r) => { if (alive) setOver(r.overlaps); }).catch(() => {});
    return () => { alive = false; };
  }, [cwd, stamp, decTick]);

  if (err) return <div className="pane-empty error">{err}</div>;
  if (!d || !p) return <div className="pane-empty"><div className="spinner" /> Reading the project…</div>;

  const sessions = d.sessions;
  const latestWithSummary = sessions.find((s) => d.summaries[s.key]);
  const sum = latestWithSummary ? d.summaries[latestWithSummary.key] : null;
  const open = [...new Set(sessions.slice(0, 5).flatMap((s) => d.summaries[s.key]?.open ?? []))].slice(0, 8);
  const notes = [...d.notes].sort((a, b) => b.mtime - a.mtime);
  const knowledgeCount = (d.memory?.instructions.length ?? 0) + (d.memory?.notes.length ?? 0) + notes.length;
  const tabs: [TabId, string, number | null][] = [
    ['overview', 'Overview', null], ['conversations', 'Sessions', sessions.length], ['outputs', 'Files', d.outputs.length],
    ['knowledge', 'Memory', knowledgeCount], ['decisions', 'Decisions', dec?.decisions.length ?? null], ['more', 'More', null],
  ];

  return (
    <div className="proj">
      <div className="proj-page">
        <header className="proj-head">
          <span className="pav huge" style={{ background: avatarColor(p.name) }} aria-hidden>{initials(p.name)}</span>
          <div className="proj-title">
            <h2>{p.name}{d.excluded && <span className="chip-private" title="Never sent to Claude for summaries, and nothing from its history goes into a new session's opening message">Not sent to AI</span>}</h2>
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
              {over.length > 0 && <OverlapNote list={over} cwd={cwd} />}
              <Objectives cwd={cwd} sessions={sessions} summaries={d.summaries} stamp={stamp} />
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
              <h3 className="now-label">Recent sessions</h3>
              {sessions.slice(0, 5).map((s) => <SessionRow key={s.key} s={s} headline={o.data.headlines?.[s.key]} compact />)}
              {notes.length > 0 && (
                <>
                  <h3 className="now-label" style={{ marginTop: 20 }}>Handoffs & plans</h3>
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
            <p className="faint proj-note">Files Claude edited in this project, as recorded in its sessions. Earlier versions of each file are listed in a session's Changes tab.</p>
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
              <h3 className="now-label">Memory</h3>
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
              <h3 className="now-label">Handoffs & plans</h3>
              {notes.length ? notes.map((h) => <NoteRow key={h.id} h={h} />) : <p className="dim">No notes yet. Write one from a session (Handoff note) to make continuing easier.</p>}
            </aside>
          </div>
        )}

        {tab === 'decisions' && (
          <section className="proj-sec">
            <p className="faint proj-note">Decisions the AI summaries found in this project's sessions, each with the message it came from. Mark the ones you stand by as accepted, and correct or retire the rest; Orbit remembers.</p>
            {!dec ? <div className="spinner" />
              : dec.excluded ? <p className="dim">This project is set to “Don't send to AI”, so it has no AI summaries to take decisions from.</p>
              : dec.decisions.length === 0 ? <p className="dim">No decisions with a source yet. Summaries list decisions when a session makes one.</p>
              : dec.decisions.map((x) => <DecisionRow key={x.id} x={x} cwd={cwd} all={dec.decisions} onChange={() => setDecTick((n) => n + 1)} />)}
            {dec && dec.unsourced > 0 && <p className="faint small">{dec.unsourced} decision{dec.unsourced === 1 ? '' : 's'} from summaries {dec.unsourced === 1 ? 'is' : 'are'} not shown because Orbit could not find the message {dec.unsourced === 1 ? 'it' : 'they'} came from.</p>}
          </section>
        )}

        {tab === 'more' && (
          <div className="proj-grid">
            <section className="proj-sec">
              <h3 className="now-label">Plugins, MCP and skills</h3>
              {p.cwd && <FolderToolkit cwd={p.cwd} />}
            </section>
            <aside className="proj-side">
              <h3 className="now-label">Usage</h3>
              <p className="kv-line"><span>Last 5 hours</span><b>{tokens(d.usage.fiveHour)}</b></p>
              <p className="kv-line"><span>This week</span><b>{tokens(d.usage.week)}</b></p>
              {d.usage.byModel.map((m) => <p key={m.model} className="kv-line"><span>{m.model}</span><b>{Math.round(m.share * 100)}%</b></p>)}
              <p className="faint small">Input, output and cache-write tokens. Cache reads this week: {tokens(d.usage.cacheReads)}.</p>
              {!!d.usage.codexWeek && <p className="faint small">Codex in this project this week: {tokens(d.usage.codexWeek)} tokens, counted separately (Codex has its own limits).</p>}
              <h3 className="now-label" style={{ marginTop: 20 }}>Privacy</h3>
              <p className="small">{d.excluded ? 'Not sent to AI: no AI summaries, and nothing from its history goes into a new session\'s opening message.' : 'AI summaries and new-session text may use this project\'s history.'} <button className="linkish" onClick={() => o.openSettings('privacy')}>Change</button></p>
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
  // Unedited: the portable version (names the folder). Edited: exactly what you wrote.
  const copyPortable = async () => {
    try { await navigator.clipboard.writeText(brief === c.brief ? c.portable ?? brief : brief); o.flash('Copied. Paste it into Codex, ChatGPT or any assistant.'); }
    catch { o.flash('Copy failed: your browser blocked the clipboard. Select the text and copy it instead.'); }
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
            <p className="brief-k">What the new session will receive. Edit anything; this exact text is sent.{c.excluded ? ' This project is set to “Don\'t send to AI”, so nothing from its history is included.' : ''}</p>
            <textarea ref={ta} value={brief} onChange={(e) => setBrief(e.target.value)} rows={14} aria-label="Opening message for the new session" />
            <div className="brief-acts">
              <button className="ghost small" onClick={() => setBrief(c.brief)} disabled={brief === c.brief}>Reset</button>
              <button className="ghost small" onClick={copyPortable} title="The same context, with the project folder named, to paste into Codex, ChatGPT or any assistant">Copy for another tool</button>
              <button className="primary" disabled={!o.canTerm || !brief.trim() || !d.project.exists} onClick={startNew}>Start new session</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const STATE: Record<Decision['state'], string> = { proposed: 'Reported', accepted: 'Accepted', superseded: 'Superseded', corrected: 'Corrected' };

/** One decision: what was decided, where (a link to the message), and your verdict on it. */
function DecisionRow({ x, cwd, all, onChange }: { x: Decision; cwd: string; all: Decision[]; onChange: () => void }) {
  const o = useOrbit();
  const [fix, setFix] = useState<string | null>(null);
  const [sup, setSup] = useState(false);
  const act = async (action: 'accept' | 'supersede' | 'correct' | 'reset', extra: { correction?: string; supersededBy?: string } = {}) => {
    try { await api.markDecision({ id: x.id, cwd, text: x.text, action, ...extra }); setFix(null); setSup(false); onChange(); } catch (e) { o.flash((e as Error).message); }
  };
  const open = (src: Decision['sources'][number]) => { const s = o.data.sessions.find((y) => y.key === src.key); if (s) o.openSession(s, undefined, src.seq); };
  const by = x.supersededBy ? all.find((y) => y.id === x.supersededBy) : null;
  return (
    <div className={`dec-row ${x.state}`}>
      <div className="dec-main">
        <span className={`olabel ${x.state === 'accepted' ? 'accepted' : x.state === 'proposed' ? 'reported' : 'muted'}`}>{STATE[x.state]}</span>
        <p className={x.state === 'superseded' || x.state === 'corrected' ? 'struck' : ''}>{x.text}</p>
      </div>
      {x.correction && <p className="dec-fix"><b>Corrected:</b> {x.correction}</p>}
      {x.state === 'superseded' && <p className="dec-fix faint">{by ? <>Replaced by “{by.text}”</> : 'No longer applies.'}</p>}
      <p className="faint small dec-src">
        From {x.sources.slice(0, 3).map((src, i) => <span key={`${src.key}:${src.seq}`}>{i ? ', ' : ''}<button className="linkish" onClick={() => open(src)} title={src.excerpt}>“{src.title}”</button></span>)}
        {x.sources.length > 3 ? ` and ${x.sources.length - 3} more` : ''} · {when(x.lastAt)}
      </p>
      <blockquote className="dec-quote">{x.sources[0].excerpt}</blockquote>
      {fix != null ? (
        <div className="dec-edit">
          <textarea rows={2} value={fix} onChange={(e) => setFix(e.target.value)} aria-label="Corrected decision" />
          <button className="ghost small" onClick={() => setFix(null)}>Cancel</button>
          <button className="primary small" disabled={!fix.trim()} onClick={() => act('correct', { correction: fix })}>Save correction</button>
        </div>
      ) : sup ? (
        <div className="dec-edit">
          <select aria-label="Replaced by" defaultValue="" onChange={(e) => act('supersede', { supersededBy: e.target.value || undefined })}>
            <option value="" disabled>Replaced by which decision?</option>
            {all.filter((y) => y.id !== x.id).map((y) => <option key={y.id} value={y.id}>{y.text.slice(0, 90)}</option>)}
          </select>
          <button className="ghost small" onClick={() => act('supersede')}>It just no longer applies</button>
          <button className="ghost small" onClick={() => setSup(false)}>Cancel</button>
        </div>
      ) : (
        <div className="dec-acts">
          {x.state === 'proposed' ? <>
            <button className="small" onClick={() => act('accept')}>Accept</button>
            <button className="ghost small" onClick={() => setFix(x.text)}>Correct</button>
            <button className="ghost small" onClick={() => setSup(true)}>Superseded</button>
          </> : <button className="ghost small" onClick={() => act('reset')}>Undo</button>}
        </div>
      )}
    </div>
  );
}

/** Two sessions edited the same file within a day: one may undo the other's work. */
export function OverlapNote({ list, cwd }: { list: Overlap[]; cwd?: string | null }) {
  const o = useOrbit();
  const rel = (f: string, c: string | null) => (c && f.startsWith(c + '/') ? f.slice(c.length + 1) : f.split('/').pop());
  const first = list[0];
  return (
    <div className="overlap" role="note">
      <b>{list.length === 1 ? 'Two sessions edited the same file' : `${list.length} files were edited by more than one session`}</b>
      <span> in the last day{first.live ? ', and one is still running' : ''}. One may overwrite the other's changes.</span>
      <ul>
        {list.slice(0, 4).map((x) => (
          <li key={x.file}><code>{rel(x.file, cwd ?? x.cwd)}</code>: {x.sessions.map((s, i) => <span key={s.key}>{i ? ' and ' : ''}<button className="linkish" onClick={() => { const ss = o.data.sessions.find((y) => y.key === s.key); if (ss) o.openSession(ss); }}>{s.title}</button>{s.live ? ' (running)' : ''}</span>)}</li>
        ))}
      </ul>
    </div>
  );
}

/** Pieces of work that span several sessions: confirmed ones first, then Orbit's suggestions (one click to confirm). */
function Objectives({ cwd, sessions, summaries, stamp }: { cwd: string; sessions: Session[]; summaries: ProjectDetail['summaries']; stamp: string }) {
  const o = useOrbit();
  const [d, setD] = useState<{ suggested: Objective[]; confirmed: Objective[] } | null>(null);
  const [tick, setTick] = useState(0);
  const [rename, setRename] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => { let alive = true; api.objectives(cwd).then((r) => alive && setD(r)).catch(() => {}); return () => { alive = false; }; }, [cwd, stamp, tick]);
  if (!d || (!d.suggested.length && !d.confirmed.length)) return null;
  const byKey = new Map(sessions.map((s) => [s.key, s]));
  const act = async (b: Parameters<typeof api.setObjective>[0], msg?: string) => { try { await api.setObjective(b); if (msg) o.flash(msg); setRename(null); setTick((n) => n + 1); } catch (e) { o.flash((e as Error).message); } };
  const list = (keys: string[]) => keys.map((k) => byKey.get(k)).filter((s): s is Session => !!s);
  return (
    <div className="objs">
      {d.confirmed.map((x) => {
        const ss = list(x.sessions);
        const open = [...new Set(ss.flatMap((s) => summaries[s.key]?.open ?? []))].slice(0, 4);
        return (
          <section key={x.id} className="obj">
            <div className="obj-head">
              {rename?.id === x.id
                ? <form className="obj-rename" onSubmit={(e) => { e.preventDefault(); act({ action: 'rename', id: x.id, cwd, name: rename.name }); }}>
                    <input className="field small" value={rename.name} onChange={(e) => setRename({ id: x.id, name: e.target.value })} aria-label="Objective name" autoFocus />
                    <button className="small primary" disabled={!rename.name.trim()}>Save</button>
                    <button type="button" className="small ghost" onClick={() => setRename(null)}>Cancel</button>
                  </form>
                : <><span className="obj-k">Objective</span><b>{x.name}</b><span className="faint small">{ss.length} sessions</span><span className="grow" />
                    <button className="linkish small" onClick={() => setRename({ id: x.id, name: x.name })}>Rename</button>
                    <button className="linkish small" onClick={() => act({ action: 'delete', id: x.id, cwd }, 'Removed the objective. Its sessions are untouched.')}>Remove</button></>}
            </div>
            <ol className="obj-sessions">{ss.map((s) => <li key={s.key}><button className="linkish" onClick={() => o.openSession(s)}>{o.data.headlines?.[s.key] ?? s.displayTitle}</button> <span className="faint small">{ago(s.lastActiveAt)}</span></li>)}</ol>
            {open.length > 0 && <p className="small"><span className="faint">Still open: </span>{open.join(' · ')}</p>}
          </section>
        );
      })}
      {d.suggested.slice(0, 2).map((x) => {
        const ss = list(x.sessions);
        const because = x.why?.files.length ? `both edited ${x.why.files.map((f) => f.split('/').pop()).slice(0, 2).join(', ')}` : x.why?.words.length ? `they share “${x.why.words.slice(0, 3).join('”, “')}”` : '';
        return (
          <section key={x.id} className="obj suggested" aria-label="Suggested objective">
            <p className="obj-q"><span className="obj-k">Suggestion</span> These {ss.length} sessions look like one piece of work{because ? <span className="faint"> ({because})</span> : null}:</p>
            <ol className="obj-sessions">{ss.map((s) => <li key={s.key}><button className="linkish" onClick={() => o.openSession(s)}>{s.displayTitle}</button> <span className="faint small">{ago(s.lastActiveAt)}</span></li>)}</ol>
            <div className="obj-acts">
              <button className="small" onClick={() => act({ action: 'confirm', id: x.id, cwd, name: x.name, sessions: x.sessions }, `Grouped as “${x.name}”. Rename it any time.`)}>Group as “{x.name}”</button>
              <button className="small ghost" onClick={() => act({ action: 'dismiss', id: x.id, cwd, sessions: x.sessions })}>Not related</button>
            </div>
          </section>
        );
      })}
    </div>
  );
}
