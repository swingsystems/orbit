import { useEffect, useState } from 'react';
import { api, type MemGroup, type Session } from '../api';
import { useOrbit } from '../ctx';
import { FolderToolkit } from './FolderToolkit';
import { usd } from '../util';

let memCache: Promise<MemGroup[]> | null = null;
const memory = () => (memCache ??= api.memory().then((r) => r.groups).catch(() => { memCache = null; return []; }));

/**
 * The right side of Work, in plain words: the next step here, what Claude remembers about this project,
 * what it can use, and what it has cost. Shown in context instead of as separate pages.
 */
export function ProjectContext({ cwd, s, onNote }: { cwd: string | null | undefined; s?: Session; onNote?: () => void }) {
  const o = useOrbit();
  const [groups, setGroups] = useState<MemGroup[] | null>(null);
  useEffect(() => { memory().then(setGroups); }, []);
  if (!cwd) return null;
  const p = o.data.projects.find((x) => x.cwd === cwd);
  const g = groups?.find((x) => x.cwd === cwd);
  const term = s ? o.termOf(s) : undefined;

  let next: { text: string; act?: { label: string; run: () => void; disabled?: boolean } } | null = null;
  if (s?.live && s.live.status !== 'busy') next = term ? { text: 'Claude is waiting for your answer. Reply under the conversation.' } : { text: 'Claude is waiting for your answer in the terminal where it runs.' };
  else if (s?.live) next = { text: 'Claude is working. When it finishes, leave a note so the next session starts from it.', act: onNote && { label: 'Write a note', run: onNote } };
  else if (s?.resumable && s.cwdExists) next = { text: 'Pick this up where you left off, with the full conversation.', act: { label: 'Pick up', run: () => o.resume(s), disabled: !o.canTerm } };
  else if (!s && p?.exists) next = { text: 'Start Claude here, or continue from a note below.', act: { label: 'Start a session', run: () => o.newHere(cwd), disabled: !o.canTerm } };

  return (
    <div className="pctx">
      {next && (
        <div className="pctx-next">
          <p className="eyebrow">Next step here</p>
          <p>{next.text}</p>
          {next.act && <button className="linkish" disabled={next.act.disabled} onClick={next.act.run}>{next.act.label}</button>}
        </div>
      )}
      <div className="pctx-sec">
        <p className="eyebrow">What Claude remembers here <button className="linkish" onClick={() => o.setPage('memory')}>See all</button></p>
        {groups == null ? <p className="dim small">Reading…</p> : (
          <>
            {g?.instructions.map((f) => <div key={f.id} className="pctx-item"><b>Project rules</b><span>{f.file} · read at the start of every session</span></div>)}
            {g?.notes.slice(0, 4).map((n) => <div key={n.id} className="pctx-item"><b>{n.description || n.name || n.file}</b><span>{n.type === 'feedback' ? 'How to work' : n.type === 'user' ? 'About you' : n.type === 'reference' ? 'Reference' : 'Project fact'}</span></div>)}
            {!g?.instructions.length && !g?.notes.length && <p className="dim small">Nothing saved yet. Tell Claude “remember …” and it shows up here.</p>}
          </>
        )}
      </div>
      <div className="pctx-sec">
        <p className="eyebrow">What Claude can use here</p>
        <FolderToolkit cwd={cwd} />
      </div>
      {p && p.costUSD > 0 && (
        <div className="pctx-sec">
          <p className="eyebrow">Spent on this project</p>
          <p className="pctx-spent">{usd(p.costUSD)} <span className="dim small">across {p.sessions} session{p.sessions === 1 ? '' : 's'}</span></p>
        </div>
      )}
    </div>
  );
}
