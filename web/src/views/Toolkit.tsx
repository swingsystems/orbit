import { useEffect, useMemo, useState } from 'react';
import { api, type McpState, type Toolkit as TK, type TkServer } from '../api';
import { useOrbit } from '../ctx';
import { Clip } from '../components/Clip';
import { InfoTip } from '../components/InfoTip';
import { ago } from '../util';

type Tab = 'connectors' | 'mcp' | 'plugins' | 'skills' | 'hooks';
const STATE_LABEL: Record<McpState, string> = { connected: 'Connected', auth: 'Needs sign-in', pending: 'Waiting for approval', failed: 'Failed', unknown: 'Not checked' };
const STATE_HELP: Partial<Record<McpState, string>> = {
  auth: 'Open Claude Code and run /mcp to sign in to this one.',
  pending: 'A project server Claude Code has not been allowed to start yet. Open claude in that folder to approve it.',
  failed: 'Claude Code could not start or reach it. Run claude mcp list in a terminal for the error.',
  unknown: 'Only servers available from your home folder are checked. Project servers are checked when Claude runs in that folder.',
};
const SCOPE_LABEL: Record<TkServer['scope'], string> = { user: 'Yours', local: 'This folder only', project: 'Project (.mcp.json)', plugin: 'From plugin', detected: 'Found by Claude Code' };
const base = (p?: string | null) => (p ? p.split(/[\\/]/).filter(Boolean).pop() ?? p : '');

let cache: TK | null = null;

