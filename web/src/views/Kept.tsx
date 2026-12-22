import { useMemo, useState } from 'react';
import { api, type Session } from '../api';
import { useOrbit } from '../ctx';
import { bytes } from '../components/Archive';
import { ago, avatarColor, initials } from '../util';

/*
 * Kept by Orbit: conversations Claude Code has deleted that Orbit still has. Read them, put them back so
 * `claude --resume` works again, or delete Orbit's copy (after a confirmation that says what is lost).
 */
export function Kept() {
  const o = useOrbit();
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const a = o.data.archive;
  const groups = useMemo(() => {
    const only = o.data.sessions.filter((s) => s.archive?.state === 'only' && !s.machine).sort((x, y) => y.lastActiveAt - x.lastActiveAt);
    const m = new Map<string, Session[]>();
    for (const s of only) { const k = s.cwd ?? ''; if (!m.has(k)) m.set(k, []); m.get(k)!.push(s); }
    return [...m.entries()];
  }, [o.data.sessions]);
  const names = new Map(o.data.projects.map((p) => [p.cwd ?? '', p.name]));
  const total = groups.reduce((n, [, l]) => n + l.length, 0);

  const restore = async (s: Session) => { setBusy(s.key); try { await o.restore(s); } finally { setBusy(null); } };
  const forget = async (s: Session) => {
    setBusy(s.key);
    try { await api.forgetArchive({ keys: [s.key] }); o.flash('Deleted Orbit\'s copy.'); setConfirm(null); await o.reload(); }
    catch (e) { o.flash((e as Error).message); } finally { setBusy(null); }
  };

  return (
    <div className="kept">
      <header className="kept-head">
        <h2>Kept by Orbit</h2>
        <p className="faint">
          Claude Code deletes conversations after {o.data.retention.days} days. {a?.enabled === false ? 'Orbit\'s backup is off, so nothing new is being kept.' : 'Orbit keeps a compressed copy of each one.'}
          {' '}<button className="linkish" onClick={() => o.openSettings('storage')}>Storage settings</button>
        </p>
      </header>
      {!total ? (
        <p className="dim">Nothing here yet. When Claude Code deletes an old conversation, Orbit's copy shows up here and you can still read, search and resume it.</p>
      ) : groups.map(([cwd, list]) => {
        const name = names.get(cwd) ?? (cwd.split(/[\\/]/).filter(Boolean).pop() || 'No folder');
        return (
          <section key={cwd} className="kept-group">
            <h3 className="now-label"><span className="pav" style={{ background: avatarColor(name) }} aria-hidden>{initials(name)}</span>{name} <span className="faint">· {list.length}</span></h3>
            <ul className="kept-list">
              {list.map((s) => (
                <li key={s.key}>
                  <button className="kept-main" onClick={() => o.openSession(s)}>
                    <b>{o.data.headlines?.[s.key] ?? s.displayTitle}</b>
                    <span className="faint small">{ago(s.lastActiveAt)} · {s.prompts ?? s.userTurns ?? 0} prompts · {bytes(s.archive!.gzBytes)}</span>
                  </button>
                  <button className="ghost small" disabled={!!busy} onClick={() => restore(s)}>{busy === s.key ? 'Working…' : 'Put back in Claude Code'}</button>
                  <button className="ghost small" disabled={!!busy} onClick={() => setConfirm(s.key)} aria-label={`Delete Orbit's copy of ${s.displayTitle}`}>Delete</button>
                  {confirm === s.key && (
                    <div className="set-confirm" role="group" aria-label="Confirm delete">
                      <span>Claude Code already deleted this conversation, so Orbit's copy is the last one. Delete it for good?</span>
                      <button className="ghost small" onClick={() => setConfirm(null)}>Cancel</button>
                      <button className="danger small" disabled={!!busy} onClick={() => forget(s)}>Delete for good</button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
