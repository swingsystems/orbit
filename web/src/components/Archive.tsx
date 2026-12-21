import { useEffect, useState } from 'react';
import { api, type ArchiveStatus, type Session } from '../api';
import { useOrbit } from '../ctx';
import { ago, tildify } from '../util';

export function ArchiveIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="3" y="4" width="18" height="5" rx="1" /><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9" /><path d="M10 13h4" />
    </svg>
  );
}

export function bytes(n: number) {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

const CAPS: [number, string][] = [[1024, '1 GB'], [2048, '2 GB'], [5120, '5 GB'], [10240, '10 GB'], [0, 'No limit']];

/** One line on the Board: what the archive holds, and a way in. */
export function ArchiveStrip() {
  const o = useOrbit();
  const a = o.data.archive;
  if (!a) return null;
  return (
    <button className={`archstrip ${a.enabled ? '' : 'off'}`} onClick={o.openArchive}>
      <ArchiveIcon />
      {a.enabled ? (
        <span>
          <b>Archive</b> · {a.sessions} sessions kept in {bytes(a.bytes)}
          {a.originalBytes > a.bytes ? <span className="dim"> ({bytes(a.originalBytes)} uncompressed)</span> : null}
          {a.onlyHere ? <> · <b className="amber">{a.onlyHere} deleted by Claude Code, safe here</b></> : null}
          {a.running ? <span className="dim"> · backing up…</span> : null}
        </span>
      ) : <span><b>Archive is off.</b> <span className="dim">Transcripts Claude Code deletes are gone for good.</span></span>}
      <span className="link">Manage</span>
    </button>
  );
}

/** Top of a session that only exists in the archive. */
export function ArchivedBanner({ s: opened }: { s: Session }) {
  const o = useOrbit();
  const [busy, setBusy] = useState(false);
  // The list refreshes after a restore; the opened detail doesn't, so read the current state from the list.
  const s = o.data.sessions.find((x) => x.key === opened.key) ?? opened;
  if (s.archive?.state !== 'only') return null;
  const restore = async () => { setBusy(true); try { await o.restore(s); } finally { setBusy(false); } };
  return (
    <div className="archbanner">
      <ArchiveIcon size={16} />
      <span>Claude Code deleted this transcript. You're reading Orbit's archived copy from {ago(s.archive.at)}.</span>
      <button className="small" onClick={restore} disabled={busy} title="Copies it back into Claude Code's folder so claude --resume works">{busy ? 'Restoring…' : 'Restore to Claude Code'}</button>
      {s.resumable && <button className="small primary" disabled={!o.canTerm || busy} onClick={() => o.resume(s)}>Restore and resume</button>}
    </div>
  );
}

export function ArchivePanel({ onClose }: { onClose: () => void }) {
  const o = useOrbit();
  const [st, setSt] = useState<ArchiveStatus | null>(o.data.archive ?? null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { api.archive().then(setSt).catch(() => {}); }, []);
  useEffect(() => {
    if (!st?.running) return;
    const t = setInterval(() => api.archive().then((x) => { setSt(x); if (!x.running) o.reload(); }).catch(() => {}), 1500);
    return () => clearInterval(t);
  }, [st?.running]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  if (!st) return null;

  const act = async (name: string, fn: () => Promise<unknown>) => {
    setBusy(name);
    try { await fn(); setSt(await api.archive()); await o.reload(); } catch (e) { o.flash((e as Error).message); } finally { setBusy(null); }
  };
  const now = () => act('now', async () => { setSt(await api.archiveNow()); });
  const all = () => act('all', async () => {
    const r = await api.restoreAll();
    o.flash(r.sessions ? `Restored ${r.sessions} sessions to Claude Code. They can be resumed again.` : 'Nothing to restore.');
  });
  const set = (b: { enabled?: boolean; capMB?: number }) => act('set', async () => { setSt(await api.archiveSettings(b)); });
  const ratio = st.bytes ? Math.round(st.originalBytes / st.bytes) : 0;

  return (
    <div className="modal-veil" onMouseDown={onClose}>
      <div className="modal" role="dialog" aria-label="Transcript archive" onMouseDown={(e) => e.stopPropagation()}>
        <header className="modal-head arch">
          <ArchiveIcon size={18} />
          <h2>Transcript archive</h2>
          <button className="iconbtn" onClick={onClose} aria-label="Close">✕</button>
        </header>
        <p>Claude Code deletes transcripts after {o.data.retention.days} days. Orbit keeps a compressed copy of each one, so you can still read, search and resume old sessions.</p>

        <div className="sum-stats">
          <div><b>{st.sessions}</b><span>sessions kept</span></div>
          <div><b>{bytes(st.bytes)}</b><span>on disk{ratio > 1 ? ` · ${ratio}× smaller` : ''}</span></div>
          <div><b>{st.onlyHere}</b><span>deleted by Claude Code, kept here</span></div>
        </div>

        <h3 className="arch-h">Restoring</h3>
        <ul className="consent">
          <li><b>Just resume.</b> Press Resume on any session, including deleted ones. Orbit puts the transcript back first.</li>
          <li><b>Put back without resuming:</b> open the session and choose <i>Restore to Claude Code</i>, or restore everything below.</li>
          <li><b>From a terminal:</b> <code>orbit restore &lt;session-id&gt;</code> or <code>orbit restore --all</code>.</li>
          <li><b>On a new computer:</b> copy <code>{tildify(st.dir, o.home)}</code> into the same place on the new computer, then run <code>orbit restore --all</code>.</li>
        </ul>
        <p className="small faint">Restoring never overwrites a file Claude Code already has. A restored transcript counts as new, so Claude Code's cleanup waits its full {o.data.retention.days} days again.</p>

        <h3 className="arch-h">Space</h3>
        <div className="capsel" role="radiogroup" aria-label="Archive size limit">
          {CAPS.map(([mb, label]) => (
            <button key={mb} role="radio" aria-checked={st.capMB === mb} className={st.capMB === mb ? 'on' : ''} disabled={!!busy} onClick={() => set({ capMB: mb })}>{label}</button>
          ))}
        </div>
        <p className="small faint">
          Over the limit, the oldest sessions are removed from the archive first.
          {st.prunedBefore ? ` Sessions last used before ${new Date(st.prunedBefore).toLocaleDateString()} were removed to make room.` : ''}
          {' '}Stored in <code>{tildify(st.dir, o.home)}</code>, never sent anywhere.
        </p>

        <footer className="modal-foot">
          <button className="ghost small" disabled={!!busy} onClick={() => set({ enabled: !st.enabled })}>{st.enabled ? 'Turn off' : 'Turn on'}</button>
          <span className="small faint grow">
            {st.running ? 'Backing up…' : st.last.at ? `Last backup ${ago(st.last.at)}${st.last.copied ? ` · ${st.last.copied} files` : ''}${st.last.failed ? ` · ${st.last.failed} failed` : ''}` : st.enabled ? 'Backs up every 10 minutes while Orbit runs.' : ''}
          </span>
          <button disabled={!!busy || st.running} onClick={now}>{busy === 'now' || st.running ? 'Backing up…' : 'Back up now'}</button>
          <button className="primary" disabled={!!busy || !st.onlyHere} onClick={all}>{busy === 'all' ? 'Restoring…' : st.onlyHere ? `Restore ${st.onlyHere} to Claude Code` : 'Nothing to restore'}</button>
        </footer>
      </div>
    </div>
  );
}
