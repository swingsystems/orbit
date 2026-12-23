import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Handoff, Project, Session } from '../api';
import { ORIGIN_LABEL, ago, sessionMatches, status, tildify } from '../util';

type Item =
  | { kind: 'action'; id: 'board' | 'workspace' | 'timeline' | 'search' | 'handoffs' | 'toolkit' | 'agents' | 'memory' | 'shell' | 'archive' | 'machines' | 'kept' | 'privacy' | 'settings'; label: string; hint: string }
  | { kind: 'folder'; p: Project }
  | { kind: 'session'; s: Session }
  | { kind: 'handoff'; h: Handoff }
  | { kind: 'all'; n: number }
  | { kind: 'fulltext' };

const ACTIONS: Extract<Item, { kind: 'action' }>[] = [
  { kind: 'action', id: 'board', label: 'Go to Now', hint: 'G N' },
  { kind: 'action', id: 'workspace', label: 'Go to Projects', hint: 'G P' },
  { kind: 'action', id: 'search', label: 'Search history', hint: '/' },
  { kind: 'action', id: 'timeline', label: 'History: Timeline', hint: 'G T' },
  { kind: 'action', id: 'kept', label: 'History: Deleted sessions (kept by Orbit after Claude Code removed them)', hint: '' },
  { kind: 'action', id: 'handoffs', label: 'History: Handoffs & plans', hint: '' },
  { kind: 'action', id: 'agents', label: 'History: Background agents', hint: 'G A' },
  { kind: 'action', id: 'memory', label: 'History: Memory (CLAUDE.md and saved memories)', hint: 'G M' },
  { kind: 'action', id: 'toolkit', label: 'Settings: Plugins & MCP (plugins, skills, MCP servers, hooks, connectors)', hint: 'G K' },
  { kind: 'action', id: 'shell', label: 'New shell', hint: '' },
  { kind: 'action', id: 'machines', label: 'Settings: Remote machines (over ssh)', hint: '' },
  { kind: 'action', id: 'archive', label: 'Settings: Storage (archive and restore)', hint: '' },
  { kind: 'action', id: 'privacy', label: 'Settings: Privacy (don\'t send a project to AI, delete Orbit\'s copies)', hint: '' },
  { kind: 'action', id: 'settings', label: 'Go to Settings', hint: 'G ,' },
];
const TOP_SESSIONS = 8;

/**
 * Small on purpose: live sessions first, up to 5 folders, the 8 best session matches with the match highlighted,
 * and one "see all" row that hands the query to the Workspace tree.
 */
