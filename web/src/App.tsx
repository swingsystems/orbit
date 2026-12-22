import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type Handoff, type HandoffState, type IndexData, type Project, type Session, type SummaryStatus, type TermInfo } from './api';
import { SummariesPanel } from './components/Summaries';
import { AccountChip } from './components/AccountChip';
import { ArchivePanel } from './components/Archive';
import { OrbitCtx, sameTab, type Orbit, type Page, type Tab } from './ctx';
import { Board } from './views/Board';
import { Home } from './views/Home';
import { LibraryNav, LIBRARY } from './components/LibraryNav';
import { Workspace } from './views/Workspace';
import { Timeline } from './views/Timeline';
import { Handoffs } from './views/Handoffs';
import { Search } from './views/Search';
import { Toolkit } from './views/Toolkit';
import { Agents } from './views/Agents';
import { Memory } from './views/Memory';
import { MachinesPanel } from './components/Machines';
import { Palette } from './components/Palette';
import { avatarColor, guessHome, initials } from './util';
import { UsageMeter } from './components/UsageMeter';
import { ProjectsList } from './views/Projects';
import { ProjectPage } from './views/Project';

const POLL_MS = 4000;

export default function App() {
  const [data, setData] = useState<IndexData | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [page, setPage] = useState<Page>(() => (ls('orbit.page') as Page) || 'board');
  const [terms, setTerms] = useState<TermInfo[]>([]);
  const [termSession, setTermSession] = useState<Record<string, string>>({});
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeTab, setActiveTab] = useState<Tab | null>(null);
  const [palette, setPalette] = useState(false);
  const [archPanel, setArchPanel] = useState(false);
  const [machPanel, setMachPanel] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [treeFilter, setTreeFilter] = useState('');
  const [projectFocus, setProjectFocus] = useState<string | null>(null);
  // Theme follows the system unless the person picks one (Settings). 0.5 always saved "dark", so that old key is ignored.
  const [themePref, setThemePref] = useState<'system' | 'light' | 'dark'>(() => (ls('orbit.themePref') as 'system' | 'light' | 'dark') || 'system');
  const [sysDark, setSysDark] = useState(() => typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    if (typeof matchMedia === 'undefined') return;
    const m = matchMedia('(prefers-color-scheme: dark)'); const f = () => setSysDark(m.matches);
    m.addEventListener('change', f); return () => m.removeEventListener('change', f);
  }, []);
  const theme = themePref === 'system' ? (sysDark ? 'dark' : 'light') : themePref;
  const [boardStyle, setBoardStyle] = useState<'home' | 'classic'>(() => (ls('orbit.board') === 'classic' ? 'classic' : 'home'));
  const pickBoard = (b: 'home' | 'classic') => { setBoardStyle(b); lsSet('orbit.board', b); };
  const [menu, setMenu] = useState(false);
  const [projView, setProjView] = useState<{ mode: 'list' | 'project' | 'work'; cwd: string | null }>({ mode: 'list', cwd: null });
  const [bgWaiting, setBgWaiting] = useState(0);
  useEffect(() => {
    const load = () => api.jobs().then((r) => setBgWaiting(r.jobs.filter((j) => (j.live ?? j.state) === 'blocked' && Date.now() - new Date(j.updatedAt).getTime() < 7 * 864e5).length)).catch(() => {});
    load(); const t = setInterval(load, 20e3); return () => clearInterval(t);
  }, []);
  const lastLib = useRef<Page>('search');
  const [notify, setNotify] = useState(() => ls('orbit.notify') === '1' && typeof Notification !== 'undefined' && Notification.permission === 'granted');
  const prevStatus = useRef<Record<string, string>>({});
  const [handoffs, setHandoffs] = useState<HandoffState | null>(null);
  const [handoffFocus, setHandoffFocus] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sessionFind, setSessionFind] = useState<Record<string, string>>({});
  const [summaries, setSummaries] = useState<SummaryStatus | null>(null);
  const [sumPanel, setSumPanel] = useState<{ then?: () => void } | null>(null);
  const refreshSummaries = useCallback(async () => { try { setSummaries(await api.summaries()); } catch {} }, []);
  const sumBusy = !!summaries?.pending.length;
  useEffect(() => {
    refreshSummaries();
    const id = setInterval(() => { if (document.visibilityState === 'visible') refreshSummaries(); }, sumBusy ? 2000 : 30000);
    return () => clearInterval(id);
  }, [refreshSummaries, sumBusy]);

  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  useEffect(() => { lsSet('orbit.themePref', themePref); }, [themePref]);
  useEffect(() => { lsSet('orbit.page', page); if (LIBRARY.includes(page)) lastLib.current = page; }, [page]);

  const flash = useCallback((m: string) => { setToast(m); window.setTimeout(() => setToast(null), 3000); }, []);

  const load = useCallback(() => api.index().then((d) => { setData(d); setLoadErr(null); }).catch((e) => setLoadErr(e.message)), []);
  useEffect(() => {
    load();
    api.terminals().then((t) => {
      setTerms(t);
      if (t.length) { setTabs(t.map((x) => ({ type: 'term', id: x.id }))); setActiveTab({ type: 'term', id: t[t.length - 1].id }); }
    }).catch(() => {});
    const id = setInterval(() => { if (document.visibilityState === 'visible' || notify) load(); }, POLL_MS);
    const loadH = () => api.handoffs().then(setHandoffs).catch(() => {});
    loadH();
    const hid = setInterval(() => { if (document.visibilityState === 'visible') loadH(); }, 30000);
    return () => { clearInterval(id); clearInterval(hid); };
  }, [load, notify]);

  // "Waiting on you" notifications: a live session flips busy → idle.
  useEffect(() => {
    if (!data) return;
    const next: Record<string, string> = {};
    for (const s of data.sessions) {
      if (!s.live) continue;
      next[s.key] = s.live.status;
      if (notify && prevStatus.current[s.key] === 'busy' && s.live.status !== 'busy') {
        try {
          const n = new Notification('Claude is waiting for you', { body: `${s.displayTitle.slice(0, 80)}\n${s.cwd ?? ''}`, tag: s.key });
          n.onclick = () => { window.focus(); openSessionRef.current?.(s); };
        } catch {}
      }
    }
    prevStatus.current = next;
    const waiting = data.sessions.filter((s) => s.live && s.live.status !== 'busy').length;
    document.title = waiting ? `(${waiting}) Orbit` : 'Orbit';
  }, [data, notify]);

  const focusTab = useCallback((t: Tab) => {
    setTabs((x) => (x.some((y) => sameTab(y, t)) ? x : [...x, t]));
    setActiveTab(t);
    setPage('workspace');
    setProjView((v) => ({ ...v, mode: 'work' }));
  }, []);

  const closeTab = useCallback(async (t: Tab) => {
    if (t.type === 'term') {
      await api.closeTerminal(t.id).catch(() => {});
      setTerms((x) => x.filter((y) => y.id !== t.id));
    }
    setTabs((x) => {
      const idx = x.findIndex((y) => sameTab(y, t));
      const n = x.filter((y) => !sameTab(y, t));
      setActiveTab((cur) => (sameTab(cur, t) ? n[Math.min(idx, n.length - 1)] ?? null : cur));
      return n;
    });
  }, []);

  const openSession = useCallback((s: Session, find?: string) => {
    setSessionFind((x) => ({ ...x, [s.key]: find ?? '' }));
    focusTab({ type: 'session', key: s.key });
  }, [focusTab]);
  const openSessionRef = useRef(openSession);
  openSessionRef.current = openSession;

  const openProject = useCallback((p: Project | string | null) => {
    const cwd = typeof p === 'string' ? p : p?.cwd;
    if (!cwd) return;
    setProjectFocus(cwd);
    setProjView({ mode: 'project', cwd });
    setPage('workspace');
  }, []);

  const openTerm = useCallback(async (body: Parameters<typeof api.openTerminal>[0], sessionKey?: string) => {
    try {
      const t = await api.openTerminal(body);
      setTerms((x) => [...x, t]);
      if (sessionKey) setTermSession((x) => ({ ...x, [t.id]: sessionKey }));
      focusTab({ type: 'term', id: t.id });
    } catch (e) { flash((e as Error).message); }
  }, [focusTab, flash]);

  const toggleNotify = async () => {
    if (notify) { setNotify(false); lsSet('orbit.notify', '0'); return; }
    if (typeof Notification === 'undefined') return flash('This browser cannot show notifications.');
    const p = await Notification.requestPermission();
    if (p === 'granted') { setNotify(true); lsSet('orbit.notify', '1'); flash('You will get a notification when a session starts waiting for you (while Orbit is open).'); }
    else flash('Notifications are blocked for this page in your browser settings.');
  };

  // Keyboard: ⌘K palette, / search, G then B/W/T/S/H to switch page.
  const gPressed = useRef(0);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest?.('input, textarea, .xterm');
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette((v) => !v); return; }
      if (typing) return;
      if (e.key === '/' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); setPage('search'); return; }
      if (e.key.toLowerCase() === 'g') { gPressed.current = Date.now(); return; }
      if (Date.now() - gPressed.current < 900) {
        const m: Record<string, Page> = { b: 'board', w: 'workspace', t: 'timeline', s: 'search', h: 'handoffs', a: 'agents', m: 'memory', k: 'toolkit' };
        const pg = m[e.key.toLowerCase()];
        if (pg) { setPage(pg); gPressed.current = 0; }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const home = useMemo(() => data?.home ?? guessHome(data?.projects.map((p) => p.cwd) ?? []), [data]);

  if (loadErr && !data) return <div className="boot"><p>{loadErr}</p></div>;
  if (!data) return <div className="boot"><div className="spinner big" aria-label="Loading" /></div>;

  const canTerm = data.terminal.available;
  // Breadcrumb: which project the current Projects view belongs to.
  const activeKey = activeTab?.type === 'session' ? activeTab.key : activeTab?.type === 'term' ? termSession[activeTab.id] : undefined;
  const crumbCwd = projView.mode === 'project' ? projView.cwd : projView.mode === 'work' ? (data.sessions.find((x) => x.key === activeKey)?.cwd ?? (activeTab?.type === 'term' ? terms.find((t) => t.id === activeTab.id)?.cwd : null) ?? projView.cwd) : null;
  const crumbProject = crumbCwd ? data.projects.find((p) => p.cwd === crumbCwd) ?? null : null;
  const live = data.sessions.filter((s) => s.live);
  // Same count as the Now page: waiting sessions plus background agents parked for under a week.
  const waiting = live.filter((s) => s.live!.status !== 'busy').length + bgWaiting;

  const ctx: Orbit = {
    data, home, page, setPage, terms, termSession, tabs, activeTab,
    openSession, openProject, focusTab, closeTab, sessionFind, searchQuery, setSearchQuery,
    projView, showProjects: () => { setProjView({ mode: 'list', cwd: null }); setPage('workspace'); },
    resume: (s) => openTerm({ mode: 'resume', key: s.key }, s.key),
    newHere: (cwd, prompt) => openTerm({ mode: 'new', cwd, prompt }),
    shellHere: (cwd) => openTerm({ mode: 'shell', cwd }),
    reveal: (p) => { api.reveal(p).catch((e) => flash(e.message)); },
    canTerm, treeFilter, setTreeFilter, projectFocus, flash,
    handoffs, setHandoffs, handoffFocus,
    openHandoff: (h: Handoff | string) => { setHandoffFocus(typeof h === 'string' ? h : h.id); setPage('handoffs'); },
    continueHandoff: (h: Handoff) => openTerm({ mode: 'handoff', id: h.id }),
    summaries, refreshSummaries,
    summarize: (keys) => {
      const go = () => api.summarize({ keys }).then(setSummaries).catch((e) => flash(e.message));
      if (summaries?.enabled) go(); else setSumPanel({ then: go });
    },
    openSummaries: () => setSumPanel({}),
    openArchive: () => setArchPanel(true),
    openMachines: () => setMachPanel(true),
    attachJob: (id, title) => openTerm({ mode: 'attach', id, prompt: title }),
    openTermHere: async (body, sessionKey) => {
      try {
        const t = await api.openTerminal(body);
        setTerms((x) => [...x, t]);
        setTabs((x) => [...x, { type: 'term', id: t.id }]);
        if (sessionKey) setTermSession((x) => ({ ...x, [t.id]: sessionKey }));
        return t;
      } catch (e) { flash((e as Error).message); return null; }
    },
    termOf: (s) => terms.find((t) => !t.exited && (termSession[t.id] === s.key || (!!t.pid && !!s.live && t.pid === s.live.pid))),
    cloud: (b) => openTerm({ mode: 'cloud', ...b }),
    reload: async () => { await load(); },
    restore: async (s) => {
      try {
        const r = await api.restore(s.key);
        flash(r.restored ? 'Restored. Claude Code can resume this session again.' : 'Claude Code already has this session.');
        await load();
      } catch (e) { flash((e as Error).message); }
    },
    handoffsFor: (cwd) => (cwd && handoffs ? handoffs.items.filter((h) => h.kind === 'handoff' && h.project === cwd) : []),
  };

  return (
    <OrbitCtx.Provider value={ctx}>
      <div className="app frame">
        <aside className="side glass" aria-label="Orbit">
          <button className="side-brand" onClick={() => setPage('board')} aria-label="Orbit, go to Now">
            <span className="brand-mark" aria-hidden /><span>Orbit</span>
          </button>
          <button className="side-new" onClick={() => { setPage('board'); window.setTimeout(() => window.dispatchEvent(new Event('orbit:new-work')), 0); }}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><path d="M8 3v10M3 8h10" /></svg>New work
          </button>
          <button className="side-search" onClick={() => setPalette(true)}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5 14 14" /></svg>
            <span>Search</span><kbd>⌘K</kbd>
          </button>
          <nav className="side-nav" aria-label="Places">
            <button className={page === 'board' ? 'on' : ''} aria-current={page === 'board' ? 'page' : undefined} onClick={() => setPage('board')}>
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3l2 1.5" /></svg>Now
              {waiting > 0 && <span className="side-count" title={`${waiting} waiting for you`}>{waiting}</span>}
            </button>
            <button className={page === 'workspace' ? 'on' : ''} aria-current={page === 'workspace' ? 'page' : undefined} onClick={() => { if (page === 'workspace') setProjView({ mode: 'list', cwd: null }); setPage('workspace'); }}>
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden><rect x="2" y="3" width="12" height="10" rx="2" /><path d="M2 6.5h12" /></svg>Projects
              {tabs.length > 0 && <span className="side-sub" title="Open tabs">{tabs.length}</span>}
            </button>
            <button className={LIBRARY.includes(page) ? 'on' : ''} aria-current={LIBRARY.includes(page) ? 'page' : undefined} onClick={() => setPage(LIBRARY.includes(page) ? page : lastLib.current)}>
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden><path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9" /><path d="M2.5 2.5v2.6h2.6" /><path d="M8 5.5V8l1.8 1.2" /></svg>History
            </button>
          </nav>
          <PinnedProjects onOpen={(cwd) => openProject(cwd)} projects={data.projects} />
          <div className="side-foot">
            <UsageMeter />
            <div className="gear">
              <button className={`side-settings ${sumBusy ? 'busy' : ''}`} onClick={() => setMenu((v) => !v)} aria-haspopup="menu" aria-expanded={menu}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>
                Settings{sumBusy && <i className="sumbtn-n">{summaries!.pending.length}</i>}
              </button>
              {menu && (
                <>
                  <div className="gear-veil" onClick={() => setMenu(false)} />
                  <div className="gear-menu up" role="menu" onClick={() => setMenu(false)}>
                    {data.account && <div className="gear-acct"><AccountChip a={data.account} /></div>}
                    <div className="gear-theme" role="group" aria-label="Appearance" onClick={(e) => e.stopPropagation()}>
                      {(['system', 'light', 'dark'] as const).map((t) => <button key={t} className={themePref === t ? 'on' : ''} aria-pressed={themePref === t} onClick={() => setThemePref(t)}>{t === 'system' ? 'System' : t === 'light' ? 'Light' : 'Dark'}</button>)}
                    </div>
                    <button role="menuitem" onClick={() => setSumPanel({})}>AI summaries{sumBusy ? ` · ${summaries!.batch.done} of ${summaries!.batch.total}` : ''}</button>
                    <button role="menuitem" onClick={toggleNotify}>{notify ? 'Turn off notifications' : 'Notify me when an agent is waiting'}</button>
                    <hr />
                    <button role="menuitem" onClick={() => setArchPanel(true)}>Archive and restore</button>
                    <button role="menuitem" onClick={() => setMachPanel(true)}>Other computers</button>
                    <button role="menuitem" onClick={() => { setPage('board'); pickBoard(boardStyle === 'home' ? 'classic' : 'home'); }}>{boardStyle === 'home' ? 'Use the classic board' : 'Use the new Now page'}</button>
                  </div>
                </>
              )}
            </div>
          </div>
        </aside>

        <div className="main">
          <header className="mainbar">
            {page === 'workspace' ? (
              <nav className="crumbs" aria-label="Breadcrumb">
                <button className={projView.mode === 'list' ? 'here' : ''} onClick={() => setProjView({ mode: 'list', cwd: null })}>Projects</button>
                {crumbProject && <><span aria-hidden>›</span><button className={projView.mode === 'project' ? 'here' : ''} onClick={() => openProject(crumbProject.cwd)}>{crumbProject.name}</button></>}
                {projView.mode === 'work' && <><span aria-hidden>›</span><span className="here">{activeTab?.type === 'term' ? 'Terminal' : 'Session'}</span></>}
              </nav>
            ) : <h1 className="mainbar-t">{page === 'board' ? 'Now' : 'History'}</h1>}
            <span className="grow" />
            {data.demo && <span className="demochip" title="Orbit is showing generated sample data, not your sessions">Demo data</span>}
            <span className={`livechip ${live.length ? 'on' : ''}`} title="Agents running now">
              <span className={`dot ${live.length ? 'busy' : 'ended'}`} /> {live.length} running{waiting ? <b> · {waiting} waiting for you</b> : null}
            </span>
          </header>
        <main className="page">
          {page === 'board' && (boardStyle === 'home' ? <Home /> : <Board onNew={() => pickBoard('home')} />)}
          {LIBRARY.includes(page) && (
            <div className="lib">
              <LibraryNav page={page} onArchive={() => setArchPanel(true)} />
              <div className="lib-body">
                {page === 'timeline' && <Timeline />}
                {page === 'search' && <Search />}
                {page === 'handoffs' && <Handoffs />}
                {page === 'agents' && <Agents />}
                {page === 'memory' && <Memory />}
                {page === 'toolkit' && <Toolkit />}
              </div>
            </div>
          )}
          {/* Workspace stays mounted so terminals keep their screen while you look elsewhere. */}
          {page === 'workspace' && projView.mode === 'list' && <ProjectsList />}
          {page === 'workspace' && projView.mode === 'project' && projView.cwd && <ProjectPage cwd={projView.cwd} />}
          <div className="page-ws" hidden={page !== 'workspace' || projView.mode !== 'work'}><Workspace /></div>
        </main>
        </div>

        <Palette open={palette} setOpen={setPalette} sessions={data.sessions} projects={data.projects} home={home}
          handoffs={handoffs?.items ?? []} onHandoff={(h) => ctx.openHandoff(h)}
          onSession={(s) => openSession(s)} onProject={openProject}
          onFullText={(q) => { setSearchQuery(q); setPage('search'); }}
          onAction={(a) => (a === 'shell' ? ctx.shellHere(null) : a === 'archive' ? setArchPanel(true) : a === 'machines' ? setMachPanel(true) : setPage(a))}
          onSeeAll={(q) => { setTreeFilter(q); setPage('workspace'); }} />

        {archPanel && <ArchivePanel onClose={() => setArchPanel(false)} />}
        {machPanel && <MachinesPanel onClose={() => setMachPanel(false)} />}
        {sumPanel && <SummariesPanel onClose={() => setSumPanel(null)} then={sumPanel.then} />}
        {toast && <div className="toast" role="status">{toast}</div>}
      </div>
    </OrbitCtx.Provider>
  );
}

