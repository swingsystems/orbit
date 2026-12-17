import { useEffect, useMemo, useRef, useState } from 'react';
import type { SessionDetail } from '../api';
import { when } from '../util';
import { md } from '../md';

type Mode = 'conversation' | 'prompts' | 'files';

/** Center-stage reader for one session: conversation, your prompts, files changed. */
export function SessionPane({ d, err }: { d: SessionDetail | null; err: string | null }) {
  const [mode, setMode] = useState<Mode>('conversation');
  const [tools, setTools] = useState(false);
  const [find, setFind] = useState('');
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => { if (d) setMode(d.events?.length ? 'conversation' : 'prompts'); }, [d?.key]);

  const events = useMemo(() => {
    const all = d?.events ?? [];
    const f = find.trim().toLowerCase();
    return all.filter((e) => (tools || e.kind === 'user' || e.kind === 'assistant') && (!f || `${e.text ?? ''} ${e.input ?? ''} ${e.name ?? ''}`.toLowerCase().includes(f)));
  }, [d, tools, find]);

  const prompts = d?.promptLog?.length ? d.promptLog : (d?.events ?? []).filter((e) => e.kind === 'user').map((e) => ({ ts: e.ts, text: e.text ?? '' }));
  const toEnd = () => body.current?.scrollTo({ top: body.current.scrollHeight, behavior: 'smooth' });

  if (err) return <div className="pane-empty error">{err}</div>;
  if (!d) return <div className="pane-empty"><div className="spinner" /> Reading transcript…</div>;

  return (
    <div className="spane">
      <div className="spane-bar">
        <div className="seg">
          <button className={mode === 'conversation' ? 'on' : ''} disabled={!d.events?.length} onClick={() => setMode('conversation')}>Conversation{d.events ? ` · ${d.events.filter((e) => e.kind !== 'tool_result').length}` : ''}</button>
          <button className={mode === 'prompts' ? 'on' : ''} onClick={() => setMode('prompts')}>Your prompts · {prompts.length}</button>
          <button className={mode === 'files' ? 'on' : ''} onClick={() => setMode('files')}>Files · {d.filesTouched?.length ?? 0}</button>
        </div>
        {mode === 'conversation' && (
          <>
            <label className="check"><input type="checkbox" checked={tools} onChange={(e) => setTools(e.target.checked)} /> Show tool calls</label>
            <input className="field small" placeholder="Find in conversation" value={find} onChange={(e) => setFind(e.target.value)} />
            <button className="ghost small" onClick={toEnd}>Latest ↓</button>
          </>
        )}
      </div>
      <div className="spane-body" ref={body}>
        {mode === 'conversation' && (
          d.events?.length ? (
            <ol className="convo">
              {events.map((e, i) => (
                <li key={i} className={`ev ev-${e.kind} ${e.error ? 'ev-error' : ''}`}>
                  {e.kind === 'user' && <div className="you"><div className="who">You · {when(e.ts)}</div><div className="txt">{e.text}</div></div>}
                  {e.kind === 'assistant' && <div className="md" dangerouslySetInnerHTML={{ __html: md(e.text ?? '') }} />}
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
            <ol className="prompts">{prompts.map((p, i) => <li key={i}><time>{when(p.ts)}</time><div className="txt">{p.text}</div></li>)}</ol>
          ) : <p className="dim">No prompts recorded.</p>
        )}
        {mode === 'files' && (
          d.filesTouched?.length ? (
            <ul className="files mono">{d.filesTouched.map((f) => <li key={f}>{f}</li>)}</ul>
          ) : <p className="dim">{d.transcript ? 'Claude did not edit files in this session.' : 'File history went with the transcript.'}</p>
        )}
      </div>
    </div>
  );
}
