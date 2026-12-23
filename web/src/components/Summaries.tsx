import { PanelShell } from './PanelShell';
import { useEffect, useRef, useState } from 'react';
import { api, type Evidence, type Outcome, type SessionDetail, type Summary, type SumModel } from '../api';
import { useOrbit } from '../ctx';
import { ago, compact, usd } from '../util';

export function Sparkle({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M12 2.5l1.9 6.1 6.1 1.9-6.1 1.9L12 18.5l-1.9-6.1-6.1-1.9 6.1-1.9z" />
      <path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" opacity=".6" />
    </svg>
  );
}

/** Summary block at the top of a session: the summary itself, or a button to make one. */
export function SummaryCard({ d, ev, onJump, onMark }: { d: SessionDetail; ev?: Evidence | null; onJump?: (seq: number) => void; onMark?: (o: Outcome, state: 'accepted' | 'needs-review' | null) => void }) {
  const o = useOrbit();
  const [sum, setSum] = useState<Summary | null>(d.summary);
  const [open, setOpen] = useState(() => lsGet('orbit.sumOpen') !== '0');
  const pending = !!o.summaries?.pending.includes(d.key);
  const running = !!o.summaries?.running.includes(d.key);
  const err = o.summaries?.errors[d.key];
  const was = useRef(pending);

  useEffect(() => { setSum(d.summary); }, [d.key, d.summary]);
  // When this session's job finishes, fetch the fresh summary.
  useEffect(() => {
    if (was.current && !pending) api.session(d.key).then((x) => setSum(x.summary)).catch(() => {});
    was.current = pending;
  }, [pending, d.key]);

  const make = () => o.summarize([d.key]);
  const toggle = () => { setOpen((v) => { lsSet('orbit.sumOpen', v ? '0' : '1'); return !v; }); };

  if (pending) {
    return (
      <div className="sumcard busy">
        <span className="spinner" />
        <span>{running ? 'Summarizing this session… usually 5–20 seconds.' : 'Waiting in the summary queue…'}</span>
      </div>
    );
  }
  if (!sum) {
    return (
      <div className="sumcard empty">
        <Sparkle />
        <span className="dim">{err ? <span className="error">Summary failed: {err}</span> : 'No summary yet.'}</span>
        <button className="small" onClick={make} disabled={o.summaries ? !o.summaries.available : false}
          title={o.summaries && !o.summaries.available ? 'The claude command was not found on this computer'
            : d.capabilities?.summarize === 'on-request' ? `Sends this ${d.origin === 'chatgpt' ? 'ChatGPT' : 'Codex'} conversation to Claude to write a short summary. Orbit never does this on its own.`
            : 'Claude reads this session and writes a short summary'}>
          {err ? 'Try again' : 'Summarize this session'}
        </button>
      </div>
    );
  }
  return (
    <section className={`sumcard ${open ? 'open' : ''}`}>
      <header onClick={toggle} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && toggle()} aria-expanded={open}>
        <Sparkle />
        <h3>{sum.headline || 'Summary'}</h3>
        {sum.stale && <span className="sum-stale" title="The session continued after this summary was written">Outdated</span>}
        <span className="chev" aria-hidden>{open ? '▾' : '▸'}</span>
      </header>
      {open && (
        <div className="sum-body">
          <p className="sum-text">{sum.summary}</p>
          <div className="sum-cols">
            {ev?.outcomes.length ? <Outcomes items={ev.outcomes} onJump={onJump} onMark={onMark} /> : <List title="Done" items={sum.done} />}
            {ev?.decisions.length ? (
              <div className="sum-list">
                <h4>Decided</h4>
                <ul>{ev.decisions.map((x, i) => <li key={i}>{x.text}{x.source && onJump ? <> <button className="linkish src" onClick={() => onJump(x.source!.seq)} title={x.source.excerpt}>source</button></> : null}</li>)}</ul>
              </div>
            ) : <List title="Decided" items={sum.decisions} />}
            <List title="Left open" items={sum.open} tone="open" />
          </div>
          <footer>
            <span className="faint">
              Written by {sum.model === 'sonnet' ? 'Sonnet' : 'Haiku'} {ago(sum.at)}{sum.costUSD ? ` · ${usd(sum.costUSD)}` : ''}
              {sum.partial ? ' · from your prompts only (Claude\'s replies were deleted)' : ''}
            </span>
            <button className="ghost small" onClick={make}>{sum.stale ? 'Update summary' : 'Rewrite'}</button>
          </footer>
        </div>
      )}
    </section>
  );
}

