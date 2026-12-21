import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type Handoff, type HandoffState, type IndexData, type Project, type Session, type SummaryStatus, type TermInfo } from './api';
import { SummariesPanel, Sparkle } from './components/Summaries';
import { AccountChip } from './components/AccountChip';
import { ArchivePanel } from './components/Archive';
import { OrbitCtx, sameTab, type Orbit, type Page, type Tab } from './ctx';
import { Board } from './views/Board';
import { Workspace } from './views/Workspace';
import { Timeline } from './views/Timeline';
import { Handoffs } from './views/Handoffs';
import { Search } from './views/Search';
import { Toolkit } from './views/Toolkit';
import { Agents } from './views/Agents';
import { Memory } from './views/Memory';
import { MachinesPanel } from './components/Machines';
import { Palette } from './components/Palette';
import { guessHome } from './util';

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
  const [theme, setTheme] = useState<'dark' | 'light'>(() => (ls('orbit.theme') as 'dark' | 'light') || 'dark');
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

  useEffect(() => { document.documentElement.dataset.theme = theme; lsSet('orbit.theme', theme); }, [theme]);
  useEffect(() => { lsSet('orbit.page', page); }, [page]);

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
    focusTab({ type: 'project', cwd });
  }, [focusTab]);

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
  const live = data.sessions.filter((s) => s.live);
  const waiting = live.filter((s) => s.live!.status !== 'busy').length;

  const ctx: Orbit = {
    data, home, page, setPage, terms, termSession, tabs, activeTab,
    openSession, openProject, focusTab, closeTab, sessionFind, searchQuery, setSearchQuery,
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
      <div className="app">
        <header className="topbar">
          <button className="brand" onClick={() => setPage('board')} aria-label="Orbit home">
            <span className="brand-mark" aria-hidden /><span>orbit</span>
          </button>
          <nav className="pages" role="tablist">
            {(['board', 'workspace', 'timeline', 'search', 'handoffs', 'agents', 'memory', 'toolkit'] as Page[]).map((p) => (
              <button key={p} role="tab" aria-selected={page === p} className={page === p ? 'on' : ''} onClick={() => setPage(p)}>
                {p === 'board' ? 'Board' : p === 'workspace' ? `Workspace${tabs.length ? ` · ${tabs.length}` : ''}` : p === 'timeline' ? 'Timeline' : p === 'search' ? 'Search' : p === 'toolkit' ? 'Toolkit' : p === 'agents' ? 'Agents' : p === 'memory' ? 'Memory' : 'Handoffs'}
              </button>
            ))}
          </nav>
          <button className="searchbox" onClick={() => setPalette(true)}>
            <span>Search sessions, folders, prompts</span><kbd>⌘K</kbd>
          </button>
          <div className="top-right">
            {data.account && <AccountChip a={data.account} />}
            {data.demo && <span className="demochip" title="Orbit is showing generated sample data, not your sessions">Demo data</span>}
            <button className={`livechip ${live.length ? 'on' : ''}`} onClick={() => setPage('board')} title="Sessions running now">
              <span className={`dot ${live.length ? 'busy' : 'ended'}`} /> {live.length} live{waiting ? <b> · {waiting} waiting</b> : null}
            </button>
            <button className={`iconbtn sumbtn ${sumBusy ? 'busy' : ''}`} onClick={() => setSumPanel({})}
              title={sumBusy ? `Summarizing · ${summaries!.batch.done} of ${summaries!.batch.total} done` : 'Session summaries'} aria-label="Session summaries">
              <Sparkle size={16} />{sumBusy && <i className="sumbtn-n">{summaries!.pending.length}</i>}
            </button>
            <button className={`iconbtn ${notify ? 'on' : ''}`} onClick={toggleNotify} title={notify ? 'Notifications on' : 'Notify me when a session is waiting'} aria-pressed={notify}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></svg>
            </button>
            <button className="iconbtn" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} title="Switch theme" aria-label="Switch theme">
              {theme === 'dark'
                ? <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
                : <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /></svg>}
            </button>
          </div>
        </header>

        <main className="page">
          {page === 'board' && <Board />}
          {page === 'timeline' && <Timeline />}
          {page === 'search' && <Search />}
          {page === 'handoffs' && <Handoffs />}
          {page === 'agents' && <Agents />}
          {page === 'memory' && <Memory />}
          {page === 'toolkit' && <Toolkit />}
          {/* Workspace stays mounted so terminals keep their screen while you look elsewhere. */}
          <div className="page-ws" hidden={page !== 'workspace'}><Workspace /></div>
        </main>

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

function ls(k: string) { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k: string, v: string) { try { localStorage.setItem(k, v); } catch {} }