/** Projects pinned in the session tree (☆), shown in the sidebar for one-click access. */
function PinnedProjects({ projects, onOpen }: { projects: Project[]; onOpen: (cwd: string) => void }) {
  const [pins, setPins] = useState<string[]>(() => { try { return JSON.parse(ls('orbit.tree.pins') ?? '[]'); } catch { return []; } });
  useEffect(() => { const f = () => { try { setPins(JSON.parse(ls('orbit.tree.pins') ?? '[]')); } catch {} }; window.addEventListener('focus', f); const t = setInterval(f, 3000); return () => { window.removeEventListener('focus', f); clearInterval(t); }; }, []);
  const list = pins.map((c) => projects.find((p) => p.cwd === c)).filter((p): p is Project => !!p).slice(0, 8);
  if (!list.length) return null;
  return (
    <div className="side-pins">
      <p className="side-label">Pinned</p>
      {list.map((p) => (
        <button key={p.cwd!} onClick={() => onOpen(p.cwd!)} title={p.cwd ?? ''}>
          <span className="pav" style={{ background: avatarColor(p.name) }} aria-hidden>{initials(p.name)}</span><span className="pname">{p.name}</span>
          {p.live > 0 && <span className="dot busy" aria-label="running" />}
        </button>
      ))}
    </div>
  );
}

function ls(k: string) { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k: string, v: string) { try { localStorage.setItem(k, v); } catch {} }
