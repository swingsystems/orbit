export type Origin = 'cli' | 'ide' | 'desktop' | 'sdk' | 'cloud';

export interface Live { pid: number; cwd: string | null; name: string | null; status: string; startedAt: number; updatedAt: number }
export interface Tokens { input: number; output: number; cacheRead: number; cacheWrite: number }

export interface Session {
  key: string; id: string; origin: Origin;
  cwd: string | null; cwdConfidence: 'high' | 'low'; cwdExists: boolean;
  title: string | null; aiTitle: string | null; agentName: string | null; displayTitle: string;
  firstPrompt: string | null; lastPrompt: string | null; prompts: number; userTurns: number;
  startedAt: number; lastActiveAt: number;
  model: string | null; gitBranch: string | null; version: string | null;
  tokens: Tokens | null; costUSD: number | null; linesAdded: number | null; linesRemoved: number | null;
  transcript: boolean; transcriptBytes: number; inHistory: boolean; resumable: boolean;
  live: Live | null; desktop: { archived: boolean; folders: string[]; outputsDir: string | null } | null;
  filesTouchedCount?: number;
  activeHours?: number[];
}

export interface Project {
  cwd: string | null; name: string; exists: boolean; sessions: number; live: number;
  lastActiveAt: number; costUSD: number; origins: Record<string, number>; activity: number[];
}

export interface Account {
  kind: 'claude' | 'apikey'; name: string | null; email: string | null; org?: string | null; plan: string | null;
  role?: string | null; billing?: string | null; extraUsage?: boolean; subscribedAt?: string | null;
  renewsAt?: number | null; trialEndsAt?: string | null;
}
export type McpState = 'connected' | 'auth' | 'pending' | 'failed' | 'unknown';
export interface TkSkill { name: string; description: string; source: 'user' | 'claude.ai' | 'plugin' | 'project'; plugin?: string; project?: string }
export interface TkServer { name: string; scope: 'user' | 'local' | 'project' | 'plugin' | 'detected'; transport: string; target: string | null; plugin?: string; project?: string }
export interface TkHook { event: string; matcher: string | null; run: string; source: 'user' | 'plugin' | 'project'; plugin?: string; project?: string }
export interface TkPlugin {
  id: string; name: string; marketplace: string | null; version: string | null; scope: string; enabled: boolean;
  installedAt: string | null; updatedAt: string | null; description: string; author: string | null;
  counts: { skills: number; commands: number; agents: number; hooks: number; mcp: number };
}
export interface Toolkit {
  plugins: TkPlugin[]; skills: TkSkill[]; mcp: TkServer[]; hooks: TkHook[]; connectors: { name: string; id: string }[]; projects: string[];
  status: { items: Record<string, McpState>; checkedAt: number; running: boolean; error: string | null };
}
export interface IndexData {
  sessions: Session[]; projects: Project[]; generatedAt: number;
  sources: { claudeDirs: string[]; desktop: string | null; counts: Record<string, unknown> };
  terminal: { available: boolean; error: string | null; claude: boolean };
  retention: { days: number; explicit: boolean; file: string };
  compat?: { testedUpTo: string; newest: string | null; ok: boolean; notes: string[] };
  demo?: boolean;
  headlines?: Record<string, string>;
  account?: Account | null;
  home?: string;
}

