import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type Project, type Session, type SessionDetail } from '../api';
import { sameTab, tabId, useOrbit, type Tab } from '../ctx';
import { Dot, OriginTag, SessionTip, Spark } from '../components/bits';
import { Clip } from '../components/Clip';
import { InfoTip } from '../components/InfoTip';
import { TermView } from '../components/TerminalDock';
import { SessionPane } from './SessionPane';
import { FolderToolkit } from '../components/FolderToolkit';
import { bytes as archBytes } from '../components/Archive';
import { ExportHandoff } from '../components/ExportHandoff';
import { ORIGIN_LABEL, ago, compact, duration, sessionMatches, status, tildify, usd, when } from '../util';

const PER_PROJECT = 6;

export function Workspace() {
  const o = useOrbit();
  const [details, setDetails] = useState<Record<string, SessionDetail>>({});
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [infoOpen, setInfoOpen] = useState(true);

  const active = o.activeTab;
  const activeSessionKey = active?.type === 'session' ? active.key : active?.type === 'term' ? o.termSession[active.id] : undefined;
  const activeSession = activeSessionKey ? o.data.sessions.find((s) => s.key === activeSessionKey) : undefined;
  const activeProjectCwd = active?.type === 'project' ? active.cwd : activeSession?.cwd ?? (active?.type === 'term' ? o.terms.find((t) => t.id === active.id)?.cwd : undefined);

  // Load detail for the visible session; refresh when it changes on disk (lastActiveAt moves).
  useEffect(() => {
    if (!activeSession) return;
    let alive = true;
    api.session(activeSession.key)
      .then((d) => alive && setDetails((x) => ({ ...x, [d.key]: d })))
      .catch((e) => alive && setErrs((x) => ({ ...x, [activeSession.key]: e.message })));
    return () => { alive = false; };
  }, [activeSession?.key, activeSession?.lastActiveAt]);

  return (
    <div className={`ws ${infoOpen ? 'info-open' : ''}`}>
      <Tree activeProject={activeProjectCwd ?? null} activeKey={activeSessionKey} />
      <section className="ws-center">
        <nav className="tabbar" role="tablist">
          {o.tabs.map((t) => <TabButton key={tabId(t)} t={t} />)}
          <span className="grow" />
          <button className="ghost small" disabled={!o.canTerm} onClick={() => o.shellHere(activeProjectCwd ?? null)} title="New shell in this folder">+ Shell</button>
          <button className={`ghost small ${infoOpen ? 'on' : ''}`} onClick={() => setInfoOpen((v) => !v)} title="Toggle info panel">Info</button>
        </nav>
        <div className="ws-stage">
          {o.terms.map((t) => <TermView key={t.id} term={t} active={active?.type === 'term' && active.id === t.id} />)}
          {active?.type === 'session' && (
            <div className="stage-pane"><SessionPane d={details[active.key] ?? null} err={errs[active.key] ?? null} initialFind={o.sessionFind[active.key]} /></div>
          )}
          {active?.type === 'project' && <div className="stage-pane"><ProjectPane cwd={active.cwd} /></div>}
          {!active && (
            <div className="pane-empty big">
              <h2>Nothing open</h2>
              <p>Pick a session on the left, or press <kbd>⌘K</kbd> to jump anywhere.</p>
            </div>
          )}
        </div>
      </section>
      {infoOpen && <InfoPanel s={activeSession} d={activeSession ? details[activeSession.key] : undefined} projectCwd={activeProjectCwd ?? null} />}
    </div>
  );
}

function TabButton({ t }: { t: Tab }) {
  const o = useOrbit();
  const on = sameTab(t, o.activeTab);
  let label = '', kind = '', dead = false;
  if (t.type === 'session') {
    const s = o.data.sessions.find((x) => x.key === t.key);
    label = s?.displayTitle ?? 'Session'; kind = 'Read';
  } else if (t.type === 'term') {
    const term = o.terms.find((x) => x.id === t.id);
    label = term?.title ?? 'Terminal'; kind = '›_'; dead = !!term?.exited;
  } else {
    label = t.cwd.split(/[\\/]/).filter(Boolean).pop() ?? t.cwd; kind = 'Folder';
  }
  return (
    <div role="tab" aria-selected={on} className={`tab ${on ? 'on' : ''} ${dead ? 'dead' : ''} t-${t.type}`} onClick={() => o.focusTab(t)}
      onAuxClick={(e) => e.button === 1 && o.closeTab(t)}>
      <span className="tab-kind">{kind}</span>
      <Clip className="tab-label" text={label} />
      <button className="tab-x" aria-label={`Close ${label}`} onClick={(e) => { e.stopPropagation(); o.closeTab(t); }}>×</button>
    </div>
  );
}

