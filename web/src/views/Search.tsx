import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type HitKind, type SearchGroup, type SearchResult, type Session, type Tool } from '../api';
import { useOrbit } from '../ctx';
import { Dot, OriginTag, SessionTip } from '../components/bits';
import { Clip } from '../components/Clip';
import { InfoTip } from '../components/InfoTip';
import { Highlight } from '../components/Highlight';
import { ago, tildify, when } from '../util';

type Scope = 'all' | 'prompt' | 'reply' | 'notes';
type Range = 0 | 7 | 30 | 90;

const SCOPES: { id: Scope; label: string; kinds: HitKind[] }[] = [
  { id: 'all', label: 'Everything', kinds: [] },
  { id: 'prompt', label: 'Your prompts', kinds: ['title', 'prompt'] },
  { id: 'reply', label: "Claude's replies", kinds: ['reply'] },
  { id: 'notes', label: 'Handoffs & plans', kinds: ['handoff', 'plan'] },
];
const RANGES: { id: Range; label: string }[] = [
  { id: 0, label: 'Any time' }, { id: 90, label: '90 days' }, { id: 30, label: '30 days' }, { id: 7, label: '7 days' },
];
const KIND_LABEL: Record<HitKind, string> = { title: 'Title', summary: 'Summary', prompt: 'You', reply: 'Claude', handoff: 'Handoff', plan: 'Plan' };
const DAY = 86400000;
const TOOL_LABEL: Record<Tool, string> = { claude: 'Claude Code', codex: 'Codex', chatgpt: 'ChatGPT' };
/** Who wrote the reply, by tool: Claude Code sessions say Claude. */
const REPLY_BY: Record<Tool, string> = { claude: 'Claude', codex: 'Codex', chatgpt: 'ChatGPT' };
const toolOf = (s: { origin: string }): Tool => (s.origin === 'codex' || s.origin === 'chatgpt' ? s.origin : 'claude');

