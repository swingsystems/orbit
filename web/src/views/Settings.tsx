import { useEffect, useMemo, useState } from 'react';
import { api, type Sources } from '../api';
import { useOrbit } from '../ctx';
import { AccountChip } from '../components/AccountChip';
import { ArchivePanel, bytes } from '../components/Archive';
import { MachinesPanel } from '../components/Machines';
import { SummariesPanel } from '../components/Summaries';
import { Toolkit } from './Toolkit';
import { avatarColor, initials, tildify } from '../util';

/*
 * Settings: one page instead of a menu and four dialogs. Each section says what it changes, in plain words.
 */

export const SECTIONS = [
  ['appearance', 'Appearance'], ['notifications', 'Notifications'], ['summaries', 'AI summaries'], ['storage', 'Storage'],
  ['privacy', 'Privacy'], ['sources', 'Other tools'], ['computers', 'Remote machines'], ['tools', 'Plugins & MCP'], ['keyboard', 'Keyboard'], ['about', 'About'],
] as const;
export type Section = (typeof SECTIONS)[number][0];

export function Settings() {
  const o = useOrbit();
  const sec = o.settingsSection;
  return (
    <div className="lib settings">
      <nav className="libnav" aria-label="Settings">
        {SECTIONS.map(([id, label]) => (
          <button key={id} className={sec === id ? 'on' : ''} aria-current={sec === id ? 'page' : undefined} onClick={() => o.openSettings(id)}>{label}</button>
        ))}
      </nav>
      <div className="lib-body">
        <div className="set-page">
          {sec === 'appearance' && <Appearance />}
          {sec === 'notifications' && <Notifications />}
          {sec === 'summaries' && <SummariesPanel inline onClose={() => {}} />}
          {sec === 'storage' && <Storage />}
          {sec === 'privacy' && <Privacy />}
          {sec === 'sources' && <OtherTools />}
          {sec === 'computers' && <MachinesPanel inline onClose={() => {}} />}
          {sec === 'tools' && <Toolkit />}
          {sec === 'keyboard' && <Keyboard />}
          {sec === 'about' && <About />}
        </div>
      </div>
    </div>
  );
}

function Choice<T extends string>({ label, value, options, onPick }: { label: string; value: T; options: [T, string][]; onPick: (v: T) => void }) {
  return (
    <div className="capsel" role="radiogroup" aria-label={label}>
      {options.map(([v, l]) => <button key={v} role="radio" aria-checked={value === v} className={value === v ? 'on' : ''} onClick={() => onPick(v)}>{l}</button>)}
    </div>
  );
}

function Appearance() {
  const { prefs } = useOrbit();
  return (
    <section className="set-sec">
      <h2>Appearance</h2>
      <h3 className="set-h">Light or dark</h3>
      <Choice label="Light or dark" value={prefs.themePref} onPick={prefs.setThemePref} options={[['system', 'Same as this computer'], ['light', 'Light'], ['dark', 'Dark']]} />
      <h3 className="set-h">Start page</h3>
      <Choice label="Start page" value={prefs.boardStyle} onPick={prefs.pickBoard} options={[['home', 'Now'], ['classic', 'Classic board (0.5)']]} />
      <p className="small faint">The classic board stays available until Orbit 1.0 is final.</p>
    </section>
  );
}

function Notifications() {
  const { prefs } = useOrbit();
  const blocked = typeof Notification !== 'undefined' && Notification.permission === 'denied';
  return (
    <section className="set-sec">
      <h2>Notifications</h2>
      <p>Orbit can tell you when an agent needs you, while this page is open in a browser tab.</p>
      <label className="set-row">
        <input type="checkbox" checked={prefs.notify} onChange={prefs.toggleNotify} />
        <span><b>Show notifications</b><span className="faint set-sub small">{blocked ? 'Your browser blocks notifications for this page. Allow them in the browser\'s site settings.' : 'Your browser asks for permission the first time.'}</span></span>
      </label>
      <fieldset className="set-rules" disabled={!prefs.notify}>
        <legend className="set-h">Tell me when</legend>
        <label className="set-row"><input type="checkbox" checked={prefs.rules.waiting} onChange={(e) => prefs.setRule('waiting', e.target.checked)} /><span>An agent is waiting for my answer</span></label>
        <label className="set-row"><input type="checkbox" checked={prefs.rules.finished} onChange={(e) => prefs.setRule('finished', e.target.checked)} /><span>An agent finishes and stops running</span></label>
      </fieldset>
    </section>
  );
}