/** Everything Claude Code can use on this computer: connectors, MCP servers, plugins, skills, hooks. */
export function Toolkit() {
  const o = useOrbit();
  const [tk, setTk] = useState<TK | null>(cache);
  const [tab, setTab] = useState<Tab>(() => (lsGet('orbit.tk.tab') as Tab) || 'connectors');
  const [q, setQ] = useState('');
  const [err, setErr] = useState<string | null>(null);

  const load = () => api.toolkit().then((t) => { cache = t; setTk(t); return t; }).catch((e) => { setErr(e.message); return null; });
  const check = async () => {
    setTk((t) => (t ? { ...t, status: { ...t.status, running: true } } : t));
    try { await api.checkToolkit(); } catch (e) { o.flash((e as Error).message); }
    load();
  };
  useEffect(() => { load().then((t) => { if (t && !t.status.checkedAt && !t.status.running) check(); }); }, []);
  useEffect(() => { lsSet('orbit.tk.tab', tab); }, [tab]);

  const status = (key: string): McpState => tk?.status.items[key] ?? 'unknown';
  const serverKey = (s: TkServer) => (s.scope === 'plugin' ? `plugin:${s.plugin}:${s.name}` : s.name);
  // The check runs from the home folder, so folder-only servers elsewhere have no status (and may share a name).
  const serverState = (s: TkServer): McpState => (s.project && s.project !== o.data.home ? 'unknown' : status(serverKey(s)));
  const needle = q.trim().toLowerCase();
  const hit = (...xs: (string | null | undefined)[]) => !needle || xs.some((x) => x?.toLowerCase().includes(needle));

  const view = useMemo(() => {
    if (!tk) return null;
    return {
      connectors: tk.connectors.filter((c) => hit(c.name)).sort((a, b) => order(status(a.id)) - order(status(b.id)) || a.name.localeCompare(b.name)),
      mcp: tk.mcp.filter((s) => hit(s.name, s.target, s.plugin, s.project)),
      plugins: tk.plugins.filter((p) => hit(p.name, p.description, p.marketplace)),
      skills: tk.skills.filter((s) => hit(s.name, s.description, s.plugin, s.project)),
      hooks: tk.hooks.filter((h) => hit(h.event, h.run, h.plugin, h.matcher, h.project)),
    };
  }, [tk, needle]);

  if (err && !tk) return <div className="pane-empty error">{err}</div>;
  if (!tk || !view) return <div className="pane-empty"><div className="spinner" /> Reading your Claude Code setup…</div>;

  const needSignIn = tk.connectors.filter((c) => status(c.id) === 'auth').length;
  const tiles: { id: Tab; label: string; n: number; sub: string }[] = [
    { id: 'connectors', label: 'Connectors', n: tk.connectors.length, sub: needSignIn ? `${needSignIn} need sign-in` : 'claude.ai apps' },
    { id: 'mcp', label: 'MCP servers', n: tk.mcp.length, sub: `${tk.mcp.filter((s) => serverState(s) === 'connected').length} connected` },
    { id: 'plugins', label: 'Plugins', n: tk.plugins.length, sub: `${tk.plugins.filter((p) => p.enabled).length} on` },
    { id: 'skills', label: 'Skills', n: tk.skills.length, sub: `${new Set(tk.skills.map((s) => s.source)).size} sources` },
    { id: 'hooks', label: 'Hooks', n: tk.hooks.length, sub: `${new Set(tk.hooks.map((h) => h.event)).size} events` },
  ];
  const openFolder = (p?: string) => p && o.openProject(p);

  return (
    <div className="tk">
      <div className="tk-inner">
        <header className="tk-head">
          <div>
            <h1>Plugins &amp; MCP</h1>
            <p className="dim">What Claude Code can use on this computer. Read-only — change things in Claude Code with <code>/plugin</code>, <code>/mcp</code> and <code>/hooks</code>.</p>
          </div>
          <div className="tk-check">
            <span className="small faint">
              {tk.status.running ? 'Checking connections…' : tk.status.checkedAt ? `Checked ${ago(tk.status.checkedAt)}` : 'Not checked yet'}
            </span>
            <button className="small" onClick={check} disabled={tk.status.running}>
              {tk.status.running ? <span className="spinner sm" /> : null} Check connections
            </button>
          </div>
        </header>
        {tk.status.error && <p className="error small">{tk.status.error}</p>}

        <div className="tk-tiles" role="tablist">
          {tiles.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={`tk-tile ${tab === t.id ? 'on' : ''}`} onClick={() => setTab(t.id)}>
              <span className="tk-tile-label">{t.label}</span>
              <b>{t.n}</b>
              <span className={`tk-tile-sub ${t.id === 'connectors' && needSignIn ? 'warn' : ''}`}>{t.sub}</span>
            </button>
          ))}
        </div>

        <input className="field tk-filter" placeholder={`Filter ${tiles.find((t) => t.id === tab)!.label.toLowerCase()}`} value={q} onChange={(e) => setQ(e.target.value)} />

        {tab === 'connectors' && (
          <ul className="tk-list">
            {view.connectors.map((c) => <Row key={c.id} state={status(c.id)} name={c.name} tags={['claude.ai']} />)}
            {!view.connectors.length && <Empty what="connectors" note="Connectors are the apps you connect on claude.ai (Gmail, Drive, Notion…). Claude Code uses them when you're signed in with your Claude account." />}
          </ul>
        )}

        {tab === 'mcp' && (
          <ul className="tk-list">
            {view.mcp.map((s, i) => (
              <Row key={`${s.scope}:${s.project ?? ''}:${s.name}:${i}`} state={serverState(s)} name={s.name}
                tags={[SCOPE_LABEL[s.scope] + (s.plugin ? ` ${s.plugin}` : ''), s.transport]}
                detail={s.target} folder={s.project} onFolder={() => openFolder(s.project)} />
            ))}
            {!view.mcp.length && <Empty what="MCP servers" note="Add one with claude mcp add, or install a plugin that ships one." />}
          </ul>
        )}

        {tab === 'plugins' && (
          <div className="tk-plugins">
            {view.plugins.map((p) => (
              <article key={p.id} className={`tk-plugin ${p.enabled ? '' : 'off'}`}>
                <header>
                  <b>{p.name}</b>
                  {ver(p.version) && <span className="mono faint" title={p.version ?? ''}>{ver(p.version)}</span>}
                  <span className="grow" />
                  <span className={`tk-badge ${p.enabled ? 'on' : ''}`}>{p.enabled ? 'On' : 'Off'}</span>
                </header>
                <Clip className="tk-plugin-desc" text={p.description || 'No description.'} lines={2} />
                <footer>
                  {([['skills', 'skill'], ['commands', 'command'], ['agents', 'agent'], ['hooks', 'hook'], ['mcp', 'MCP server']] as const)
                    .filter(([k]) => p.counts[k]).map(([k, w]) => (
                      <button key={k} className="tk-count" onClick={() => { setTab(k === 'mcp' ? 'mcp' : k === 'hooks' ? 'hooks' : 'skills'); setQ(p.name); }}
                        disabled={k === 'commands' || k === 'agents'}>
                        {p.counts[k]} {w}{p.counts[k] === 1 ? '' : 's'}
                      </button>
                    ))}
                  <span className="grow" />
                  <span className="faint small" title={p.updatedAt ? `Updated ${new Date(p.updatedAt).toLocaleString()}` : ''}>{p.marketplace}</span>
                </footer>
              </article>
            ))}
            {!view.plugins.length && <Empty what="plugins" note="Browse and install plugins in Claude Code with /plugin." />}
          </div>
        )}

        {tab === 'skills' && <Skills tk={view.skills} onFolder={openFolder} />}

        {tab === 'hooks' && (
          <ul className="tk-list">
            {view.hooks.map((h, i) => (
              <li key={i} className="tk-row">
                <span className="tk-event mono">{h.event}</span>
                <span className="tk-name mono">{h.run}</span>
                <span className="tk-tags">
                  {h.matcher && <span className="otag" title="Runs only for these tools">{h.matcher}</span>}
                  <span className="otag">{h.source === 'plugin' ? `plugin ${h.plugin}` : h.source === 'project' ? 'project' : 'yours'}</span>
                </span>
                {h.project && <button className="linkish tk-folder" onClick={() => openFolder(h.project)}>{base(h.project)}</button>}
              </li>
            ))}
            {!view.hooks.length && <Empty what="hooks" note="Hooks run your own commands at moments like session start or before a tool runs. Set them up with /hooks." />}
          </ul>
        )}
      </div>
    </div>
  );
}