/** Full-text search over every prompt, Claude reply, handoff note and plan. */
export function Search() {
  const o = useOrbit();
  const [q, setQ] = useState(o.searchQuery);
  const [scope, setScope] = useState<Scope>('all');
  const [range, setRange] = useState<Range>(0);
  const [cwd, setCwd] = useState('');
  const [tool, setTool] = useState<Tool | ''>('');
  const [res, setRes] = useState<SearchResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const seq = useRef(0);

  useEffect(() => { input.current?.focus(); }, []);
  // A query handed over from ⌘K replaces what was here.
  useEffect(() => { setQ(o.searchQuery); }, [o.searchQuery]);

  useEffect(() => {
    const n = ++seq.current;
    setBusy(true);
    const t = window.setTimeout(() => {
      api.search({
        q, kinds: SCOPES.find((s) => s.id === scope)!.kinds, cwd: cwd || null,
        since: range ? Date.now() - range * DAY : 0, tool: tool || null,
      })
        .then((r) => { if (n === seq.current) { setRes(r); setErr(null); setSel(0); } })
        .catch((e) => n === seq.current && setErr(e.message))
        .finally(() => n === seq.current && setBusy(false));
    }, q ? 140 : 0);
    return () => window.clearTimeout(t);
  }, [q, scope, range, cwd, tool]);

  useEffect(() => { list.current?.querySelector<HTMLElement>(`[data-i="${sel}"]`)?.scrollIntoView({ block: 'nearest' }); }, [sel]);

  const byKey = useMemo(() => new Map(o.data.sessions.map((s) => [s.key, s])), [o.data.sessions]);
  const notes = useMemo(() => new Map((o.handoffs?.items ?? []).map((h) => [h.id, h])), [o.handoffs]);
  const folders = useMemo(() => o.data.projects.filter((p) => p.cwd), [o.data.projects]);
  const groups = res?.groups ?? [];
  // The tool filter only appears once sessions from another tool are in Orbit.
  const tools = useMemo(() => {
    const seen = new Set(o.data.sessions.map(toolOf));
    return (['claude', 'codex', 'chatgpt'] as Tool[]).filter((t) => seen.has(t));
  }, [o.data.sessions]);
  const filtered = scope !== 'all' || range !== 0 || !!cwd || !!tool;
  const replyLabel = tool ? `${REPLY_BY[tool]}'s replies` : tools.length > 1 ? 'Replies' : "Claude's replies";

  const open = (g: SearchGroup) => {
    o.setSearchQuery(q);
    if (g.type === 'session') { const s = g.key && byKey.get(g.key); if (s) o.openSession(s, q); }
    else if (g.hid) o.openHandoff(g.hid);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel((x) => Math.min(groups.length - 1, x + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((x) => Math.max(0, x - 1)); }
    else if (e.key === 'Enter' && groups[sel]) { e.preventDefault(); open(groups[sel]); }
    else if (e.key === 'Escape') { setQ(''); }
  };

  return (
    <div className="search">
      <div className="search-inner">
        <div className="sq">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey}
            placeholder="Search everything you and Claude wrote" aria-label="Search" spellCheck={false} />
          {busy && q && <span className="spinner" aria-label="Searching" />}
          {q && <button className="ghost small" onClick={() => { setQ(''); input.current?.focus(); }}>Clear</button>}
        </div>

        <div className="sfilters">
          <div className="seg" role="radiogroup" aria-label="What to search">
            {SCOPES.map((s) => <button key={s.id} role="radio" aria-checked={scope === s.id} className={scope === s.id ? 'on' : ''} onClick={() => setScope(s.id)}>{s.id === 'reply' ? replyLabel : s.label}</button>)}
          </div>
          <select className="field small" value={cwd} onChange={(e) => setCwd(e.target.value)} aria-label="Folder">
            <option value="">All folders</option>
            {folders.map((p) => <option key={p.cwd!} value={p.cwd!}>{p.name}</option>)}
          </select>
          {tools.length > 1 && (
            <select className="field small" value={tool} onChange={(e) => setTool(e.target.value as Tool | '')} aria-label="Tool">
              <option value="">All tools</option>
              {tools.map((t) => <option key={t} value={t}>{TOOL_LABEL[t]}</option>)}
            </select>
          )}
          <div className="seg" role="radiogroup" aria-label="When">
            {RANGES.map((r) => <button key={r.id} role="radio" aria-checked={range === r.id} className={range === r.id ? 'on' : ''} onClick={() => setRange(r.id)}>{r.label}</button>)}
          </div>
        </div>

        {err && <p className="error">{err}</p>}

        {!q.trim() && res && <Intro res={res} onTry={setQ} />}

        {q.trim() && res && (
          <p className="sstat">
            {res.total
              ? <><b>{res.total}</b> {res.total === 1 ? 'place' : 'places'} · {res.matches} {res.matches === 1 ? 'match' : 'matches'} · {res.ms} ms{res.total > groups.length ? ` · showing best ${groups.length}` : ''}</>
              : <>Nothing matches “{q.trim()}”{filtered ? ' with these filters' : ''}.</>}
            {res.indexing && <span className="faint"> · updating index…</span>}
            {!res.total && filtered && <button className="link" onClick={() => { setScope('all'); setRange(0); setCwd(''); setTool(''); }}>Search everything instead</button>}
          </p>
        )}

        <ol className="sres" ref={list}>
          {groups.map((g, i) => (
            <Result key={g.key ?? g.hid} g={g} i={i} on={i === sel} terms={res?.terms ?? []}
              s={g.key ? byKey.get(g.key) : undefined} note={g.hid ? notes.get(g.hid) : undefined}
              onOpen={() => open(g)} onHover={() => setSel(i)} />
          ))}
        </ol>
      </div>
    </div>
  );
}