function Storage() {
  const o = useOrbit();
  const r = o.data.retention;
  const [ask, setAsk] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const set = async (days: number) => {
    setBusy(true);
    try { const x = await api.setRetention(days); o.flash(`Claude Code now keeps conversations for ${days} days. The old settings were saved to ${tildify(x.backup, o.home)}.`); await o.reload(); setAsk(null); }
    catch (e) { o.flash((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <>
      <section className="set-sec">
        <h2>How long Claude Code keeps sessions</h2>
        <p>Claude Code deletes sessions after <b>{r.days} days</b>{r.explicit ? '' : ' (its default)'}. This is Claude Code's own setting (<code>cleanupPeriodDays</code> in <code>{tildify(r.file, o.home)}</code>).</p>
        <Choice label="Keep sessions for" value={String(r.days)} onPick={(v) => setAsk(Number(v))}
          options={[['30', '30 days'], ['90', '90 days'], ['365', '1 year'], ['1095', '3 years']]} />
        {ask != null && ask !== r.days && (
          <div className="set-confirm" role="group" aria-label="Confirm">
            <span>Change Claude Code's setting to {ask} days? Orbit saves a copy of the settings file first.</span>
            <button className="ghost small" onClick={() => setAsk(null)}>Cancel</button>
            <button className="primary small" disabled={busy} onClick={() => set(ask)}>{busy ? 'Saving…' : 'Change it'}</button>
          </div>
        )}
      </section>
      <ArchivePanel inline onClose={() => {}} />
      <p className="small faint">To delete Orbit's copies for one project, or keep a project out of search and summaries, see <button className="linkish" onClick={() => o.openSettings('privacy')}>Privacy</button>.</p>
    </>
  );
}

function Privacy() {
  const o = useOrbit();
  const [ex, setEx] = useState<string[] | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.privacy().then((r) => setEx(r.exclusions.map((x) => x.cwd))).catch((e) => o.flash(e.message)); }, []);
  const copies = useMemo(() => {
    const m = new Map<string, { n: number; only: number; gz: number }>();
    for (const s of o.data.sessions) {
      if (!s.archive || s.machine) continue;
      const c = m.get(s.cwd ?? '') ?? { n: 0, only: 0, gz: 0 };
      c.n++; if (s.archive.state === 'only') c.only++; c.gz += s.archive.gzBytes || 0;
      m.set(s.cwd ?? '', c);
    }
    return m;
  }, [o.data.sessions]);
  const toggle = async (cwd: string, on: boolean) => {
    const prev = ex;
    setEx((x) => (on ? [...(x ?? []), cwd] : (x ?? []).filter((c) => c !== cwd))); // show the change at once
    try { const r = await api.setPrivacy(cwd, on); setEx(r.exclusions.map((x) => x.cwd)); await o.reload(); }
    catch (e) { setEx(prev); o.flash((e as Error).message); }
  };
  const forget = async (cwd: string) => {
    setBusy(true);
    try { const r = await api.forgetArchive({ project: cwd }); o.flash(`Deleted Orbit's copies of ${r.sessions} session${r.sessions === 1 ? '' : 's'} (${bytes(r.bytes)}).`); setConfirm(null); await o.reload(); }
    catch (e) { o.flash((e as Error).message); } finally { setBusy(false); }
  };
  const projects = o.data.projects.filter((p) => p.cwd && !p.machine);
  return (
    <section className="set-sec">
      <h2>Privacy</h2>
      <p>Everything Orbit reads stays on this computer. AI summaries are the only thing sent anywhere, and only when you turn them on.</p>
      <ul className="consent">
        <li><b>Don't send to AI:</b> Orbit never sends this project's sessions to Claude for summaries, and puts nothing from its history into the text it writes to start a new session (or to copy into another tool). You still see and search everything here; it stays on this computer.</li>
        <li><b>Delete Orbit's copies:</b> removes Orbit's backup of a project's sessions. Claude Code's own files are not touched, and Orbit stops backing that project's sessions up.</li>
      </ul>
      {!ex ? <p className="dim">Loading…</p> : (
        <ul className="set-plist">
          {projects.map((p) => {
            const on = ex.includes(p.cwd!);
            const c = copies.get(p.cwd!);
            return (
              <li key={p.cwd!}>
                <span className="pav" style={{ background: avatarColor(p.name) }} aria-hidden>{initials(p.name)}</span>
                <span className="grow set-pname"><b>{p.name}</b><span className="faint small set-sub">{tildify(p.cwd, o.home)}</span></span>
                <label className="set-switch"><input type="checkbox" checked={on} onChange={(e) => toggle(p.cwd!, e.target.checked)} aria-label={`Don't send ${p.name} to AI`} /><span>Don't send to AI</span></label>
                <button className="ghost small" disabled={!c} onClick={() => setConfirm(p.cwd!)}>{c ? `Delete Orbit's copies (${c.n})` : 'No copies'}</button>
                {confirm === p.cwd && c && (
                  <div className="set-confirm" role="group" aria-label={`Confirm deleting Orbit's copies for ${p.name}`}>
                    <span>
                      Delete Orbit's copies of {c.n} session{c.n === 1 ? '' : 's'} ({bytes(c.gz)})? Claude Code's own files stay.
                      {c.only ? <b className="amber"> {c.only} of them exist only in Orbit, so they will be gone for good.</b> : null}
                    </span>
                    <button className="ghost small" onClick={() => setConfirm(null)}>Cancel</button>
                    <button className="danger small" disabled={busy} onClick={() => forget(p.cwd!)}>{busy ? 'Deleting…' : 'Delete copies'}</button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const CAPS: [string, (c: Sources['providers'][number]['capabilities']) => boolean][] = [
  ['Read the conversation', (c) => c.conversation], ['Resume', (c) => c.resume], ['Answer from Orbit', (c) => c.reply !== 'none'],
  ['Working / waiting status', (c) => c.live], ['Earlier file versions', (c) => c.versions], ['Token usage', (c) => c.usage !== 'none'],
];

/** Codex and ChatGPT: read-only, and the table says exactly what Orbit can and cannot do with each. */
function OtherTools() {
  const o = useOrbit();
  const [src, setSrc] = useState<Sources | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => { api.sources().then(setSrc).catch((e) => o.flash(e.message)); }, []);
  const setCodex = async (on: boolean) => {
    setBusy('codex');
    try { setSrc(await api.setSources({ codex: on })); await o.reload(); } catch (e) { o.flash((e as Error).message); } finally { setBusy(null); }
  };
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setBusy('import');
    try {
      const r = await api.importChatGPT(f);
      setSrc(r.sources); await o.reload();
      o.flash(`Imported ${r.added} new and ${r.updated} updated conversation${r.added + r.updated === 1 ? '' : 's'}.${r.skippedEmpty ? ` ${r.skippedEmpty} empty ones skipped.` : ''}`);
    } catch (e) { o.flash((e as Error).message); } finally { setBusy(null); }
  };
  const remove = async () => {
    setBusy('remove');
    try { const r = await api.removeChatGPT(); setSrc(r.sources); setConfirm(false); await o.reload(); o.flash(`Deleted ${r.removed} imported conversation${r.removed === 1 ? '' : 's'} from Orbit.`); }
    catch (e) { o.flash((e as Error).message); } finally { setBusy(null); }
  };
  if (!src) return <section className="set-sec"><h2>Other tools</h2><p className="dim">Loading…</p></section>;
  const cx = src.codex, n = src.chatgpt.conversations;
  return (
    <section className="set-sec">
      <h2>Other tools</h2>
      <p>Orbit can show your work in other AI tools beside Claude Code. It only reads them: it never changes their files and never sends anything to them.</p>

      <h3 className="set-h3">Codex</h3>
      {cx.found ? (
        <>
          <label className="set-row">
            <span className="grow"><b>Show Codex sessions</b><span className="faint small set-sub">Read from Codex's session files on this computer{cx.enabled ? ` · ${cx.sessions} session${cx.sessions === 1 ? '' : 's'}${cx.helpers ? `, plus ${cx.helpers} helper thread${cx.helpers === 1 ? '' : 's'} shown inside them` : ''}` : ''}.</span></span>
            <span className="set-switch"><input type="checkbox" checked={cx.enabled} disabled={busy === 'codex'} onChange={(e) => setCodex(e.target.checked)} aria-label="Show Codex sessions" /><span>{cx.enabled ? 'On' : 'Off'}</span></span>
          </label>
          {cx.unreadable > 0 && <p className="small amber">{cx.unreadable} compressed Codex session{cx.unreadable === 1 ? '' : 's'} need Node.js 22.15 or newer to read.</p>}
        </>
      ) : <p className="dim small">Codex is not set up on this computer (no session folder found).</p>}

      <h3 className="set-h3">ChatGPT</h3>
      <p className="small">Import a ChatGPT data export to search your ChatGPT conversations here. In ChatGPT, open Settings › Data controls › Export data; ChatGPT emails you a zip. Choose that zip, or the conversations.json inside it.</p>
      <div className="set-row">
        <span className="grow"><b>{n ? `${n} conversation${n === 1 ? '' : 's'} imported` : 'Nothing imported yet'}</b>
          <span className="faint small set-sub">{n && src.chatgpt.importedAt ? `Last import ${new Date(src.chatgpt.importedAt).toLocaleDateString()}. Importing again updates them and keeps the rest.` : 'Kept in Orbit\'s folder on this computer only.'}</span></span>
        <label className={`btn-file small${busy ? ' disabled' : ''}`}>
          {busy === 'import' ? 'Importing…' : n ? 'Import again…' : 'Choose export…'}
          <input type="file" accept=".zip,.json,application/zip,application/json" disabled={!!busy} onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
        {n > 0 && <button className="ghost small" disabled={!!busy} onClick={() => setConfirm(true)}>Delete imported</button>}
      </div>
      {confirm && (
        <div className="set-confirm" role="group" aria-label="Confirm deleting imported ChatGPT conversations">
          <span>Delete Orbit's copy of {n} ChatGPT conversation{n === 1 ? '' : 's'}? Your conversations in ChatGPT are not affected; you can import the export again later.</span>
          <button className="ghost small" onClick={() => setConfirm(false)}>Cancel</button>
          <button className="danger small" disabled={busy === 'remove'} onClick={remove}>{busy === 'remove' ? 'Deleting…' : 'Delete imported'}</button>
        </div>
      )}

      <h3 className="set-h3">What Orbit can do with each</h3>
      <div className="set-matrix-wrap">
        <table className="set-matrix">
          <thead><tr><th scope="col">Where it ran</th>{CAPS.map(([l]) => <th key={l} scope="col">{l}</th>)}</tr></thead>
          <tbody>{src.providers.map((p) => (
            <tr key={p.id}><th scope="row">{p.label}</th>{CAPS.map(([l, f]) => <td key={l}>{f(p.capabilities) ? <span aria-label="Yes">✓</span> : <span className="faint" aria-label="No">—</span>}</td>)}</tr>
          ))}</tbody>
        </table>
      </div>
      <p className="small faint">Orbit never offers an action a tool does not support. Resume needs the session's folder and transcript; Answer works for sessions running in Orbit's own terminals. Codex usage is counted on its own and never added to your Claude usage.</p>
    </section>
  );
}

const KEYS: [string, string][] = [
  ['⌘K', 'Search everything, or jump to a project, session or action'], ['/', 'Search history'],
  ['G then N', 'Now'], ['G then P', 'Projects'], ['G then H', 'History'], ['G then T', 'Timeline'], ['G then ,', 'Settings'],
  ['⌘↵', 'Start the work you described'], ['Esc', 'Close a dialog'],
];

function Keyboard() {
  return (
    <section className="set-sec">
      <h2>Keyboard</h2>
      <table className="set-keys"><tbody>{KEYS.map(([k, d]) => <tr key={k}><td><kbd>{k}</kbd></td><td>{d}</td></tr>)}</tbody></table>
      <p className="small faint">On Windows and Linux, use Ctrl for ⌘.</p>
    </section>
  );
}

function About() {
  const o = useOrbit();
  return (
    <section className="set-sec">
      <h2>About Orbit</h2>
      <p><b>Orbit {o.data.version ?? ''}</b>, mission control for Claude Code.</p>
      <p>Orbit is an independent open-source project. It is not made by or affiliated with Anthropic. “Claude” and “Claude Code” are trademarks of Anthropic, PBC.</p>
      {o.data.account && <div className="set-acct"><span className="small faint">Claude account on this computer</span><AccountChip a={o.data.account} /></div>}
      <ul className="consent">
        <li><b>What Orbit reads:</b> Claude Code's files on this computer (sessions, memory, settings). It changes them only when you ask it to (restore a session, change how long conversations are kept).</li>
        <li><b>Where Orbit keeps its own data:</b> <code>~/.orbit</code>.</li>
        <li><b>Network:</b> Orbit listens only on this computer (127.0.0.1). It sends nothing anywhere unless you turn on AI summaries or add another computer.</li>
      </ul>
      <p className="small faint">Source, issues and updates: github.com/swingsystems/orbit</p>
    </section>
  );
}