export function Palette({
  open, setOpen, sessions, projects, home, onSession, onProject, onAction, onSeeAll, handoffs, onHandoff, onFullText,
}: {
  open: boolean; setOpen: (v: boolean) => void; sessions: Session[]; projects: Project[]; home?: string;
  onSession: (s: Session) => void; onProject: (p: Project) => void;
  onAction: (a: 'board' | 'workspace' | 'timeline' | 'search' | 'handoffs' | 'toolkit' | 'agents' | 'memory' | 'shell' | 'archive' | 'machines' | 'kept' | 'privacy' | 'settings') => void; onSeeAll: (q: string) => void;
  handoffs: Handoff[]; onHandoff: (h: Handoff) => void; onFullText: (q: string) => void;
}) {
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => { if (open) { setQ(''); setI(0); } }, [open]);

  const { items, total } = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const words = needle.split(/\s+/).filter(Boolean);
    const out: Item[] = [];
    if (!needle) {
      sessions.filter((s) => s.live).forEach((s) => out.push({ kind: 'session', s }));
      sessions.filter((s) => !s.live && s.resumable).slice(0, 5).forEach((s) => out.push({ kind: 'session', s }));
      out.push(...ACTIONS);
      return { items: out, total: 0 };
    }
    out.push(...ACTIONS.filter((a) => a.label.toLowerCase().includes(needle)));
    projects
      .filter((p) => p.cwd && words.every((w) => `${p.name} ${p.cwd}`.toLowerCase().includes(w)))
      .slice(0, 5)
      .forEach((p) => out.push({ kind: 'folder', p }));
    handoffs
      .filter((h) => words.every((w) => `${h.title} ${h.name} ${h.project ?? ''}`.toLowerCase().includes(w)))
      .slice(0, 4)
      .forEach((h) => out.push({ kind: 'handoff', h }));
    const matches = sessions.filter((s) => sessionMatches(s, needle));
    // Title hits rank above body hits; live first; then recency (list is already recency-sorted).
    const score = (s: Session) => (s.live ? 4 : 0) + (words.every((w) => s.displayTitle.toLowerCase().includes(w)) ? 2 : 0) + (s.resumable ? 1 : 0);
    matches.slice().sort((a, b) => score(b) - score(a)).slice(0, TOP_SESSIONS).forEach((s) => out.push({ kind: 'session', s }));
    if (matches.length > TOP_SESSIONS) out.push({ kind: 'all', n: matches.length });
    out.push({ kind: 'fulltext' });
    return { items: out, total: matches.length };
  }, [q, sessions, projects, handoffs]);

  useEffect(() => { setI(0); }, [q]);
  useEffect(() => { listRef.current?.querySelector<HTMLElement>(`[data-i="${i}"]`)?.scrollIntoView({ block: 'nearest' }); }, [i]);

  if (!open) return null;

  const run = (it?: Item) => {
    if (!it) return;
    if (it.kind === 'action') onAction(it.id);
    else if (it.kind === 'folder') onProject(it.p);
    else if (it.kind === 'session') onSession(it.s);
    else if (it.kind === 'handoff') onHandoff(it.h);
    else if (it.kind === 'all') onSeeAll(q);
    else onFullText(q);
    setOpen(false);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setI((x) => Math.min(items.length - 1, x + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setI((x) => Math.max(0, x - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); run(items[i]); }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }
  };

  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const headOf = (it: Item, n: number): string | null => {
    const label = it.kind === 'action' ? 'Go' : it.kind === 'folder' ? 'Folders' : it.kind === 'handoff' ? 'Handoffs' : it.kind === 'all' || it.kind === 'fulltext' ? null
      : !q ? (it.s.live ? 'Live now' : 'Resume recent') : `Sessions · ${total}`;
    const prev = items[n - 1];
    const prevLabel = !prev ? '' : prev.kind === 'action' ? 'Go' : prev.kind === 'folder' ? 'Folders' : prev.kind === 'handoff' ? 'Handoffs' : prev.kind === 'all' || prev.kind === 'fulltext' ? null
      : !q ? (prev.s.live ? 'Live now' : 'Resume recent') : `Sessions · ${total}`;
    return label && label !== prevLabel ? label : null;
  };

  return (
    <div className="palette-veil" onMouseDown={() => setOpen(false)}>
      <div className="palette" role="dialog" aria-label="Jump anywhere" onMouseDown={(e) => e.stopPropagation()}>
        <input className="pal-input" autoFocus placeholder="Search sessions, folders, prompts…" value={q}
          onChange={(e) => setQ(e.target.value)} onKeyDown={onKey}
          role="combobox" aria-expanded aria-controls="pal-list" aria-activedescendant={`pal-${i}`} />
        <ul className="pal-list" id="pal-list" role="listbox" ref={listRef}>
          {items.length === 0 && <li className="pal-empty">Type to search.</li>}
          {items.map((it, n) => {
            const head = headOf(it, n);
            const key = it.kind === 'session' ? it.s.key : it.kind === 'folder' ? `f:${it.p.cwd}` : it.kind === 'action' ? `a:${it.id}` : it.kind === 'handoff' ? `h:${it.h.id}` : it.kind;
            return (
              <li key={key} role="presentation">
                {head && <div className="pal-head">{head}</div>}
                <div id={`pal-${n}`} data-i={n} role="option" aria-selected={n === i} className={`pal-item ${n === i ? 'on' : ''} k-${it.kind}`}
                  onMouseMove={() => n !== i && setI(n)} onClick={() => run(it)}>
                  {it.kind === 'action' && <><span>{it.label}</span>{it.hint && <kbd>{it.hint}</kbd>}</>}
                  {it.kind === 'folder' && <><span className="pal-main"><span className="pal-title">{hl(it.p.name, words)}</span></span><span className="pal-meta mono">{tildify(it.p.cwd, home)}</span></>}
                  {it.kind === 'session' && <>
                    <span className={`dot ${status(it.s)}`} />
                    <span className="pal-main">
                      <span className="pal-title">{hl(it.s.displayTitle, words)}</span>
                      <span className="pal-sub">{(it.s.cwd ?? 'no folder').split(/[\\/]/).filter(Boolean).pop()} · {ORIGIN_LABEL[it.s.origin]} · {ago(it.s.lastActiveAt)}</span>
                    </span>
                    {it.s.resumable && <span className="pal-badge">resumable</span>}
                  </>}
                  {it.kind === 'handoff' && <>
                    <span className="pal-ico">⇄</span>
                    <span className="pal-main">
                      <span className="pal-title">{hl(it.h.title, words)}</span>
                      <span className="pal-sub">{it.h.name} · {ago(it.h.mtime)}</span>
                    </span>
                    {it.h.latest && <span className="pal-badge">latest</span>}
                  </>}
                  {it.kind === 'all' && <span className="pal-all">See all {it.n} matching sessions in Workspace →</span>}
                  {it.kind === 'fulltext' && <span className="pal-all">Search inside every conversation and note for “{q.trim()}” →</span>}
                </div>
              </li>
            );
          })}
        </ul>
        <footer className="pal-foot"><kbd>↑</kbd><kbd>↓</kbd> move <kbd>↵</kbd> open <kbd>esc</kbd> close</footer>
      </div>
    </div>
  );
}

function hl(text: string, words: string[]): ReactNode {
  const t = text.length > 110 ? text.slice(0, 110) + '…' : text;
  if (!words.length) return t;
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'ig');
  return t.split(re).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : <Fragment key={i}>{part}</Fragment>));
}