function Skills({ tk, onFolder }: { tk: TK['skills']; onFolder: (p?: string) => void }) {
  const groups = useMemo(() => {
    const m = new Map<string, { label: string; project?: string; items: TK['skills'] }>();
    for (const s of tk) {
      const k = s.source === 'plugin' ? `p:${s.plugin}` : s.source === 'project' ? `f:${s.project}` : s.source;
      const label = s.source === 'user' ? 'Yours' : s.source === 'claude.ai' ? 'From your claude.ai account' : s.source === 'plugin' ? `Plugin · ${s.plugin}` : `Folder · ${base(s.project)}`;
      if (!m.has(k)) m.set(k, { label, project: s.project, items: [] });
      m.get(k)!.items.push(s);
    }
    return [...m.values()];
  }, [tk]);
  if (!tk.length) return <ul className="tk-list"><Empty what="skills" note="Skills teach Claude a task. Add your own in ~/.claude/skills or get them from plugins." /></ul>;
  return (
    <div className="tk-skills">
      {groups.map((g) => (
        <section key={g.label}>
          <h3>{g.label} <span className="faint">{g.items.length}</span>{g.project && <button className="linkish" onClick={() => onFolder(g.project)}>open folder</button>}</h3>
          <ul className="tk-list">
            {g.items.map((s) => (
              <li key={s.name} className="tk-row skill">
                <span className="tk-name mono">{s.name}</span>
                <Clip className="tk-desc" text={s.description || '—'} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Row({ state, name, tags, detail, folder, onFolder }: { state: McpState; name: string; tags: string[]; detail?: string | null; folder?: string; onFolder?: () => void }) {
  return (
    <li className="tk-row">
      <span className={`st st-${state}`} title={STATE_LABEL[state]} />
      <span className="tk-name">{name}</span>
      <span className={`tk-state s-${state}`}>
        {STATE_LABEL[state]}
        {STATE_HELP[state] && <InfoTip label="What to do"><p>{STATE_HELP[state]}</p></InfoTip>}
      </span>
      <span className="tk-tags">{tags.filter(Boolean).map((t) => <span key={t} className="otag">{t}</span>)}</span>
      {detail && <span className="tk-detail mono" title={detail}>{detail}</span>}
      {folder && <button className="linkish tk-folder" onClick={onFolder}>{base(folder)}</button>}
    </li>
  );
}

function Empty({ what, note }: { what: string; note: string }) {
  return <li className="tk-empty"><b>No {what} here.</b> <span className="dim">{note}</span></li>;
}

/** "1.2.0" → v1.2.0, a git hash → its first 7 characters, "unknown" → nothing. */
const ver = (v: string | null) => (!v || v === 'unknown' ? null : /^[0-9a-f]{8,}$/i.test(v) ? v.slice(0, 7) : `v${v}`);
const order = (s: McpState) => ({ auth: 0, failed: 1, pending: 2, connected: 3, unknown: 4 })[s];
function lsGet(k: string) { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k: string, v: string) { try { localStorage.setItem(k, v); } catch {} }
