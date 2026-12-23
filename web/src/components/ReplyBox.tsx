import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useOrbit } from '../ctx';
import { readChoices, type Choice } from '../choices';

/**
 * Under a session's conversation: answer it in plain words when it runs inside Orbit, or say where to
 * answer it when it does not. Orbit only ever sends what you typed, and only when you press Send.
 */
export function ReplyBox({ sessionKey }: { sessionKey: string }) {
  const o = useOrbit();
  const s = o.data.sessions.find((x) => x.key === sessionKey);
  const term = s ? o.termOf(s) : undefined;
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [ask, setAsk] = useState<{ question: string; choices: Choice[] } | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);

  // Watch the terminal for a permission question while this agent is open here.
  useEffect(() => {
    if (!term) { setAsk(null); return; }
    let alive = true;
    const look = () => api.termScreen(term.id).then((r) => alive && setAsk(r.exited ? null : readChoices(r.text))).catch(() => {});
    look();
    const t = setInterval(look, 2000);
    return () => { alive = false; clearInterval(t); };
  }, [term?.id]);

  if (!s) return null;

  if (!s.live) {
    if (!s.resumable || !s.cwdExists || s.machine) return null;
    return (
      <div className="reply ended">
        <p>This session has ended. Pick it up to keep going with the full conversation.</p>
        <button className="reply-send" disabled={!o.canTerm} onClick={() => o.resume(s)}>{s.archive?.state === 'only' ? 'Restore and pick up' : 'Pick up where you left off'}</button>
      </div>
    );
  }

  if (!term) {
    return (
      <div className="reply outside">
        <p><b>{s.live.status === 'busy' ? 'Claude is working on this.' : 'Claude is waiting for you.'}</b> It runs in another terminal{s.machine ? ` on ${s.machine}` : ''}, so answer it there. Agents you start from Orbit can be answered right here.</p>
      </div>
    );
  }

  const send = async (body: { text: string } | { key: string }) => {
    setSending(true);
    try { await api.replyTerm(term.id, body); if ('text' in body) setText(''); setAsk(null); o.flash('Sent to Claude.'); }
    catch (e) { o.flash((e as Error).message); }
    finally { setSending(false); ta.current?.focus(); }
  };
  const busy = s.live.status === 'busy';

  return (
    <div className="reply">
      {ask && (
        <div className="reply-ask" role="group" aria-label="Claude is asking for permission">
          <p className="reply-q">{ask.question}</p>
          <div className="reply-choices">
            {ask.choices.map((c) => <button key={c.key} disabled={sending} onClick={() => send({ key: c.key })}>{c.label}</button>)}
          </div>
        </div>
      )}
      <div className="reply-row">
        <textarea ref={ta} rows={2} value={text} onChange={(e) => setText(e.target.value)} disabled={sending}
          placeholder={busy ? 'Claude is working. You can add something for it to read next…' : 'Reply to Claude…'}
          aria-label="Reply to Claude"
          onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && text.trim()) { e.preventDefault(); send({ text }); } }} />
        <button className="reply-send" disabled={sending || !text.trim()} onClick={() => send({ text })}>Send</button>
      </div>
      <p className="reply-foot">Goes to <b>{s.displayTitle}</b> in {s.cwd?.split(/[\\/]/).filter(Boolean).pop() ?? 'its folder'}. <kbd>⌘↵</kbd> to send. <button className="linkish" onClick={() => o.focusTab({ type: 'term', id: term.id })}>Open its terminal</button></p>
    </div>
  );
}
