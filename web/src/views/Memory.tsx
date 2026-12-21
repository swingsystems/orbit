import { useEffect, useMemo, useState } from 'react';
import { api, type MemFile, type MemGroup } from '../api';
import { useOrbit } from '../ctx';
import { Clip } from '../components/Clip';
import { md } from '../md';
import { ago, tildify } from '../util';

const TYPE_LABEL: Record<string, string> = { user: 'About you', feedback: 'How to work', project: 'Project', reference: 'Reference' };

/** What Claude remembers between sessions: auto-memory notes and the CLAUDE.md files it loads. */
export function Memory() {
  const o = useOrbit();
  const [groups, setGroups] = useState<MemGroup[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [type, setType] = useState<string>('all');

  useEffect(() => { api.memory().then((r) => { setGroups(r.groups); setSel((s) => s ?? r.groups[0]?.key ?? null); }).catch((e) => setErr(e.message)); }, []);

  const g = groups?.find((x) => x.key === sel) ?? null;
  const ql = q.trim().toLowerCase();
  const match = (f: MemFile) => (type === 'all' || f.type === type) && (!ql || `${f.name ?? ''} ${f.description ?? ''} ${f.file}`.toLowerCase().includes(ql));
  const notes = useMemo(() => (g ? g.notes.filter(match) : []), [g, ql, type]);
  const types = useMemo(() => [...new Set((g?.notes ?? []).map((n) => n.type).filter(Boolean) as string[])], [g]);
  const total = (groups ?? []).reduce((n, x) => n + x.notes.length, 0);

  if (err) return <div className="pane-empty error">{err}</div>;
  if (!groups) return <div className="pane-empty"><div className="spinner" /> Reading memory…</div>;
  if (!groups.length) {
    return (
      <div className="pane-empty col">
        <h2>No memory yet</h2>
        <p className="dim">When Claude Code saves something to remember (your preferences, project facts, corrections), it lands in <code>~/.claude/projects/…/memory</code> and shows up here, along with your CLAUDE.md files.</p>
      </div>
    );
  }

  return (
    <div className="memory">
      <nav className="mem-groups" aria-label="Folders">
        <p className="eyebrow pad-x">{total} notes in {groups.filter((x) => x.notes.length).length} folders</p>
        {groups.map((x) => (
          <button key={x.key} className={`mem-g ${sel === x.key ? 'on' : ''}`} onClick={() => { setSel(x.key); setType('all'); }}>
            <Clip text={x.cwd ? tildify(x.cwd, o.home) : x.label ?? 'All projects'} />
            <span className="faint small">{x.notes.length ? `${x.notes.length} notes` : ''}{x.notes.length && x.instructions.length ? ' · ' : ''}{x.instructions.length ? 'CLAUDE.md' : ''}</span>
          </button>
        ))}
      </nav>
      {g && (
        <section className="mem-main">
          <header className="mem-head">
            <div>
              <p className="eyebrow">{g.cwd ? 'Folder' : 'Everywhere'}{g.guessed ? ' · name guessed from Claude\'s folder encoding' : ''}</p>
              <h1>{g.cwd ? tildify(g.cwd, o.home) : 'Instructions for all projects'}</h1>
            </div>
            {g.notes.length > 3 && <input className="field small" placeholder="Filter notes" value={q} onChange={(e) => setQ(e.target.value)} />}
          </header>

          {g.instructions.length > 0 && (
            <div className="mem-block">
              <h3 className="arch-h">Instructions Claude loads every session</h3>
              {g.instructions.map((f) => <FileCard key={f.id} f={f} open />)}
            </div>
          )}
          {g.notes.length > 0 && (
            <div className="mem-block">
              <h3 className="arch-h">Saved memories</h3>
              {types.length > 1 && (
                <div className="capsel">
                  {['all', ...types].map((t) => <button key={t} className={type === t ? 'on' : ''} onClick={() => setType(t)}>{t === 'all' ? 'All' : TYPE_LABEL[t] ?? t}</button>)}
                </div>
              )}
              {notes.map((f) => <FileCard key={f.id} f={f} />)}
              {notes.length === 0 && <p className="dim">No notes match.</p>}
              {g.index && <FileCard f={g.index} title="MEMORY.md, the index Claude reads first" />}
            </div>
          )}
          <p className="small faint">Read-only. Ask Claude to remember or forget something, or edit the files directly.</p>
        </section>
      )}
    </div>
  );
}

function FileCard({ f, open: initial = false, title }: { f: MemFile; open?: boolean; title?: string }) {
  const o = useOrbit();
  const [open, setOpen] = useState(initial);
  const [body, setBody] = useState<string | null>(null);
  useEffect(() => { if (open && body == null) api.memoryFile(f.id).then((r) => setBody(r.body)).catch((e) => setBody(`_${(e as Error).message}_`)); }, [open, f.id]);
  return (
    <article className={`memcard ${open ? 'open' : ''}`}>
      <button className="memcard-h" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className="chev" aria-hidden>{open ? '▾' : '▸'}</span>
        <span className="memcard-t">
          <b>{title ?? f.name ?? f.file}</b>
          {f.description && <span className="dim">{f.description}</span>}
        </span>
        {f.type && <span className={`memtype t-${f.type}`}>{TYPE_LABEL[f.type] ?? f.type}</span>}
        <span className="faint small">{ago(f.mtime)}</span>
      </button>
      {open && (
        <div className="memcard-b">
          {body == null ? <div className="spinner" /> : <div className="md" dangerouslySetInnerHTML={{ __html: md(body) }} />}
          <div className="row-actions">
            <button className="small ghost mono" onClick={() => navigator.clipboard?.writeText(f.path).then(() => o.flash('Path copied.'))} title={`Copy ${tildify(f.path, o.home)}`}>{f.kind === 'instructions' ? tildify(f.path, o.home) : `memory/${f.file}`}</button>
            <button className="small ghost" onClick={() => api.revealMemory(f.id).catch((e) => o.flash(e.message))}>Show in folder</button>
          </div>
        </div>
      )}
    </article>
  );
}
