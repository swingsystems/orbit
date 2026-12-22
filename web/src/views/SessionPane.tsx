import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type FileVersion, type SessionDetail } from '../api';
import { useOrbit } from '../ctx';
import { parseQuery, textMatches, when } from '../util';
import { Highlight } from '../components/Highlight';
import { SummaryCard } from '../components/Summaries';
import { ArchivedBanner } from '../components/Archive';
import { md } from '../md';
import { ReplyBox } from '../components/ReplyBox';

type Mode = 'conversation' | 'prompts' | 'files' | 'changes';

/** Center-stage reader for one session: conversation, your prompts, files changed. */
export function SessionPane({ d, err, initialFind }: { d: SessionDetail | null; err: string | null; initialFind?: string }) {
  const [mode, setMode] = useState<Mode>('conversation');
  const [tools, setTools] = useState(false);
  const [find, setFind] = useState('');
  const body = useRef<HTMLDivElement>(null);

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
      {!d.machine && <SummaryCard d={d} />}
      <div className="spane-bar">
        <div className="seg">
          <button className={mode === 'conversation' ? 'on' : ''} disabled={!d.events?.length} onClick={() => setMode('conversation')}>Conversation{d.events ? ` · ${d.events.filter((e) => e.kind !== 'tool_result').length}` : ''}</button>
          <button className={mode === 'prompts' ? 'on' : ''} onClick={() => setMode('prompts')}>Your prompts · {prompts.length}</button>
          <button className={mode === 'files' ? 'on' : ''} onClick={() => setMode('files')}>Files · {d.filesTouched?.length ?? 0}</button>
          {d.capabilities?.versions && <button className={mode === 'changes' ? 'on' : ''} onClick={() => setMode('changes')}>Changes</button>}
        </div>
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
            <ol className="convo">
              {events.map((e, i) => (
                <li key={i} className={`ev ev-${e.kind} ${e.error ? 'ev-error' : ''}`}>
                  {e.kind === 'user' && <div className="you"><div className="who">You · {when(e.ts)}</div><div className="txt"><Highlight text={e.text ?? ''} terms={fq.all} /></div></div>}
                  {e.kind === 'assistant' && <div className={`md ${filtering ? 'hit' : ''}`} dangerouslySetInnerHTML={{ __html: md(e.text ?? '') }} />}
                  {e.kind === 'tool_use' && <details><summary><span className="tool">{e.name}</span></summary><pre>{e.input}</pre></details>}
                  {e.kind === 'tool_result' && <details><summary className="dim">{e.error ? 'error' : 'result'}</summary><pre>{e.text}</pre></details>}
                </li>
              ))}
              {events.length === 0 && <li className="dim">No messages match “{find}”.</li>}
            </ol>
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
            {vs.map((x) => <li key={x.version}><span>Version {x.version}</span><span className="faint">{x.at ? when(x.at) : ''}</span>{!x.available && <span className="faint">copy no longer on disk</span>}</li>)}
          </ol>
        </div>
      ))}
    </div>
  );
}