export interface TEvent { kind: 'user' | 'assistant' | 'tool_use' | 'tool_result'; ts: number; text?: string; name?: string; input?: string; error?: boolean }
export interface SessionDetail extends Session {
  transcriptPath: string | null; events: TEvent[] | null; summary: Summary | null; filesTouched: string[]; promptLog: { ts: number; text: string }[] | null;
}
export interface Handoff {
  id: string; path: string; name: string; dir: string; kind: 'handoff' | 'plan';
  title: string; excerpt: string; size: number; mtime: number; dateHint: string | null;
  project: string | null; sessionKey: string | null; sessionsSince: number; latest: boolean;
}
export interface HandoffState {
  configured: boolean; roots: string[]; candidates: string[]; items: Handoff[];
  scannedAt: number; scanMs: number; truncated: boolean;
}
export type HitKind = 'title' | 'summary' | 'prompt' | 'reply' | 'handoff' | 'plan';
export interface Summary {
  headline: string; summary: string; done: string[]; decisions: string[]; open: string[];
  model: string; at: number; costUSD: number; partial: boolean; stale: boolean;
}
export type SumModel = 'haiku' | 'sonnet';
export interface SummaryStatus {
  enabled: boolean; model: SumModel; available: boolean; queued: number; pending: string[]; running: string[];
  batch: { total: number; done: number; failed: number; costUSD: number }; errors: Record<string, string>;
  count: number; missing?: number; estTokens?: number;
}
export interface SearchGroup {
  type: 'session' | 'note'; key: string | null; hid: string | null; cwd: string | null;
  count: number; score: number; lastTs: number; hits: { kind: HitKind; ts: number; text: string }[];
}
export interface SearchResult { groups: SearchGroup[]; total: number; matches: number; terms: string[]; ms: number; docs: number; chars: number; indexing: boolean }
export interface TermInfo { id: string; title: string; cwd: string; exited: boolean; createdAt: number }

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: body !== undefined ? { 'content-type': 'application/json', 'x-orbit': '1' } : method === 'GET' ? {} : { 'x-orbit': '1' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || `${res.status} ${res.statusText}`);
  return data as T;
}

export const api = {
  index: () => req<IndexData>('GET', '/api/index'),
  session: (key: string) => req<SessionDetail>('GET', `/api/session?key=${encodeURIComponent(key)}`),
  terminals: () => req<TermInfo[]>('GET', '/api/terminals'),
  openTerminal: (b: { mode: 'resume' | 'new' | 'shell' | 'handoff'; key?: string; cwd?: string | null; prompt?: string; id?: string }) => req<TermInfo>('POST', '/api/terminals', b),
  closeTerminal: (id: string) => req('DELETE', `/api/terminals/${id}`),
  reveal: (path: string) => req('POST', '/api/reveal', { path }),
  revealHandoff: (id: string) => req('POST', '/api/reveal', { handoff: id }),
  handoffs: () => req<HandoffState>('GET', '/api/handoffs'),
  handoff: (id: string) => req<Handoff & { content: string }>('GET', `/api/handoff?id=${encodeURIComponent(id)}`),
  setHandoffRoots: (roots: string[]) => req<HandoffState>('POST', '/api/handoffs/roots', { roots }),
  rescanHandoffs: () => req<HandoffState>('POST', '/api/handoffs/rescan', {}),
  search: (p: { q: string; kinds?: HitKind[]; cwd?: string | null; since?: number }) => {
    const u = new URLSearchParams({ q: p.q });
    if (p.kinds?.length) u.set('kinds', p.kinds.join(','));
    if (p.cwd) u.set('cwd', p.cwd);
    if (p.since) u.set('since', String(p.since));
    return req<SearchResult>('GET', `/api/search?${u}`);
  },
  summaries: () => req<SummaryStatus>('GET', '/api/summaries'),
  summarySettings: (b: { enabled?: boolean; model?: SumModel }) => req<{ enabled: boolean; model: SumModel }>('POST', '/api/summaries/settings', b),
  summarize: (b: { keys?: string[]; all?: boolean }) => req<SummaryStatus & { added: number }>('POST', '/api/summaries/run', b),
  cancelSummaries: () => req<SummaryStatus>('POST', '/api/summaries/cancel', {}),
  toolkit: () => req<Toolkit>('GET', '/api/toolkit'),
  checkToolkit: () => req<Toolkit['status']>('POST', '/api/toolkit/check', {}),
  setRetention: (days: number) => req<IndexData['retention'] & { backup: string }>('POST', '/api/retention', { days }),
};
