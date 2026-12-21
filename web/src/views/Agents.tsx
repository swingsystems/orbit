import { useEffect, useMemo, useState } from 'react';
import { api, type CloudItem, type Job } from '../api';
import { useOrbit } from '../ctx';
import { Clip } from '../components/Clip';
import { ago, compact, tildify, when } from '../util';

/** Background sessions (`claude --bg`) and cloud sessions (claude.ai/code), side by side. */
export function Agents() {
  const o = useOrbit();
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [avail, setAvail] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);

  const load = (fresh = false) => api.jobs(fresh).then((r) => { setJobs(r.jobs); setAvail(r.available); setErr(null); }).catch((e) => setErr(e.message));
  useEffect(() => {
    load();
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 10000);
    return () => clearInterval(t);
  }, []);

  const selected = jobs?.find((j) => j.id === focus) ?? null;
  const counts = useMemo(() => {
    const c = { needs: 0, working: 0 };
    for (const j of jobs ?? []) { const s = state(j); if (s === 'blocked') c.needs++; if (s === 'working') c.working++; }
    return c;
  }, [jobs]);

  return (
    <div className="agents">
      <section className="ag-main">
        <header className="ag-head">
          <div>
            <p className="eyebrow">Background sessions</p>
            <h1>{jobs == null ? 'Loading…' : jobs.length === 0 ? 'Nothing running in the background' : <>{counts.working} working{counts.needs ? <span className="hero-wait">, {counts.needs} need you</span> : null}</>}</h1>
          </div>
          <button className="ghost small" onClick={() => load(true)}>Refresh</button>
        </header>
        {err && <p className="error">{err}</p>}
        <NewJob disabled={!avail} onStarted={() => setTimeout(() => load(true), 1500)} />
        {jobs && jobs.length === 0 && (
          <p className="dim">Start one above, or run <code>claude --bg "your task"</code> in any terminal. Background sessions keep working after you close the terminal, and show up here.</p>
        )}
        <ul className="joblist">
          {(jobs ?? []).map((j) => (
            <li key={j.id}>
              <button className={`jobrow ${focus === j.id ? 'on' : ''}`} onClick={() => setFocus(focus === j.id ? null : j.id)}>
                <StateDot s={state(j)} />
                <span className="job-main">
                  <Clip text={j.name || j.intent || j.id} />
                  <span className="job-sub">{tildify(j.cwd, o.home)} · {ago(j.updatedAt)}{j.tokens ? ` · ${compact(j.tokens)} tokens` : ''}</span>
                  {state(j) === 'blocked' && j.needs && <span className="job-needs">Needs you: {j.needs}</span>}
                </span>
                <span className={`job-state st-${state(j)}`}>{LABEL[state(j)] ?? state(j)}</span>
              </button>
              {focus === j.id && selected && <JobDetail j={selected} reload={() => load(true)} />}
            </li>
          ))}
        </ul>
      </section>
      <aside className="ag-side">
        <Cloud />
      </aside>
    </div>
  );
}

const LABEL: Record<string, string> = { working: 'Working', blocked: 'Needs you', done: 'Done', failed: 'Failed', stopped: 'Stopped', idle: 'Idle' };
const state = (j: Job) => (j.live || j.state || 'unknown').toLowerCase();

function StateDot({ s }: { s: string }) {
  return <span className={`dot ${s === 'working' ? 'busy' : s === 'blocked' ? 'idle' : 'ended'}`} aria-hidden />;
}

function JobDetail({ j, reload }: { j: Job; reload: () => void }) {
  const o = useOrbit();
  const [full, setFull] = useState<Job | null>(null);
  const [logs, setLogs] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { api.job(j.id).then(setFull).catch(() => {}); }, [j.id, j.updatedAt]);
  const sess = j.sessionKey ? o.data.sessions.find((s) => s.key === j.sessionKey) : null;
  const act = async (a: 'logs' | 'stop' | 'rm') => {
    if (a === 'rm' && !window.confirm(`Delete the background session “${j.name || j.id}”?\n\nThis runs claude rm ${j.id}: the session and its conversation are removed and cannot be brought back.`)) return;
    setBusy(a);
    try {
      const r = await api.jobAction(j.id, a);
      if (a === 'logs') setLogs(r.text || '(no output)');
      else { o.flash(a === 'stop' ? 'Stopped. Its conversation is kept; Attach to pick it up again.' : 'Deleted.'); reload(); }
    } catch (e) { o.flash((e as Error).message); } finally { setBusy(null); }
  };
  const tl = full?.timeline ?? [];
  return (
    <div className="jobdetail">
      {j.intent && <p className="job-intent">“{j.intent}”</p>}
      {j.detail && state(j) !== 'blocked' && <p className="small dim">{j.detail}</p>}
      {j.suggestedReply && <p className="small"><span className="eyebrow">Suggested reply</span> {j.suggestedReply}</p>}
      <div className="row-actions">
        <button className="primary small" disabled={!o.canTerm} onClick={() => o.attachJob(j.id, j.name ?? undefined)} title={`claude attach ${j.id}`}>Attach</button>
        <button className="small" disabled={!!busy} onClick={() => act('logs')}>{busy === 'logs' ? 'Loading…' : 'Recent output'}</button>
        {state(j) === 'working' && <button className="small" disabled={!!busy} onClick={() => act('stop')}>Stop</button>}
        {sess && <button className="small ghost" onClick={() => o.openSession(sess)}>Open conversation</button>}
        <span className="grow" />
        <button className="small ghost danger" disabled={!!busy} onClick={() => act('rm')}>Delete</button>
      </div>
      {logs != null && <pre className="joblogs">{logs}</pre>}
      {tl.length > 0 && (
        <ol className="jobtl">
          {[...tl].reverse().slice(0, 30).map((e, i) => (
            <li key={i}>
              <time>{when(e.at)}</time>
              <span className={`job-state st-${(e.state || '').toLowerCase()}`}>{LABEL[(e.state || '').toLowerCase()] ?? e.state}</span>
              <span className="tl-text">{e.detail || (e.text ? e.text.slice(0, 300) : '')}</span>
            </li>
          ))}
        </ol>
      )}
      <p className="small faint">Started {when(j.createdAt)} · id <code>{j.id}</code>{j.version ? ` · Claude Code ${j.version}` : ''}</p>
    </div>
  );
}

