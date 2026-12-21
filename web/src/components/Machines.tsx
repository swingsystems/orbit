import { useEffect, useState } from 'react';
import { api, type Machine } from '../api';
import { useOrbit } from '../ctx';
import { ago } from '../util';

export function MachineIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" />
    </svg>
  );
}

/** Board line: other computers Orbit reads over ssh. */
export function MachinesStrip() {
  const o = useOrbit();
  const ms = o.data.machines ?? [];
  return (
    <button className="archstrip" onClick={o.openMachines}>
      <MachineIcon />
      {ms.length ? (
        <span>
          <b>Machines</b> · this computer{ms.map((m) => (
            <span key={m.name}> · <span className={`dot ${m.ok ? 'ok' : m.ok === false ? 'bad' : 'ended'}`} aria-hidden /> {m.name} {m.ok ? <span className="dim">{m.sessions} sessions</span> : m.ok === false ? <span className="amber">can't connect</span> : <span className="dim">checking…</span>}</span>
          ))}
        </span>
      ) : <span><b>Other computers</b> <span className="dim">· see sessions from a server or another laptop over ssh</span></span>}
      <span className="link">{ms.length ? 'Manage' : 'Add a machine'}</span>
    </button>
  );
}

export function MachinesPanel({ onClose }: { onClose: () => void }) {
  const o = useOrbit();
  const [list, setList] = useState<Machine[]>(o.data.machines ?? []);
  const [host, setHost] = useState('');
  const [name, setName] = useState('');
  const [command, setCommand] = useState('orbit');
  const [busy, setBusy] = useState(false);
  const checking = list.some((m) => m.checking);

  useEffect(() => { api.machines().then(setList).catch(() => {}); }, []);
  useEffect(() => {
    if (!checking) return;
    const t = setInterval(() => api.machines().then((x) => { setList(x); if (!x.some((m) => m.checking)) o.reload(); }).catch(() => {}), 1500);
    return () => clearInterval(t);
  }, [checking]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const add = async () => {
    setBusy(true);
    try { setList(await api.addMachine({ host: host.trim(), name: (name || host).trim(), command: command.trim() || 'orbit' })); setHost(''); setName(''); }
    catch (e) { o.flash((e as Error).message); } finally { setBusy(false); }
  };
  const refresh = async (n: string) => { setList((x) => x.map((m) => (m.name === n ? { ...m, checking: true } : m))); setList(await api.refreshMachine(n)); o.reload(); };
  const remove = async (n: string) => { setList(await api.removeMachine(n)); o.reload(); };

  return (
    <div className="modal-veil" onMouseDown={onClose}>
      <div className="modal" role="dialog" aria-label="Machines" onMouseDown={(e) => e.stopPropagation()}>
        <header className="modal-head arch">
          <MachineIcon size={18} />
          <h2>Machines</h2>
          <button className="iconbtn" onClick={onClose} aria-label="Close">✕</button>
        </header>
        <p>See Claude Code sessions from another computer (a dev server, a second laptop) next to yours, and resume them in Orbit's terminal over ssh.</p>
        <ul className="consent">
          <li><b>On the other computer:</b> install Orbit with <code>npm install -g orbit-cc</code>. Nothing runs there and no port opens; Orbit only runs <code>orbit export</code> when it checks.</li>
          <li><b>Here:</b> <code>ssh &lt;host&gt;</code> must work without a password prompt (an ssh key or agent). Use an alias from <code>~/.ssh/config</code> for ports and usernames.</li>
          <li><b>Resume</b> opens <code>ssh -t host</code> → <code>claude --resume</code> in the session's folder there.</li>
        </ul>

        {list.length > 0 && (
          <ul className="machines">
            {list.map((m) => (
              <li key={m.name}>
                <span className={`dot ${m.checking ? 'ended' : m.ok ? 'ok' : 'bad'}`} aria-hidden />
                <span className="grow">
                  <b>{m.name}</b> <span className="mono small dim">ssh {m.host}</span>
                  <span className="small block">
                    {m.checking ? <span className="dim">Checking…</span>
                      : m.ok ? <span className="dim">{m.sessions} sessions · {m.machine?.platform} · Orbit {m.machine?.version} · checked {ago(m.at)}</span>
                      : m.error ? <span className="error">{m.error}</span> : null}
                  </span>
                </span>
                <button className="small ghost" disabled={m.checking} onClick={() => refresh(m.name)}>Check</button>
                <button className="small ghost" onClick={() => remove(m.name)}>Remove</button>
              </li>
            ))}
          </ul>
        )}

        <h3 className="arch-h">Add a machine</h3>
        <div className="addmachine">
          <label><span>ssh host</span><input className="field small" placeholder="devbox or me@devbox.local" value={host} onChange={(e) => setHost(e.target.value)} /></label>
          <label><span>Name</span><input className="field small" placeholder={host || 'devbox'} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label><span>Orbit command there</span><input className="field small mono" value={command} onChange={(e) => setCommand(e.target.value)} title="Use the full path if orbit is not on the PATH of non-interactive ssh, e.g. ~/.npm-global/bin/orbit" /></label>
        </div>
        <footer className="modal-foot">
          <span className="small faint grow">Sessions refresh every 2 minutes.</span>
          <button className="primary" disabled={busy || !host.trim()} onClick={add}>{busy ? 'Adding…' : 'Add and check'}</button>
        </footer>
      </div>
    </div>
  );
}