function Tree({ activeProject, activeKey }: { activeProject: string | null; activeKey?: string }) {
  const o = useOrbit();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [more, setMore] = useState<Record<string, boolean>>({});
  const scroller = useRef<HTMLDivElement>(null);
  const q = o.treeFilter;

  const groups = useMemo(() => {
    const by = new Map<string, Session[]>();
    for (const s of o.data.sessions) {
      if (!sessionMatches(s, q)) continue;
      const k = s.cwd ?? '';
      if (!by.has(k)) by.set(k, []);
      by.get(k)!.push(s);
    }
    return o.data.projects
      .filter((p) => by.has(p.cwd ?? ''))
      .map((p) => ({ p, items: by.get(p.cwd ?? '')! }));
  }, [o.data, q]);

  useEffect(() => {
    if (!o.projectFocus) return;
    setOpen((x) => ({ ...x, [o.projectFocus!]: true }));
    requestAnimationFrame(() => scroller.current?.querySelector(`[data-cwd="${CSS.escape(o.projectFocus!)}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  }, [o.projectFocus]);

  return (
    <aside className="tree">
      <div className="tree-head">
        <input className="field" placeholder="Filter sessions" value={q} onChange={(e) => o.setTreeFilter(e.target.value)} />
        {q && <p className="dim small">{groups.reduce((a, g) => a + g.items.length, 0)} matches in {groups.length} folders</p>}
      </div>
      <div className="tree-body" ref={scroller}>
        {groups.map(({ p, items }) => {
          const k = p.cwd ?? '';
          const isOpen = q ? true : open[k] ?? (p.live > 0 || k === activeProject);
          const list = more[k] || q ? items : items.slice(0, PER_PROJECT);
          return (
            <div key={k} className={`tnode ${k === activeProject ? 'here' : ''}`} data-cwd={k}>
              <div className="tnode-head">
                <button className="tnode-toggle" onClick={() => setOpen((x) => ({ ...x, [k]: !isOpen }))} aria-expanded={isOpen}>
                  <span className="caret">{isOpen ? '▾' : '▸'}</span>
                  <Clip className="tnode-name" text={p.name} />
                  {p.live > 0 && <span className="dot busy" />}
                  <span className="count">{items.length}</span>
                </button>
                {p.cwd && <button className="tnode-open" title="Open folder overview" onClick={() => o.openProject(p)}>›</button>}
              </div>
              {isOpen && (
                <ul>
                  {list.map((s) => (
                    <li key={s.key} className={`tleaf ${s.key === activeKey ? 'on' : ''} ${status(s)}`} onClick={() => o.openSession(s)}>
                      <Dot s={s} />
                      <div className="tleaf-main">
                        <Clip text={s.displayTitle} />
                        <span className="tleaf-meta">{ORIGIN_LABEL[s.origin]} · {ago(s.lastActiveAt)}{!s.transcript && s.origin !== 'desktop' ? ' · prompts only' : ''}</span>
                      </div>
                      <span onClick={(e) => e.stopPropagation()}><InfoTip onOpen={() => o.openSession(s)}><SessionTip s={s} /></InfoTip></span>
                    </li>
                  ))}
                  {!q && !more[k] && items.length > PER_PROJECT && (
                    <li className="tmore"><button className="linkish" onClick={() => setMore((x) => ({ ...x, [k]: true }))}>Show {items.length - PER_PROJECT} more</button></li>
                  )}
                </ul>
              )}
            </div>
          );
        })}
        {groups.length === 0 && <p className="dim pad">No sessions match “{q}”.</p>}
      </div>
    </aside>
  );
}

function ProjectPane({ cwd }: { cwd: string }) {
  const o = useOrbit();
  const p = o.data.projects.find((x) => x.cwd === cwd) as Project | undefined;
  const items = o.data.sessions.filter((s) => s.cwd === cwd);
  if (!p) return <div className="pane-empty">Folder not found.</div>;
  return (
    <div className="ppane">
      <header>
        <p className="eyebrow mono">{tildify(p.cwd, o.home)}</p>
        <h1>{p.name}</h1>
        <div className="ppane-stats">
          <span><b>{p.sessions}</b> sessions</span>
          <span><b>{usd(p.costUSD)}</b> spent</span>
          <span>last active <b>{ago(p.lastActiveAt)}</b></span>
          {Object.entries(p.origins).map(([k, v]) => <OriginTag key={k} o={k as Session['origin']} />).concat()}
        </div>
        <Spark activity={p.activity} live={p.live} h={44} />
        <div className="row-actions">
          <button className="primary" disabled={!p.exists || !o.canTerm} onClick={() => o.newHere(p.cwd)}>New Claude session</button>
          <button disabled={!p.exists || !o.canTerm} onClick={() => o.shellHere(p.cwd)}>Shell here</button>
          <button className="ghost" disabled={!p.exists} onClick={() => o.reveal(p.cwd!)}>Show in Finder</button>
        </div>
        <FolderToolkit cwd={p.cwd!} />
        {(() => { const h = o.handoffsFor(p.cwd)[0]; return h ? (
          <div className="hcallout">
            <span className="hcard-ico">⇄</span>
            <div className="grow">
              <p className="eyebrow">Latest handoff · {ago(h.mtime)}{h.sessionsSince ? ` · ${h.sessionsSince} newer sessions since` : ''}</p>
              <Clip text={h.title} />
            </div>
            <button className="small ghost" onClick={() => o.openHandoff(h)}>Read</button>
            <button className="small primary" disabled={!o.canTerm} onClick={() => o.continueHandoff(h)}>Continue from it</button>
          </div>) : null; })()}
      </header>
      <table className="stable">
        <thead><tr><th /><th>Session</th><th>From</th><th>Last active</th><th>Prompts</th><th>Cost</th><th /></tr></thead>
        <tbody>
          {items.map((s) => (
            <tr key={s.key} onClick={() => o.openSession(s)}>
              <td><Dot s={s} /></td>
              <td className="stitle"><Clip text={s.displayTitle} /></td>
              <td><OriginTag o={s.origin} machine={s.machine} /></td>
              <td className="dim">{ago(s.lastActiveAt)}</td>
              <td className="num">{s.prompts || s.userTurns || '—'}</td>
              <td className="num">{usd(s.costUSD)}</td>
              <td onClick={(e) => e.stopPropagation()}>{s.resumable && <button className="small" disabled={!o.canTerm} onClick={() => o.resume(s)}>Resume</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function InfoPanel({ s, d, projectCwd }: { s?: Session; d?: SessionDetail; projectCwd: string | null }) {
  const o = useOrbit();
  const [copied, setCopied] = useState('');
  const [exporting, setExporting] = useState(false);
  const copy = (k: string, t: string) => navigator.clipboard?.writeText(t).then(() => { setCopied(k); setTimeout(() => setCopied(''), 1200); });

  if (!s) {
    const p = projectCwd ? o.data.projects.find((x) => x.cwd === projectCwd) : null;
    return (
      <aside className="info-panel">
        {p ? (
          <>
            <p className="eyebrow">Folder</p>
            <h3>{p.name}</h3>
            <p className="mono dim wrap">{tildify(p.cwd, o.home)}</p>
            <dl className="kv">
              <dt>Sessions</dt><dd>{p.sessions}</dd>
              <dt>Live</dt><dd>{p.live}</dd>
              <dt>Spent</dt><dd>{usd(p.costUSD)}</dd>
              <dt>Last active</dt><dd>{ago(p.lastActiveAt)}</dd>
            </dl>
            <HandoffList cwd={p.cwd} />
          </>
        ) : <p className="dim pad">Open a session to see its details here.</p>}
      </aside>
    );
  }
  const st = status(s);
  // Deleted by Claude Code: the command puts it back from Orbit's archive first.
  const pre = s.archive?.state === 'only' ? `orbit restore ${s.id} && ` : '';
  // Remote: the same command, run on that machine over ssh.
  const host = s.machine ? o.data.machines?.find((m) => m.name === s.machine)?.host ?? s.machine : null;
  const inner = `${pre}cd ${JSON.stringify(host ? s.remoteCwd ?? '~' : s.cwd ?? '~')} && claude --resume ${s.id}`;
  const cmd = host ? `ssh -t ${host} '${inner.replace(/'/g, `'\\''`)}'` : inner;
  return (
    <aside className="info-panel">
      <p className="eyebrow"><Dot s={s} /> {st === 'busy' ? 'Working now' : st === 'idle' ? 'Waiting for you' : 'Ended'} · {ORIGIN_LABEL[s.origin]}</p>
      <Clip as="h3" text={s.displayTitle} lines={4} />
      <p className="mono dim wrap">{tildify(s.cwd, o.home)}{s.gitBranch && <span className="branch"> ⎇ {s.gitBranch}</span>}</p>
      <div className="info-actions">
        {s.resumable && <button className="primary" disabled={!o.canTerm} onClick={() => o.resume(s)}>{s.archive?.state === 'only' ? 'Restore and resume' : 'Resume in terminal'}</button>}
        {s.archive?.state === 'only' && <p className="note">Claude Code deleted this transcript. Orbit kept a copy and puts it back when you resume.</p>}
        {!s.resumable && <p className="note">{s.origin === 'desktop' ? 'Continue this one in the Claude Desktop app.' : s.cwdExists ? 'Transcript deleted by Claude Code. Start fresh with context instead:' : 'Folder no longer exists.'}</p>}
        {s.cwdExists && <button disabled={!o.canTerm} onClick={() => o.newHere(s.cwd, handoffPrompt(s))}>New session with this context</button>}
        <div className="row-actions">
          {s.cwdExists && <button className="small" disabled={!o.canTerm} onClick={() => o.shellHere(s.cwd)}>Shell</button>}
          {s.cwdExists && <button className="small ghost" onClick={() => o.reveal(s.cwd!)}>Folder</button>}
          {s.desktop?.outputsDir && <button className="small ghost" onClick={() => o.reveal(s.desktop!.outputsDir!)}>Outputs</button>}
          {s.cwd && <button className="small ghost" onClick={() => o.openProject(s.cwd)}>All in folder</button>}
          {!s.machine && <button className="small ghost" onClick={() => setExporting(true)} title="Write this session up as a handoff note">Handoff note</button>}
        </div>
        {exporting && <ExportHandoff s={s} onClose={() => setExporting(false)} />}
      </div>
      <dl className="kv">
        <dt>Started</dt><dd>{when(s.startedAt)}</dd>
        <dt>Last active</dt><dd>{ago(s.lastActiveAt)}</dd>
        <dt>Span</dt><dd>{duration(s.startedAt, s.lastActiveAt)}</dd>
        <dt>Prompts</dt><dd>{s.prompts || s.userTurns || '—'}</dd>
        <dt>Model</dt><dd className="mono">{s.model?.replace(/^claude-/, '') ?? '—'}</dd>
        <dt>Cost</dt><dd>{usd(s.costUSD)}</dd>
        <dt>Tokens in</dt><dd>{s.tokens ? compact(s.tokens.input + s.tokens.cacheRead + s.tokens.cacheWrite) : '—'}</dd>
        <dt>Tokens out</dt><dd>{compact(s.tokens?.output)}</dd>
        {s.linesAdded != null && <><dt>Lines</dt><dd><span className="add">+{s.linesAdded}</span> <span className="del">−{s.linesRemoved}</span></dd></>}
        {s.archive && <><dt>Archive</dt><dd>{s.archive.state === 'only' ? 'Only copy' : 'Backed up'} · {archBytes(s.archive.gzBytes)}</dd></>}
        <dt>Files edited</dt><dd>{d?.filesTouched?.length ?? s.filesTouchedCount ?? 0}</dd>
        {s.version && <><dt>Claude Code</dt><dd className="mono">{s.version}</dd></>}
      </dl>
      <div className="copyrow">
        <span className="eyebrow">Session id</span>
        <button className="copy mono" onClick={() => copy('id', s.id)}>{copied === 'id' ? 'Copied' : s.id}</button>
      </div>
      {s.resumable && (
        <div className="copyrow">
          <span className="eyebrow">Resume from any terminal</span>
          <button className="copy mono" onClick={() => copy('cmd', cmd)} title="Copies the full command">{copied === 'cmd' ? 'Copied' : host ? cmd : `${pre}cd ${JSON.stringify(tildify(s.cwd, o.home))} && claude --resume ${s.id}`}</button>
        </div>
      )}
      <HandoffList cwd={s.cwd} />
    </aside>
  );
}

function HandoffList({ cwd }: { cwd: string | null | undefined }) {
  const o = useOrbit();
  const list = o.handoffsFor(cwd);
  if (!list.length) return null;
  return (
    <div className="hlinks">
      <p className="eyebrow">Handoffs in this folder · {list.length}</p>
      {list.slice(0, 5).map((h) => (
        <div key={h.id} className="hlink">
          <button className="hlink-main" onClick={() => o.openHandoff(h)}>
            <Clip text={h.title} />
            <span className="tleaf-meta">{ago(h.mtime)}{h.latest ? ' · latest' : ''}{h.sessionsSince ? ` · ${h.sessionsSince} newer sessions` : ''}</span>
          </button>
          <button className="small" disabled={!o.canTerm} onClick={() => o.continueHandoff(h)} title="Start Claude in this folder reading this handoff">Continue</button>
        </div>
      ))}
    </div>
  );
}

export function handoffPrompt(s: Session) {
  return `Continue from a previous Claude Code session in this folder (id ${s.id}${s.displayTitle ? `, "${s.displayTitle.slice(0, 120)}"` : ''}). `
    + `Its last request was: "${(s.lastPrompt ?? s.firstPrompt ?? '').slice(0, 600)}". Check the folder state and ask me what to pick up first.`;
}