const LABEL: Record<Outcome['label'], string> = { verified: 'Verified', reported: 'Reported', 'needs-review': 'Needs review', accepted: 'Accepted' };

/** "Done" items with what backs them: Verified (a recorded check), Reported (only the summary says so), Needs review, or Accepted by you. */
function Outcomes({ items, onJump, onMark }: { items: Outcome[]; onJump?: (seq: number) => void; onMark?: (o: Outcome, state: 'accepted' | 'needs-review' | null) => void }) {
  return (
    <div className="sum-list">
      <h4>Done</h4>
      <ul className="outcomes">
        {items.map((x) => (
          <li key={x.id}>
            <span className={`olabel ${x.label}`} title={x.label === 'accepted' ? `You accepted this. Orbit's own label: ${LABEL[x.auto]}. ${x.why}` : x.why}>{LABEL[x.label]}</span>
            <span className="otext">{x.text}</span>
            <span className="oacts">
              {x.evidence && onJump && <button className="linkish" onClick={() => onJump(x.evidence!.seq)} title={x.evidence.cmd}>{x.evidence.ok ? 'see check' : 'see failure'}</button>}
              {!x.evidence && x.source && onJump && <button className="linkish" onClick={() => onJump(x.source!.seq)} title={x.source.excerpt}>source</button>}
              {onMark && (x.markedAt
                ? <button className="linkish" onClick={() => onMark(x, null)}>Undo</button>
                : <>
                    <button className="linkish" onClick={() => onMark(x, 'accepted')} title="You checked it and it is right">Accept</button>
                    {x.label !== 'needs-review' && <button className="linkish" onClick={() => onMark(x, 'needs-review')} title="Flag it to look at again">Flag</button>}
                  </>)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function List({ title, items, tone }: { title: string; items: string[]; tone?: 'open' }) {
  if (!items.length) return null;
  return (
    <div className={`sum-list ${tone ?? ''}`}>
      <h4>{title}</h4>
      <ul>{items.map((t, i) => <li key={i}>{t}</li>)}</ul>
    </div>
  );
}

/**
 * One dialog for everything about summaries: the consent to turn them on, the model,
 * and summarizing every session that doesn't have one yet.
 */
export function SummariesPanel({ onClose, then, inline }: { onClose: () => void; then?: () => void; inline?: boolean }) {
  const o = useOrbit();
  const st = o.summaries;
  const [model, setModel] = useState<SumModel>(st?.model ?? 'haiku');
  const [busy, setBusy] = useState(false);
  useEffect(() => { o.refreshSummaries(true); }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => !inline && e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  if (!st) return null;
  const enable = async () => {
    setBusy(true);
    try {
      await api.summarySettings({ enabled: true, model });
      await o.refreshSummaries(true);
      if (then) { onClose(); then(); }
    } catch (e) { o.flash((e as Error).message); } finally { setBusy(false); }
  };
  const setM = async (m: SumModel) => { setModel(m); if (st.enabled) { await api.summarySettings({ model: m }); o.refreshSummaries(true); } };
  const all = async () => { try { const r = await api.summarize({ all: true }); o.flash(`Summarizing ${r.added} sessions.`); o.refreshSummaries(true); } catch (e) { o.flash((e as Error).message); } };
  const off = async () => { await api.summarySettings({ enabled: false }); o.refreshSummaries(true); };
  const b = st.batch;
  const inFlight = st.pending.length > 0;

  return (
    <PanelShell inline={inline} onClose={onClose} label="Session summaries">
        <header className="modal-head">
          <Sparkle size={18} />
          <h2>Session summaries</h2>
          {!inline && <button className="iconbtn" onClick={onClose} aria-label="Close">✕</button>}
        </header>

        {!st.available && <p className="error">The <code>claude</code> command was not found on this computer, so Orbit can't write summaries.</p>}

        {!st.enabled ? (
          <>
            <p>Claude reads a session and writes a short summary: what it was about, what got done, what was decided, and what is still open. It appears at the top of the session and is searchable.</p>
            <ul className="consent">
              <li><b>What is sent:</b> the session's prompts and Claude's replies (no tool output), up to about 15k tokens per session, to Anthropic.</li>
              <li><b>How:</b> through your own <code>claude</code> command, with your login and plan. It runs with no tools, so it can't read files or run commands.</li>
              <li><b>When:</b> only when you ask, for one session or all of them.</li>
              <li><b>Where it's kept:</b> on this computer, in <code>~/.orbit/summaries.json</code>.</li>
            </ul>
            <ModelPick model={model} onPick={setModel} />
            <footer className="modal-foot">
              <button className="ghost" onClick={onClose}>Not now</button>
              <button className="primary" onClick={enable} disabled={busy || !st.available}>{then ? 'Turn on and summarize' : 'Turn on summaries'}</button>
            </footer>
          </>
        ) : (
          <>
            <ModelPick model={model} onPick={setM} />
            <div className="sum-stats">
              <div><b>{st.count}</b><span>summarized</span></div>
              <div><b>{st.missing ?? '—'}</b><span>without a summary or outdated</span></div>
              {st.missing ? <div><b>≈{compact(st.estTokens ?? 0)}</b><span>tokens to do them all</span></div> : <div><b>✓</b><span>everything is summarized</span></div>}
            </div>
            {inFlight || b.total > 0 ? (
              <div className="sum-progress">
                <div className="bar"><i style={{ width: `${b.total ? (100 * (b.done + b.failed)) / b.total : 0}%` }} /></div>
                <p className="small dim">
                  {inFlight ? `${b.done + b.failed} of ${b.total} done` : `Finished: ${b.done} summarized`}
                  {b.failed ? ` · ${b.failed} failed` : ''}{b.costUSD ? ` · ${usd(b.costUSD)}${inFlight ? ' so far' : ' total'}` : ''}
                </p>
              </div>
            ) : null}
            <footer className="modal-foot">
              <button className="ghost small" onClick={off}>Turn off</button>
              <span className="grow" />
              {inFlight
                ? <button onClick={() => api.cancelSummaries().then(() => o.refreshSummaries(true))}>Stop after current</button>
                : <button className="primary" onClick={all} disabled={!st.missing}>Summarize {st.missing ? `${st.missing} sessions` : 'all'}</button>}
            </footer>
            <p className="small faint">Live sessions are skipped until they end. Summaries of sessions that continued are marked “Outdated” and included above.</p>
          </>
        )}
    </PanelShell>
  );
}

function ModelPick({ model, onPick }: { model: SumModel; onPick: (m: SumModel) => void }) {
  return (
    <div className="modelpick" role="radiogroup" aria-label="Model">
      {([['haiku', 'Haiku', 'Fast and cheapest. Good for most sessions.'], ['sonnet', 'Sonnet', 'Better at long, messy sessions. Costs more.']] as const).map(([id, name, desc]) => (
        <button key={id} role="radio" aria-checked={model === id} className={model === id ? 'on' : ''} onClick={() => onPick(id)}>
          <b>{name}</b><span>{desc}</span>
        </button>
      ))}
    </div>
  );
}

function lsGet(k: string) { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k: string, v: string) { try { localStorage.setItem(k, v); } catch {} }
