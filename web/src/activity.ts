import type { TEvent } from './api';

/* What a live session is doing now, in plain words, from the tail of its conversation. */

const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
/** One string field from a tool's JSON input (may be truncated, so no JSON.parse). */
export const field = (input: string | undefined, k: string) =>
  input?.match(new RegExp(`"${k}":\\s*"((?:[^"\\\\]|\\\\.)*)"`))?.[1]?.replace(/\\n/g, ' ').replace(/\\"/g, '"');

/** The command a person would recognise: drop leading VAR=value settings and `cd somewhere &&`, keep the first step. */
export function plainCommand(c: string) {
  let x = c.trim();
  for (let i = 0; i < 4; i++) {
    const before = x;
    x = x.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+)+/, '').replace(/^cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/, '').trim();
    if (x === before) break;
  }
  // An inline script (python3 - <<'EOF' …, node -e "…") reads as code: name the program instead.
  const inline = x.match(/^(\S+)\s+(?:-\s*)?(?:<<-?\s*['"]?\w+|-[ec]\s)/);
  if (inline) return `a ${inline[1].split('/').pop()} script`;
  const first = x.split(/\s*(?:&&|\|\||;|\|)\s*/)[0] || x;
  // Output plumbing (2>&1, > file, 2>/dev/null) is noise to a reader.
  return first.replace(/\s+\d?>>?\s*&?\S+/g, '').replace(/\s+/g, ' ').trim();
}

export function toolPhrase(e: TEvent) {
  const n = e.name ?? '';
  if (n === 'Bash') { const c = field(e.input, 'command'); return c ? `Running ${cut(plainCommand(c), 60)}` : 'Running a command'; }
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(n)) { const f = field(e.input, 'file_path') ?? field(e.input, 'notebook_path'); return f ? `Editing ${base(f)}` : 'Editing files'; }
  if (n === 'Read') { const f = field(e.input, 'file_path'); return f ? `Reading ${base(f)}` : 'Reading files'; }
  if (n === 'Grep' || n === 'Glob') { const q = field(e.input, 'pattern'); return q ? `Searching for ${cut(q, 40)}` : 'Searching the code'; }
  if (n === 'Task' || n === 'Agent') return 'Running a subagent';
  if (/^Web/.test(n)) return 'Looking things up on the web';
  if (n === 'TodoWrite') return 'Updating its plan';
  return n ? `Using ${n.replace(/^mcp__/, '').replace(/__/g, ' ')}` : 'Working';
}

export function activity(events: TEvent[] | null | undefined): string | null {
  if (!events?.length) return null;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.kind === 'tool_use') return toolPhrase(e);
    if (e.kind === 'tool_result') continue;
    if (e.kind === 'assistant') return 'Writing a reply';
    if (e.kind === 'user') return 'Reading your message';
  }
  return null;
}
