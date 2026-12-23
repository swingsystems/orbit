import type { Origin, Session } from './api';

export function ago(ts: number): string {
  if (!ts) return '—';
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function when(ts: number): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function duration(a: number, b: number): string {
  if (!a || !b || b < a) return '—';
  const m = Math.round((b - a) / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h ${m % 60}m` : `${Math.round(h / 24)}d`;
}

export const usd = (n: number | null | undefined) => (n == null ? '—' : n < 0.01 && n > 0 ? '<$0.01' : `$${n.toFixed(2)}`);

export function compact(n: number | null | undefined): string {
  if (n == null) return '—';
  if (n >= 1e9) return (n / 1e9).toFixed(1) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k';
  return String(n);
}

export const ORIGIN_LABEL: Record<Origin, string> = { cli: 'Terminal', ide: 'IDE', desktop: 'Desktop', sdk: 'SDK', cloud: 'Cloud', codex: 'Codex', chatgpt: 'ChatGPT' };
/** Sessions from other tools: read-only in Orbit. */
export const otherTool = (s: { origin: Origin }) => s.origin === 'codex' || s.origin === 'chatgpt';

export function tildify(p: string | null, home?: string): string {
  if (!p) return 'Unknown folder';
  if (home && p.startsWith(home)) return '~' + p.slice(home.length);
  return p;
}

/** Guess home from paths, so we can show ~ without asking the server. */
export function guessHome(paths: (string | null)[]): string | undefined {
  for (const p of paths) {
    const m = p && p.match(/^(\/Users\/[^/]+|\/home\/[^/]+|[A-Z]:\\Users\\[^\\]+)/);
    if (m) return m[1];
  }
}

export type Status = 'busy' | 'idle' | 'ended';
export function status(s: Session): Status {
  if (!s.live) return 'ended';
  return s.live.status === 'busy' ? 'busy' : 'idle';
}

/** Same rules as the server: "quoted phrases" stay together, -word excludes. Lowercased. */
export function parseQuery(q: string): { all: string[]; not: string[] } {
  const all: string[] = [], not: string[] = [];
  for (const m of q.matchAll(/(-?)"([^"]+)"|(-?)(\S+)/g)) {
    const neg = m[1] || m[3];
    const t = (m[2] ?? m[4]).toLowerCase().trim();
    if (!t || (neg && t === '-')) continue;
    (neg ? not : all).push(t);
  }
  return { all, not };
}
export function textMatches(text: string, q: { all: string[]; not: string[] }): boolean {
  const lc = text.toLowerCase();
  return q.all.every((t) => lc.includes(t)) && !q.not.some((t) => lc.includes(t));
}

export function sessionMatches(s: Session, q: string): boolean {
  if (!q) return true;
  const hay = `${s.displayTitle} ${s.firstPrompt ?? ''} ${s.lastPrompt ?? ''} ${s.cwd ?? ''} ${s.id} ${s.gitBranch ?? ''} ${s.model ?? ''}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}

/** A project's avatar: initials on a colour derived from its name (stable across sessions). */
const AV = ['#5eead4', '#fbbf24', '#a5b4fc', '#f9a8d4', '#86efac', '#fdba74', '#93c5fd'];
export const avatarColor = (n: string) => AV[[...n].reduce((a, c) => a + c.charCodeAt(0), 0) % AV.length];
export const initials = (n: string) => (n.match(/[A-Za-z0-9]+/g) ?? ['?']).slice(-2).map((w) => w[0]).join('').toLowerCase().slice(0, 2);
