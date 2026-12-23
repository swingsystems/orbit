import { useEffect, useMemo, useState } from 'react';
import { api, type Project, type ProjectHit, type Session } from '../api';
import { useOrbit } from '../ctx';
import { Spark } from '../components/bits';
import { Highlight } from '../components/Highlight';
import { ago, avatarColor, initials, tildify, usd } from '../util';

/*
 * Projects: every folder Claude Code has worked in, as projects. Each row answers "should I open it?":
 * what it is doing now (or what it last achieved), whether it needs you, and when it last moved.
 * Pinned first; projects idle for 30+ days fold away.
 */

const DAY = 864e5;
function lsPins(): string[] { try { return JSON.parse(localStorage.getItem('orbit.tree.pins') ?? '[]'); } catch { return []; } }
function lsSetPins(p: string[]) { try { localStorage.setItem('orbit.tree.pins', JSON.stringify(p)); } catch {} }

export function ProjectsList() {
  const o = useOrbit();
  const { data } = o;
  const [q, setQ] = useState('');
  const [pins, setPins] = useState<string[]>(lsPins);
  const [showIdle, setShowIdle] = useState(false);
  const togglePin = (cwd: string) => setPins((x) => { const n = x.includes(cwd) ? x.filter((c) => c !== cwd) : [...x, cwd]; lsSetPins(n); return n; });

  const byProject = useMemo(() => {
    const m = new Map<string, Session[]>();
    for (const s of data.sessions) { const k = s.cwd ?? ''; if (!m.has(k)) m.set(k, []); m.get(k)!.push(s); }
    return m;
  }, [data.sessions]);

  const ql = q.trim().toLowerCase();
  // By name or folder: each word on its own ("acme api" finds acme-api), instantly.
  const qw = ql.split(/[\s\-_/]+/).filter(Boolean);
  const list = data.projects.filter((p) => p.cwd && (!qw.length || qw.every((w) => `${p.name} ${p.cwd}`.toLowerCase().includes(w))));
  // By content: projects whose sessions, notes or summaries mention the words. After a short pause in typing.
  const [hits, setHits] = useState<{ q: string; list: ProjectHit[]; terms: string[] } | null>(null);
  useEffect(() => {
    if (ql.length < 2) { setHits(null); return; }
    let alive = true;
    const t = setTimeout(() => { api.projectSearch(ql).then((r) => alive && setHits({ q: ql, list: r.projects, terms: r.terms })).catch(() => {}); }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [ql]);
  const byName = new Set(list.map((p) => p.cwd));
  const projByCwd = useMemo(() => new Map(data.projects.map((p) => [p.cwd ?? '', p])), [data.projects]);
  const mentioned = (hits && hits.q === ql ? hits.list : []).filter((h) => !byName.has(h.cwd) && projByCwd.has(h.cwd));
  const now = Date.now();
  const pinned = list.filter((p) => pins.includes(p.cwd!));
  const active = list.filter((p) => !pins.includes(p.cwd!) && (ql || p.live > 0 || now - p.lastActiveAt < 30 * DAY));
  const idle = list.filter((p) => !pins.includes(p.cwd!) && !ql && !(p.live > 0 || now - p.lastActiveAt < 30 * DAY));

  const row = (p: Project) => {
    const ss = byProject.get(p.cwd ?? '') ?? [];
    const waiting = ss.filter((s) => s.live && s.live.status !== 'busy').length;
    const working = ss.filter((s) => s.live && s.live.status === 'busy').length;
    const last = ss.find((s) => !s.live) ?? ss[0];
    const state = waiting ? { cls: 'need', text: `${waiting === 1 ? 'A session is' : `${waiting} sessions are`} waiting for you` }
      : working ? { cls: 'work', text: `${working === 1 ? 'A session is' : `${working} sessions are`} working` }
      : last ? { cls: '', text: data.headlines?.[last.key] ?? last.displayTitle } : { cls: '', text: 'No sessions yet' };
    const isPinned = pins.includes(p.cwd!);
    return (
      <li key={p.cwd!} className={`prow ${p.exists ? '' : 'gone'}`}>
        <button className="prow-main" onClick={() => o.openProject(p)}>
          <span className="pav big" style={{ background: avatarColor(p.name) }} aria-hidden>{initials(p.name)}</span>
          <span className="prow-text">
            <b>{p.name}{p.machine ? <span className="faint"> · {p.machine}</span> : null}</b>
            <span className={`prow-state ${state.cls}`}>{state.cls === 'need' && <i className="st-wait" aria-hidden />}{state.cls === 'work' && <i className="st-work" aria-hidden />}{state.text}</span>
            <span className="prow-path">{tildify(p.cwd, o.home)}{p.exists ? '' : ' · folder no longer exists'}</span>
          </span>
        </button>
        <Spark activity={p.activity} live={p.live} h={22} />
        <span className="prow-num">{p.sessions} session{p.sessions === 1 ? '' : 's'}</span>
        <span className="prow-num">{p.costUSD ? usd(p.costUSD) : ''}</span>
        <span className="prow-when">{ago(p.lastActiveAt)}</span>
        <button className={`prow-pin ${isPinned ? 'on' : ''}`} onClick={() => togglePin(p.cwd!)} aria-pressed={isPinned} aria-label={isPinned ? `Unpin ${p.name}` : `Pin ${p.name}`} title={isPinned ? 'Unpin' : 'Pin to the sidebar'}>{isPinned ? '★' : '☆'}</button>
      </li>
    );
  };

  return (
    <div className="projects">
      <div className="projects-page">
        <header className="projects-head">
          <div>
            <h2>Projects</h2>
            <p className="faint">{ql
              ? `${list.length} project${list.length === 1 ? '' : 's'} named for “${q.trim()}”${mentioned.length ? `, ${mentioned.length} more mention it` : ''}.`
              : `${list.length} folder${list.length === 1 ? '' : 's'} Claude Code has worked in. Open one to see where it stands.`}</p>
          </div>
          <input className="field" placeholder="Find a project by name or topic" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a project" />
        </header>
        {pinned.length > 0 && <><h3 className="now-label">Pinned</h3><ul className="plist">{pinned.map(row)}</ul></>}
        {active.length > 0 && <><h3 className="now-label">{pinned.length ? 'Recent' : 'Active in the last 30 days'}</h3><ul className="plist">{active.map(row)}</ul></>}
        {idle.length > 0 && (
          <>
            <button className="now-fold" aria-expanded={showIdle} onClick={() => setShowIdle((v) => !v)}><span aria-hidden>{showIdle ? '▾' : '▸'}</span> {idle.length} quieter project{idle.length === 1 ? '' : 's'} <span className="faint">· no activity for 30+ days</span></button>
            {showIdle && <ul className="plist">{idle.map(row)}</ul>}
          </>
        )}
        {mentioned.length > 0 && (
          <>
            <h3 className="now-label">Mentioned in {mentioned.length} project{mentioned.length === 1 ? '' : 's'}</h3>
            <ul className="plist phits">
              {mentioned.map((h) => {
                const p = projByCwd.get(h.cwd)!;
                const what = [h.sessions && `${h.sessions} session${h.sessions === 1 ? '' : 's'}`, h.notes && `${h.notes} note${h.notes === 1 ? '' : 's'}`].filter(Boolean).join(' and ');
                return (
                  <li key={h.cwd}>
                    <button className="phit" onClick={() => o.openProject(p)}>
                      <span className="pav" style={{ background: avatarColor(p.name) }} aria-hidden>{initials(p.name)}</span>
                      <span className="phit-main">
                        <b>{p.name}</b>
                        <span className="faint small">{what} mention{h.sessions + h.notes === 1 ? 's' : ''} it · last {ago(h.lastTs || p.lastActiveAt)}</span>
                        <span className="phit-snip"><Highlight text={h.best.text} terms={hits!.terms} /></span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {!list.length && !mentioned.length && <p className="dim">{ql ? (hits?.q === ql ? `No project mentions “${q}”.` : 'Searching…') : 'No projects yet. Run claude in any folder and it shows up here.'}</p>}
      </div>
    </div>
  );
}
