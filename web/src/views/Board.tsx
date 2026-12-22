import { useMemo, useState } from 'react';
import type { Project } from '../api';
import { useOrbit } from '../ctx';
import { SessionCard, Spark } from '../components/bits';
import { Clip } from '../components/Clip';
import { InfoTip } from '../components/InfoTip';
import { ORIGIN_LABEL, ago, tildify, usd } from '../util';
import { api } from '../api';
import { ArchiveStrip } from '../components/Archive';
import { MachinesStrip } from '../components/Machines';

type Sort = 'recent' | 'active' | 'cost' | 'name';
const WEEK = 7 * 86400000;

export function Board({ onNew }: { onNew?: () => void } = {}) {
  const o = useOrbit();
  const { data } = o;
  const [sort, setSort] = useState<Sort>('recent');
  const [q, setQ] = useState('');
  const [showAll, setShowAll] = useState(false);

  const live = data.sessions.filter((s) => s.live);
  const pickup = data.sessions.filter((s) => !s.live && s.resumable).slice(0, 6);
  const now = Date.now();
  const week = data.sessions.filter((s) => now - s.lastActiveAt < WEEK);
  const weekCost = week.reduce((a, s) => a + (s.costUSD || 0), 0);
  const weekPrompts = week.reduce((a, s) => a + (s.prompts || s.userTurns || 0), 0);
  const waiting = live.filter((s) => s.live!.status !== 'busy').length;
  const lost = data.sessions.filter((s) => !s.transcript && s.origin !== 'desktop').length;

  const projects = useMemo(() => {
    const list = data.projects.filter((p) => p.cwd && (!q || `${p.name} ${p.cwd}`.toLowerCase().includes(q.toLowerCase())));
    const by: Record<Sort, (a: Project, b: Project) => number> = {
      recent: (a, b) => b.live - a.live || b.lastActiveAt - a.lastActiveAt,
      active: (a, b) => sum(b.activity) - sum(a.activity) || b.sessions - a.sessions,
      cost: (a, b) => b.costUSD - a.costUSD,
      name: (a, b) => a.name.localeCompare(b.name),
    };
    return list.sort(by[sort]);
  }, [data.projects, q, sort]);
  const shown = showAll || q ? projects : projects.slice(0, 16);

  const keepLonger = async () => {
    if (!window.confirm(`Keep Claude Code transcripts for 1 year instead of ${data.retention.days} days?\n\nOrbit backs up ${data.retention.file} first, then sets cleanupPeriodDays to 365.`)) return;
    try { await api.setRetention(365); o.flash('Transcripts are now kept for 1 year.'); } catch (e) { o.flash((e as Error).message); }
  };

  return (
    <div className="board">
      <section className="hero">
        <div>
          <p className="eyebrow">{new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</p>
          <h1>{live.length ? <>{live.length} session{live.length > 1 ? 's' : ''} in flight{waiting ? <span className="hero-wait">, {waiting} waiting on you</span> : null}</> : 'All quiet. Nothing running.'}</h1>
        </div>
        <dl className="stats">
          <div><dt>This week</dt><dd>{week.length}<small> sessions</small></dd></div>
          <div><dt>Prompts</dt><dd>{weekPrompts}</dd></div>
          <div><dt>Spent</dt><dd>{usd(weekCost)}</dd></div>
          <div><dt>Folders</dt><dd>{data.projects.filter((p) => p.cwd).length}</dd></div>
        </dl>
      </section>

      {data.retention.days < 90 && (
        <section className="notice">
          <div>
            <strong>Claude Code deletes transcripts after {data.retention.days} days.</strong>
            <span> {lost ? `${lost} of your older sessions can no longer be resumed or read. ` : ''}{data.archive?.enabled ? 'Orbit now keeps a compressed copy of every transcript, so nothing else will be lost.' : ''}</span>
          </div>
          <button className="primary small" onClick={keepLonger}>Keep for 1 year</button>
        </section>
      )}

      <ArchiveStrip />
      <MachinesStrip />

      {data.compat && !data.compat.ok && (
        <section className="notice soft">
          <div>{data.compat.notes.map((n) => <p key={n} className="compat-note">{n}</p>)}</div>
        </section>
      )}

      {live.length > 0 && (
        <section className="block">
          <h2 className="block-h">Live now <span>{live.length}</span></h2>
          <div className="cards live">{live.map((s) => <SessionCard key={s.key} s={s} variant="live" />)}</div>
        </section>
      )}

      {pickup.length > 0 && (
        <section className="block">
          <h2 className="block-h">Pick up where you left off
            <InfoTip label="About pick up"><p>Most recent sessions that still have a transcript, so <b>Resume</b> brings back the full conversation in the built-in terminal.</p></InfoTip>
          </h2>
          <div className="cards">{pickup.map((s) => <SessionCard key={s.key} s={s} />)}</div>
        </section>
      )}

      {(() => {
        const latest = (o.handoffs?.items ?? []).filter((h) => h.kind === 'handoff' && h.latest).slice(0, 4);
        if (!o.handoffs?.configured) return (
          <section className="notice soft">
            <div><strong>Handoff library.</strong> <span>Let Orbit find your session handoff notes and link them to projects.</span></div>
            <button className="small" onClick={() => o.setPage('handoffs')}>Set up</button>
          </section>
        );
        if (!latest.length) return null;
        return (
          <section className="block">
            <h2 className="block-h">Latest handoffs <span>{latest.length}</span>
              <button className="linkish" onClick={() => o.setPage('handoffs')}>All handoffs →</button>
            </h2>
            <div className="cards">
              {latest.map((h) => (
                <article key={h.id} className="hcard" onClick={() => o.openHandoff(h)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && o.openHandoff(h)}>
                  <header>
                    <span className="hcard-ico">⇄</span>
                    <span>{ago(h.mtime)}</span>
                    {h.sessionsSince > 0 ? <span className="badge warn">{h.sessionsSince} newer session{h.sessionsSince > 1 ? 's' : ''}</span> : <span className="badge ok">Up to date</span>}
                  </header>
                  <Clip as="h3" className="scard-title" text={h.title} lines={2} />
                  <Clip className="scard-folder mono" text={tildify(h.project, o.home).split(/[\\/]/).filter(Boolean).slice(-2).join('/')} />
                  <Clip className="scard-last" text={h.excerpt} lines={2} />
                  <footer onClick={(e) => e.stopPropagation()}>
                    <button className="primary small" disabled={!o.canTerm} onClick={() => o.continueHandoff(h)}>Continue</button>
                    <button className="small ghost" onClick={() => o.openHandoff(h)}>Read</button>
                  </footer>
                </article>
              ))}
            </div>
          </section>
        );
      })()}

      <section className="block">
        <div className="block-bar">
          <h2 className="block-h">Projects <span>{projects.length}</span></h2>
          <div className="seg" role="radiogroup" aria-label="Sort projects">
            {(['recent', 'active', 'cost', 'name'] as Sort[]).map((k) => (
              <button key={k} role="radio" aria-checked={sort === k} className={sort === k ? 'on' : ''} onClick={() => setSort(k)}>
                {k === 'recent' ? 'Recent' : k === 'active' ? 'Most active' : k === 'cost' ? 'Cost' : 'A–Z'}
              </button>
            ))}
          </div>
          <input className="field" placeholder="Filter projects" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="tiles">
          {shown.map((p) => <Tile key={p.cwd!} p={p} />)}
        </div>
        {!showAll && !q && projects.length > shown.length && (
          <button className="ghost more" onClick={() => setShowAll(true)}>Show all {projects.length} projects</button>
        )}
      </section>
      {onNew && <p className="board-switch"><button className="linkish" onClick={onNew}>Switch to the new front page</button></p>}
    </div>
  );
}

function Tile({ p }: { p: Project }) {
  const o = useOrbit();
  const origins = Object.entries(p.origins);
  return (
    <article className={`tile ${p.live ? 'is-live' : ''} ${p.exists ? '' : 'gone'}`} onClick={() => o.openProject(p)} tabIndex={0}
      onKeyDown={(e) => e.key === 'Enter' && o.openProject(p)}>
      <header>
        <Clip as="h3" text={p.name} />
        {p.live > 0 && <span className="livepill"><span className="dot busy" /> {p.live} live</span>}
      </header>
      <Clip className="tile-path mono" text={tildify(p.cwd, o.home)} />
      <Spark activity={p.activity} live={p.live} />
      <footer>
        <span>{p.sessions} session{p.sessions === 1 ? '' : 's'}</span>
        {p.costUSD > 0 && <span>{usd(p.costUSD)}</span>}
        <span className="grow" />
        <span className="dim">{ago(p.lastActiveAt)}</span>
      </footer>
      <div className="tile-origins">
        {origins.map(([k, v]) => <span key={k} className={`otag o-${k}`}>{ORIGIN_LABEL[k as keyof typeof ORIGIN_LABEL]} {v}</span>)}
        {(() => { const h = o.handoffsFor(p.cwd)[0]; return h ? <span className="otag o-handoff" title={`Latest handoff: ${h.title}`} onClick={(e) => { e.stopPropagation(); o.openHandoff(h); }}>⇄ handoff {ago(h.mtime)}</span> : null; })()}
      </div>
      {p.exists && (
        <div className="tile-actions" onClick={(e) => e.stopPropagation()}>
          <button className="small primary" disabled={!o.canTerm} onClick={() => o.newHere(p.cwd)}>New session</button>
          <button className="small" disabled={!o.canTerm} onClick={() => o.shellHere(p.cwd)}>Shell</button>
          <button className="small ghost" onClick={() => o.reveal(p.cwd!)}>Folder</button>
        </div>
      )}
      {!p.exists && <p className="gone-note">Folder no longer exists</p>}
    </article>
  );
}

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