function Result({ g, i, on, terms, s, note, onOpen, onHover }: {
  g: SearchGroup; i: number; on: boolean; terms: string[]; s?: Session;
  note?: { title: string; name: string; path: string; kind: string }; onOpen: () => void; onHover: () => void;
}) {
  const o = useOrbit();
  const title = s ? s.displayTitle : note ? note.title : 'Unknown';
  // The title is already the heading; only list it as a hit when nothing else matched.
  const hits = g.hits.length > 1 ? g.hits.filter((h) => h.kind !== 'title') : g.hits;
  // Codex's own project folders are hidden paths with codes in them: show the name Codex gives them.
  const codexName = g.cwd && /[\\/]\.codex[\\/]/.test(g.cwd) ? o.data.projects.find((p) => p.cwd === g.cwd)?.name : null;
  const folder = codexName ?? (g.cwd ? tildify(g.cwd, o.home).split(/[\\/]/).filter(Boolean).slice(-2).join('/') : s?.origin === 'chatgpt' ? 'Imported' : 'No folder');
  return (
    <li data-i={i} className={`sr ${on ? 'on' : ''}`} onMouseMove={() => !on && onHover()}>
      <div className="sr-head" onClick={onOpen} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onOpen()}>
        {s ? <Dot s={s} /> : <span className="sr-ico" aria-hidden>{note?.kind === 'plan' ? '◇' : '⇄'}</span>}
        <Clip className="sr-title" text={title} />
        <span className="sr-folder mono" title={g.cwd ?? ''}>{folder}</span>
        {s && <OriginTag o={s.origin} machine={s.machine} />}
        <span className="sr-when" title={when(g.lastTs)}>{ago(g.lastTs)}</span>
        {s?.resumable && o.canTerm && <button className="ghost small sr-resume" onClick={(e) => { e.stopPropagation(); o.resume(s); }}>Resume</button>}
        <span className="sr-count" title={`${g.count} ${g.count === 1 ? 'match' : 'matches'}`}>{g.count}</span>
        {s && <span onClick={(e) => e.stopPropagation()}><InfoTip onOpen={onOpen}><SessionTip s={s} /></InfoTip></span>}
      </div>
      <ul className="sr-hits" onClick={onOpen}>
        {hits.map((h, n) => (
          <li key={n} className={`hit k-${h.kind}`}>
            <span className="hit-who">{h.kind === 'reply' && s ? REPLY_BY[toolOf(s)] : KIND_LABEL[h.kind]}</span>
            <span className="hit-txt"><Highlight text={h.text} terms={terms} /></span>
            {h.ts > 0 && <time className="hit-ts">{ago(h.ts)}</time>}
          </li>
        ))}
        {g.count > g.hits.length && <li className="hit more">+{g.count - g.hits.length} more {s ? 'in this session' : 'in this note'}</li>}
      </ul>
    </li>
  );
}

function Intro({ res, onTry }: { res: SearchResult; onTry: (q: string) => void }) {
  return (
    <div className="sintro">
      <p className="sintro-lead">
        {res.indexing && !res.docs ? 'Building the search index…'
          : <>Searching <b>{res.docs.toLocaleString()}</b> prompts, replies and notes ({(res.chars / 1e6).toFixed(1)} MB of text). Tool output is left out so results stay readable.</>}
      </p>
      <dl className="sintro-tips">
        <dt><button className="link mono" onClick={() => onTry('"session handoff"')}>"session handoff"</button></dt><dd>Exact phrase</dd>
        <dt><button className="link mono" onClick={() => onTry('deploy -staging')}>deploy -staging</button></dt><dd>All words, without “staging”</dd>
        <dt><kbd>↑</kbd> <kbd>↓</kbd> <kbd>↵</kbd></dt><dd>Move and open. The session opens filtered to the matches.</dd>
        <dt><kbd>/</kbd></dt><dd>Jump here from anywhere</dd>
      </dl>
    </div>
  );
}
