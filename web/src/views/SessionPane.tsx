import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type Compare, type Evidence, type FileVersion, type Outcome, type SessionDetail } from '../api';
import { useOrbit } from '../ctx';
import { parseQuery, textMatches, when } from '../util';
import { Highlight } from '../components/Highlight';
import { SummaryCard } from '../components/Summaries';
import { ArchivedBanner } from '../components/Archive';
import { md } from '../md';
import { ReplyBox } from '../components/ReplyBox';

type Mode = 'conversation' | 'prompts' | 'files' | 'changes';

/** Center-stage reader for one session: conversation, your prompts, files changed. */
export function SessionPane({ d, err, initialFind, jump }: { d: SessionDetail | null; err: string | null; initialFind?: string; jump?: { seq: number; n: number } }) {
  const o = useOrbit();
  const [mode, setMode] = useState<Mode>('conversation');
  const [tools, setTools] = useState(false);
  const [find, setFind] = useState('');
  const body = useRef<HTMLDivElement>(null);
  const [ev, setEv] = useState<Evidence | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  const [outline, setOutline] = useState(false);
  const loadEv = () => { if (d && d.transcript && !d.machine) api.evidence(d.key).then(setEv).catch(() => setEv(null)); };
  useEffect(() => { setEv(null); setTarget(null); loadEv(); }, [d?.key, d?.summary?.at]);
  /** Show one message: conversation view, nothing filtered out, tool calls on if it is one. */
  const goTo = (seq: number) => {
    const e = d?.events?.find((x) => x.seq === seq);
    if (!e) { o.flash('That message is past the part of this long conversation Orbit shows here.'); return; }
    setMode('conversation'); setFind('');
    if (e.kind !== 'user' && e.kind !== 'assistant') setTools(true);
    setTarget(seq);
    window.setTimeout(() => { body.current?.querySelector(`[data-seq="${seq}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, 60);
  };
  useEffect(() => { if (jump && d) goTo(jump.seq); }, [jump?.n, d?.key, !!d?.events]);
  const mark = async (o: Outcome, state: 'accepted' | 'needs-review' | null) => { if (!d) return; await api.markOutcome(d.key, o.text, state).catch(() => {}); loadEv(); };

  useEffect(() => { if (d) setMode(d.events?.length ? 'conversation' : 'prompts'); }, [d?.key]);
  // Opened from search: start filtered to the matches.
  useEffect(() => { setFind(initialFind ?? ''); }, [d?.key, initialFind]);
  const fq = useMemo(() => parseQuery(find), [find]);
  const filtering = fq.all.length + fq.not.length > 0;

  const events = useMemo(() => {
    const all = d?.events ?? [];
    return all.filter((e) => (tools || e.kind === 'user' || e.kind === 'assistant') && (!filtering || textMatches(`${e.text ?? ''} ${e.input ?? ''} ${e.name ?? ''}`, fq)));
  }, [d, tools, fq, filtering]);

  const allPrompts = d?.promptLog?.length ? d.promptLog : (d?.events ?? []).filter((e) => e.kind === 'user').map((e) => ({ ts: e.ts, text: e.text ?? '' }));
  const prompts = filtering ? allPrompts.filter((p) => textMatches(p.text, fq)) : allPrompts;
  // Highlight matches inside rendered replies without touching their (sanitized) HTML.
  useEffect(() => {
    const reg = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights;
    const HL = (globalThis as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
    if (!reg || !HL) return;
    reg.delete('orbit-find');
    if (!fq.all.length || !body.current) return;
    const ranges: Range[] = [];
    for (const el of body.current.querySelectorAll('.md')) {
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n && ranges.length < 2000; n = walk.nextNode()) {
        const lc = (n.textContent ?? '').toLowerCase();
        for (const t of fq.all) {
          for (let i = lc.indexOf(t); i >= 0; i = lc.indexOf(t, i + t.length)) {
            const r = new Range(); r.setStart(n, i); r.setEnd(n, i + t.length); ranges.push(r);
          }
        }
      }
    }
    reg.set('orbit-find', new HL(...ranges));
    return () => { reg.delete('orbit-find'); };
  }, [events, fq, mode]);
  const toEnd = () => body.current?.scrollTo({ top: body.current.scrollHeight, behavior: 'smooth' });

  if (err) return <div className="pane-empty error">{err}</div>;
  if (!d) return <div className="pane-empty"><div className="spinner" /> Reading transcript…</div>;

  return (
    <div className="spane">
      <ArchivedBanner s={d} />
      {!d.machine && <SummaryCard d={d} ev={ev} onJump={goTo} onMark={mark} />}
      <div className="spane-bar">
        <div className="seg">
          <button className={mode === 'conversation' ? 'on' : ''} disabled={!d.events?.length} onClick={() => setMode('conversation')}>Conversation{d.events ? ` · ${d.events.filter((e) => e.kind !== 'tool_result').length}` : ''}</button>
          <button className={mode === 'prompts' ? 'on' : ''} onClick={() => setMode('prompts')}>Your prompts · {prompts.length}</button>
          <button className={mode === 'files' ? 'on' : ''} onClick={() => setMode('files')}>Files · {d.filesTouched?.length ?? 0}</button>
          {d.capabilities?.versions && <button className={mode === 'changes' ? 'on' : ''} onClick={() => setMode('changes')}>Changes</button>}
        </div>
        {mode === 'conversation' && !!ev?.outline.length && <button className={`ghost small ${outline ? 'on' : ''}`} aria-expanded={outline} onClick={() => setOutline((v) => !v)}>Outline · {ev.outline.length}</button>}
        {mode === 'conversation' && <label className="check"><input type="checkbox" checked={tools} onChange={(e) => setTools(e.target.checked)} /> Show tool calls</label>}
        {mode !== 'files' && mode !== 'changes' && (
          <span className="findbox">
            <input className="field small" placeholder={mode === 'prompts' ? 'Find in your prompts' : 'Find in conversation'} value={find} onChange={(e) => setFind(e.target.value)} />
            {filtering && <button className="ghost small" onClick={() => setFind('')} title="Show everything">Clear</button>}
          </span>
        )}
        {mode === 'conversation' && <button className="ghost small" onClick={toEnd}>Latest ↓</button>}
      </div>
      <div className="spane-body" ref={body}>
        {mode === 'conversation' && (
          d.events?.length ? (
            <>
            {outline && ev && (
              <nav className="outline" aria-label="Your requests in this session">
                <ol>{ev.outline.map((x) => <li key={x.seq}><button className={target === x.seq ? 'on' : ''} onClick={() => goTo(x.seq)}><span className="faint">{when(x.ts)}</span> {x.text}</button></li>)}</ol>
              </nav>
            )}
            <ol className="convo">
              {events.map((e, i) => (
                <li key={i} data-seq={e.seq} className={`ev ev-${e.kind} ${e.error ? 'ev-error' : ''} ${target === e.seq ? 'ev-target' : ''}`}>
                  {e.kind === 'user' && <div className="you"><div className="who">You · {when(e.ts)}</div><div className="txt"><Highlight text={e.text ?? ''} terms={fq.all} /></div></div>}
                  {e.kind === 'assistant' && <div className={`md ${filtering ? 'hit' : ''}`} dangerouslySetInnerHTML={{ __html: md(e.text ?? '') }} />}
                  {e.kind === 'tool_use' && <details open={target === e.seq || undefined}><summary><span className="tool">{e.name}</span></summary><pre>{e.input}</pre></details>}
                  {e.kind === 'tool_result' && <details open={target === e.seq || target === e.seq - 1 || undefined}><summary className="dim">{e.error ? 'error' : 'result'}</summary><pre>{e.text}</pre></details>}
                </li>
              ))}
              {events.length === 0 && <li className="dim">No messages match “{find}”.</li>}
            </ol>
            </>
          ) : <p className="dim">No transcript. Claude Code deleted it after the retention period; only your prompts remain.</p>
        )}
        {mode === 'prompts' && (
          prompts.length ? (
            <ol className="prompts">{prompts.map((p, i) => <li key={i}><time>{when(p.ts)}</time><div className="txt"><Highlight text={p.text} terms={fq.all} /></div></li>)}</ol>
          ) : <p className="dim">{filtering ? `No prompts match “${find}”.` : 'No prompts recorded.'}</p>
        )}
        {mode === 'changes' && <Changes d={d} />}
        {mode === 'files' && (
          d.filesTouched?.length ? (
            <ul className="files mono">{d.filesTouched.map((f) => <li key={f}>{f}</li>)}</ul>
          ) : <p className="dim">{d.transcript ? 'Claude did not edit files in this session.' : 'File history went with the transcript.'}</p>
        )}
      </div>
      <ReplyBox sessionKey={d.key} />
    </div>
  );
}

/** Earlier versions of each file Claude edited, as kept by Claude Code's file history. */
function Changes({ d }: { d: SessionDetail }) {
  const o = useOrbit();
  const [v, setV] = useState<FileVersion[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<{ path: string; version: number } | null>(null);
  useEffect(() => { setV(null); api.versions(d.key).then((r) => setV(r.versions)).catch((e) => setErr(e.message)); }, [d.key]);
  const byFile = useMemo(() => {
    const m = new Map<string, FileVersion[]>();
    for (const x of v ?? []) { if (!m.has(x.path)) m.set(x.path, []); m.get(x.path)!.push(x); }
    return [...m.entries()].sort((a, b) => Math.max(...b[1].map((x) => x.at)) - Math.max(...a[1].map((x) => x.at)));
  }, [v]);
  const rel = (f: string) => (d.cwd && (f.startsWith(d.cwd + '/') || f.startsWith(d.cwd + '\\')) ? f.slice(d.cwd.length + 1) : f);
  if (err) return <p className="dim">{err}</p>;
  if (!v) return <div className="spinner" />;
  if (!byFile.length) return <p className="dim">Claude Code kept no earlier versions of files in this session.</p>;
  return (
    <div className="changes">
      <p className="faint small">Before Claude edits a file, Claude Code keeps a copy. {byFile.length} file{byFile.length === 1 ? '' : 's'}, {v.length} saved version{v.length === 1 ? '' : 's'}.</p>
      {byFile.map(([path, vs]) => (
        <div key={path} className="chg-file">
          <div className="chg-head"><b>{rel(path)}</b><button className="small ghost" onClick={() => o.reveal(path)}>Show file</button></div>
          <ol className="chg-vers">
            {vs.map((x, i) => (
              <li key={x.version}>
                <span>Version {x.version}</span><span className="faint">{x.at ? when(x.at) : ''}</span>
                {!x.available ? <span className="faint">copy no longer on disk</span>
                  : <button className={`small ghost ${open?.path === path && open.version === x.version ? 'on' : ''}`} onClick={() => setOpen(open?.path === path && open.version === x.version ? null : { path, version: x.version })}>
                      Compare with {i < vs.length - 1 ? `version ${vs[i + 1].version}` : 'the file now'}
                    </button>}
              </li>
            ))}
          </ol>
          {open?.path === path && <CompareView sessionKey={d.key} path={path} version={open.version} rel={rel(path)} />}
        </div>
      ))}
    </div>
  );
}

/** One saved version next to the following one (or the file now), as a line diff, plus "this is the right one". */
function CompareView({ sessionKey, path, version, rel }: { sessionKey: string; path: string; version: number; rel: string }) {
  const o = useOrbit();
  const [c, setC] = useState<Compare | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.compare(sessionKey, path, version).then(setC).catch((e) => setErr(e.message));
  useEffect(() => { setC(null); setErr(null); load(); }, [sessionKey, path, version]);
  if (err) return <p className="dim small">{err}</p>;
  if (!c) return <div className="spinner" />;
  const toIsNow = c.to.label === 'The file now';
  const accepted = c.accepted;
  const accept = async (v: number | 'now' | null) => { try { await api.acceptVersion(sessionKey, path, v); o.flash(v == null ? 'Cleared.' : `Marked ${v === 'now' ? 'the file as it is now' : `version ${v}`} of ${rel} as the accepted one.`); load(); } catch (e) { o.flash((e as Error).message); } };
  const isAcc = (v: number | 'now') => accepted?.version === v;
  return (
    <div className="cmp">
      <div className="cmp-head">
        <span><b>{c.from.label}</b> → <b>{c.to.label}</b>{c.diff ? <span className="faint"> · {c.diff.added} added, {c.diff.removed} removed</span> : null}</span>
        <span className="grow" />
        {accepted && <span className="faint small">Accepted: {accepted.version === 'now' ? 'the file as it was marked' : `version ${accepted.version}`}</span>}
        <button className="small ghost" onClick={() => accept(isAcc(version) ? null : version)}>{isAcc(version) ? `Unmark version ${version}` : `Accept version ${version}`}</button>
        {toIsNow && <button className="small ghost" onClick={() => accept(isAcc('now') ? null : 'now')}>{isAcc('now') ? 'Unmark the file now' : 'Accept the file now'}</button>}
      </div>
      {c.from.error || c.to.error ? <p className="dim small">{c.from.error ? `${c.from.label}: ${c.from.error}` : `${c.to.label}: ${c.to.error}`}</p>
        : !c.diff || c.diff.tooBig ? <p className="dim small">Too many changes to show here.</p>
        : !c.diff.hunks.length ? <p className="dim small">No differences.</p>
        : (
          <div className="diff" role="table" aria-label={`Changes from ${c.from.label} to ${c.to.label}`}>
            {c.diff.hunks.map((h, i) => (
              <div key={i} className="hunk">
                {h.lines.map((l, j) => (
                  <div key={j} className={`dl ${l.t === '+' ? 'add' : l.t === '-' ? 'del' : ''}`} role="row">
                    <span className="ln" aria-hidden>{l.a ?? ''}</span><span className="ln" aria-hidden>{l.b ?? ''}</span>
                    <span className="sg" aria-label={l.t === '+' ? 'added' : l.t === '-' ? 'removed' : undefined}>{l.t === ' ' ? '' : l.t}</span><code>{l.s}</code>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
    </div>
  );
}