function FolderPick({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const o = useOrbit();
  const folders = o.data.projects.filter((p) => p.cwd && p.exists && !p.machine).slice(0, 60);
  return (
    <select className="field small" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Folder">
      <option value="">Home folder</option>
      {folders.map((p) => <option key={p.cwd!} value={p.cwd!}>{tildify(p.cwd, o.home)}</option>)}
    </select>
  );
}

function NewJob({ disabled, onStarted }: { disabled: boolean; onStarted: () => void }) {
  const o = useOrbit();
  const [prompt, setPrompt] = useState('');
  const [cwd, setCwd] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!prompt.trim()) return;
    setBusy(true);
    try { await api.startJob({ cwd: cwd || null, prompt }); setPrompt(''); o.flash('Started in the background.'); onStarted(); }
    catch (e) { o.flash((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="newjob">
      <textarea className="field" rows={2} placeholder="Give Claude a task to work on in the background…" value={prompt} onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) go(); }} disabled={disabled} />
      <div className="newjob-row">
        <FolderPick value={cwd} onChange={setCwd} />
        <span className="small faint grow">Runs <code>claude --bg</code> with your usual permissions. ⌘↵ to start.</span>
        <button className="primary small" disabled={disabled || busy || !prompt.trim()} onClick={go}>{busy ? 'Starting…' : 'Start in background'}</button>
      </div>
    </div>
  );
}

function Cloud() {
  const o = useOrbit();
  const [recent, setRecent] = useState<CloudItem[]>([]);
  const [task, setTask] = useState('');
  const [ref, setRef] = useState('');
  const [cwd, setCwd] = useState('');
  const load = () => api.cloud().then((r) => setRecent(r.recent)).catch(() => {});
  useEffect(() => { load(); }, []);
  const run = (b: Parameters<typeof o.cloud>[0]) => { o.cloud(b); setTimeout(load, 800); };
  const cloudSessions = o.data.sessions.filter((s) => s.origin === 'cloud').slice(0, 8);

  return (
    <div className="cloud">
      <p className="eyebrow">Cloud sessions</p>
      <h2>Run on Anthropic's cloud</h2>
      <p className="small dim">Cloud sessions keep working with your computer off. Claude Code keeps no list of them on this computer, so start, attach and teleport from here. The full list is on <a href="https://claude.ai/code" target="_blank" rel="noopener noreferrer">claude.ai/code</a>.</p>

      <label className="cl-label">New cloud session</label>
      <textarea className="field" rows={2} placeholder="Describe the task…" value={task} onChange={(e) => setTask(e.target.value)} />
      <div className="newjob-row">
        <FolderPick value={cwd} onChange={setCwd} />
        <button className="small primary" disabled={!o.canTerm || !task.trim()} onClick={() => { run({ action: 'new', prompt: task, cwd: cwd || null }); setTask(''); }}>Start</button>
      </div>

      <label className="cl-label">Existing session</label>
      <input className="field small" placeholder="claude.ai/code link or session id" value={ref} onChange={(e) => setRef(e.target.value)} />
      <div className="newjob-row">
        <button className="small" disabled={!o.canTerm || !ref.trim()} onClick={() => run({ action: 'attach', ref: normal(ref) })} title="claude --cloud: watch and steer it here">Attach</button>
        <button className="small" disabled={!o.canTerm || !ref.trim()} onClick={() => run({ action: 'teleport', ref: normal(ref), cwd: cwd || null })} title="claude --teleport: bring it to this computer and continue locally">Teleport here</button>
      </div>

      {recent.length > 0 && (
        <>
          <label className="cl-label">Opened from Orbit</label>
          <ul className="cl-recent">
            {recent.map((c, i) => (
              <li key={i}>
                <Clip text={c.title || c.ref || 'Cloud session'} />
                <span className="small faint">{c.action === 'new' ? 'started' : c.action === 'attach' ? 'attached' : 'teleported'} {ago(c.at)}</span>
                {c.ref && <button className="small ghost" disabled={!o.canTerm} onClick={() => run({ action: 'attach', ref: c.ref! })}>Attach</button>}
              </li>
            ))}
          </ul>
        </>
      )}
      {cloudSessions.length > 0 && (
        <>
          <label className="cl-label">Teleported to this computer</label>
          <ul className="cl-recent">
            {cloudSessions.map((s) => (
              <li key={s.key}><button className="link" onClick={() => o.openSession(s)}><Clip text={s.displayTitle} /></button><span className="small faint">{ago(s.lastActiveAt)}</span></li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

const normal = (r: string) => r.trim().replace(/^claude\.ai\//, 'https://claude.ai/');
