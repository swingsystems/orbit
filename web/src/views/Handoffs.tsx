import { useEffect, useMemo, useState } from 'react';
import { api, type Handoff, type HandoffState } from '../api';
import { useOrbit } from '../ctx';
import { Clip } from '../components/Clip';
import { InfoTip } from '../components/InfoTip';
import { md } from '../md';
import { ago, tildify, when } from '../util';

type Kind = 'all' | 'handoff' | 'plan';

export function Handoffs() {
  const o = useOrbit();
  const hs = o.handoffs;
  const [setup, setSetup] = useState(false);

  if (!hs) return <div className="pane-empty"><div className="spinner" /> Looking for handoff notes…</div>;
  if (!hs.configured || setup) return <Setup hs={hs} onDone={() => setSetup(false)} editing={hs.configured} />;
  return <Library hs={hs} onEditFolders={() => setSetup(true)} />;
}

function Setup({ hs, onDone, editing }: { hs: HandoffState; onDone: () => void; editing: boolean }) {
  const o = useOrbit();
  const initial = editing ? hs.roots : hs.candidates;
  const [picked, setPicked] = useState<Record<string, boolean>>(() => Object.fromEntries(initial.map((r) => [r, true])));
  const [extra, setExtra] = useState('');
  const [busy, setBusy] = useState(false);
  const all = [...new Set([...initial, ...hs.candidates, ...Object.keys(picked)])];

  const add = () => {
    const p = extra.trim();
    if (!p) return;
    setPicked((x) => ({ ...x, [p]: true }));
    setExtra('');
  };
  const save = async () => {
    setBusy(true);
    try {
      const st = await api.setHandoffRoots(Object.entries(picked).filter(([, v]) => v).map(([k]) => k));
      o.setHandoffs(st);
      o.flash(`Found ${st.items.filter((h) => h.kind === 'handoff').length} handoff notes and ${st.items.filter((h) => h.kind === 'plan').length} plans.`);
      onDone();
    } catch (e) { o.flash((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="hsetup">
      <p className="eyebrow">Handoff library</p>
      <h1>Where do you keep handoff notes?</h1>
      <p className="lead">
        Orbit looks for files named like <code>session_handoff.md</code>, <code>HANDOFF.md</code>, <code>SESSION-HANDOFF-2026-10-01.md</code> or
        <code> session notes.txt</code> in the folders you pick, and links each one to the project and session it belongs to.
        It only reads those files, skips <code>node_modules</code>, <code>.git</code> and system folders, and nothing leaves this computer.
      </p>
      <ul className="rootlist">
        {all.map((r) => (
          <li key={r}>
            <label className="check big">
              <input type="checkbox" checked={!!picked[r]} onChange={(e) => setPicked((x) => ({ ...x, [r]: e.target.checked }))} />
              <span className="mono">{tildify(r, o.home)}</span>
            </label>
          </li>
        ))}
      </ul>
      <div className="row-actions">
        <input className="field mono grow" placeholder="Add another folder (full path)" value={extra} onChange={(e) => setExtra(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <button onClick={add}>Add</button>
      </div>
      <div className="row-actions end">
        {editing && <button className="ghost" onClick={onDone}>Cancel</button>}
        <button className="primary" disabled={busy || !Object.values(picked).some(Boolean)} onClick={save}>{busy ? 'Scanning…' : 'Scan these folders'}</button>
      </div>
    </div>
  );
}

function Library({ hs, onEditFolders }: { hs: HandoffState; onEditFolders: () => void }) {
  const o = useOrbit();
  const [kind, setKind] = useState<Kind>('all');
  const [q, setQ] = useState('');
  const [latestOnly, setLatestOnly] = useState(false);
  const [sel, setSel] = useState<string | null>(o.handoffFocus);
  const [busy, setBusy] = useState(false);

  useEffect(() => { if (o.handoffFocus) setSel(o.handoffFocus); }, [o.handoffFocus]);

  const items = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return hs.items.filter((h) =>
      (kind === 'all' || h.kind === kind) && (!latestOnly || h.latest || h.kind === 'plan') &&
      words.every((w) => `${h.title} ${h.name} ${h.excerpt} ${h.project ?? ''}`.toLowerCase().includes(w)));
  }, [hs.items, kind, q, latestOnly]);

  const groups = useMemo(() => {
    const m = new Map<string, Handoff[]>();
    for (const h of items) {
      const k = h.kind === 'plan' ? '__plans' : h.project ?? h.dir;
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(h);
    }
    return [...m.entries()];
  }, [items]);

  useEffect(() => { if (!sel && items[0]) setSel(items[0].id); }, [items, sel]);
  const current = hs.items.find((h) => h.id === sel) ?? null;

  const rescan = async () => {
    setBusy(true);
    try { o.setHandoffs(await api.rescanHandoffs()); } catch (e) { o.flash((e as Error).message); } finally { setBusy(false); }
  };

  const counts = { all: hs.items.length, handoff: hs.items.filter((h) => h.kind === 'handoff').length, plan: hs.items.filter((h) => h.kind === 'plan').length };

  return (
    <div className="hlib">
      <aside className="hlist">
        <div className="hlist-head">
          <div className="hlist-title">
            <h1>Handoffs</h1>
            <span className="grow" />
            <InfoTip label="Scan details">
              <h4>Scanned folders</h4>
              {hs.roots.map((r) => <p key={r} className="mono">{tildify(r, o.home)}</p>)}
              <p className="dim">Plus Claude plans in ~/.claude/plans. Last scan {ago(hs.scannedAt)} in {hs.scanMs} ms{hs.truncated ? ' (stopped early: too many files, narrow your folders)' : ''}.</p>
            </InfoTip>
            <button className="ghost small" onClick={rescan} disabled={busy}>{busy ? 'Scanning…' : 'Rescan'}</button>
            <button className="ghost small" onClick={onEditFolders}>Folders</button>
          </div>
          <input className="field" placeholder="Search titles and contents" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="hlist-filters">
            <div className="seg">
              {(['all', 'handoff', 'plan'] as Kind[]).map((k) => (
                <button key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>
                  {k === 'all' ? 'All' : k === 'handoff' ? 'Handoffs' : 'Plans'} <span className="faint">{counts[k]}</span>
                </button>
              ))}
            </div>
            <label className="check"><input type="checkbox" checked={latestOnly} onChange={(e) => setLatestOnly(e.target.checked)} /> Latest per project</label>
          </div>
        </div>
        <div className="hlist-body">
          {groups.map(([k, list]) => (
            <section key={k}>
              <h3 className="hgroup">
                {k === '__plans' ? 'Claude plans' : <button className="linkish" onClick={() => o.openProject(k)} title={k}>{tildify(k, o.home).split(/[\\/]/).filter(Boolean).slice(-2).join('/')}</button>}
                <span>{list.length}</span>
              </h3>
              {list.map((h) => (
                <button key={h.id} className={`hitem ${h.id === sel ? 'on' : ''}`} onClick={() => setSel(h.id)}>
                  <Clip className="hitem-title" text={h.title} lines={2} />
                  <span className="hitem-meta">
                    {h.latest && <span className="badge ok">Latest</span>}
                    {h.sessionsSince > 0 && <span className="badge warn" title="Sessions that started in this folder after the note was written">{h.sessionsSince} newer session{h.sessionsSince > 1 ? 's' : ''}</span>}
                    {h.kind === 'plan' && <span className="badge plan">Plan</span>}
                    <span>{ago(h.mtime)}</span>
                    <span className="faint mono">{h.name}</span>
                  </span>
                </button>
              ))}
            </section>
          ))}
          {items.length === 0 && <p className="dim pad">{hs.items.length ? 'Nothing matches. Clear the search or filters.' : 'No handoff notes found in these folders yet. Ask Claude to “write a session handoff” at the end of a session and it will show up here.'}</p>}
        </div>
      </aside>
      <section className="hreader">
        {current ? <Reader h={current} /> : <div className="pane-empty"><h2>Pick a note</h2><p>Select a handoff on the left to read it.</p></div>}
      </section>
    </div>
  );
}

function Reader({ h }: { h: Handoff }) {
  const o = useOrbit();
  const [doc, setDoc] = useState<{ id: string; content: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    setDoc(null); setErr(null);
    api.handoff(h.id).then((d) => alive && setDoc({ id: d.id, content: d.content })).catch((e) => alive && setErr(e.message));
    return () => { alive = false; };
  }, [h.id, h.mtime]);

  const writer = h.sessionKey ? o.data.sessions.find((s) => s.key === h.sessionKey) : undefined;
  const project = h.project ? o.data.projects.find((p) => p.cwd === h.project) : undefined;
  const html = useMemo(() => (doc ? (h.name.endsWith('.txt') ? null : md(doc.content)) : null), [doc, h.name]);

  return (
    <article className="hdoc">
      <header className="hdoc-head">
        <p className="eyebrow">{h.kind === 'plan' ? 'Claude plan' : `Handoff note · ${h.latest ? 'latest for this project' : 'older note'}`}</p>
        <h1>{h.title}</h1>
        <p className="mono dim wrap">{tildify(h.path, o.home)}</p>
        <div className="hdoc-meta">
          <span>Written {when(h.mtime)} · {ago(h.mtime)}</span>
          {project && <button className="linkish" onClick={() => o.openProject(project)}>Project: {project.name}</button>}
          {writer && <button className="linkish" onClick={() => o.openSession(writer)}>Written in: {writer.displayTitle.slice(0, 60)}</button>}
        </div>
        {h.sessionsSince > 0 && (
          <p className="hdoc-warn">
            {h.sessionsSince} session{h.sessionsSince > 1 ? 's' : ''} started in this folder after this note was written, so parts of it may be out of date.
            {project && <> <button className="linkish" onClick={() => o.openProject(project)}>See them</button></>}
          </p>
        )}
        <div className="row-actions">
          <button className="primary" disabled={!o.canTerm} onClick={() => o.continueHandoff(h)}>{h.kind === 'plan' ? 'Continue from this plan' : 'Continue from this handoff'}</button>
          {writer?.resumable && <button disabled={!o.canTerm} onClick={() => o.resume(writer)}>Resume the session that wrote it</button>}
          <button className="ghost" onClick={() => api.revealHandoff(h.id).catch((e) => o.flash(e.message))}>Show in folder</button>
          <button className="ghost" onClick={() => navigator.clipboard?.writeText(h.path).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); })}>{copied ? 'Copied' : 'Copy path'}</button>
        </div>
      </header>
      <div className="hdoc-body">
        {err && <p className="error">{err}</p>}
        {!doc && !err && <p className="dim"><span className="spinner" /> Loading…</p>}
        {doc && (html ? <div className="md" dangerouslySetInnerHTML={{ __html: html }} /> : <pre className="plain">{doc.content}</pre>)}
      </div>
    </article>
  );
}
