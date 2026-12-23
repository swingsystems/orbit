export type Origin = 'cli' | 'ide' | 'desktop' | 'sdk' | 'cloud' | 'codex' | 'chatgpt';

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
  archive?: { state: 'copy' | 'only'; at: number; bytes: number; gzBytes: number; files: number } | null;
  machine?: string; remoteCwd?: string | null;
  provider?: ProviderId; capabilities?: Capabilities;
  codex?: { archived: boolean; app: string | null } | null;
}
export type ProviderId = 'claude-code' | 'claude-desktop' | 'remote' | 'codex' | 'chatgpt';
export interface Machine {
  name: string; host: string; command: string; checking: boolean; ok: boolean | null; error: string | null; at: number; sessions: number;
  machine: { hostname: string; platform: string; version: string } | null;
}
export type JobState = 'working' | 'blocked' | 'done' | 'failed' | 'stopped' | string;
export interface Job {
  id: string; name: string | null; intent: string | null; state: JobState; live: JobState | null; detail: string | null; needs: string | null;
  suggestedReply: string | null; tokens: number | null; sessionId: string | null; sessionKey: string | null; cwd: string | null;
  createdAt: number; updatedAt: number; backend: string | null; version: string | null; tasks: number;
  timeline?: { at: number; state: string | null; detail: string | null; text: string | null }[];
}
export interface MemFile {
  id: string; path: string; file: string; size: number; mtime: number; name: string | null; description: string | null; type: string | null;
  kind: 'memory' | 'index' | 'instructions'; scope?: 'global' | 'project'; cwd?: string | null;
}
export interface MemGroup { key: string; cwd: string | null; label?: string; guessed?: boolean; instructions: MemFile[]; notes: MemFile[]; index: MemFile | null }
export interface CloudItem { action: 'new' | 'attach' | 'teleport'; ref: string | null; title: string | null; cwd: string | null; at: number }
export interface ArchiveStatus {
  enabled: boolean; capMB: number; dir: string; running: boolean;
  last: { at: number; copied: number; failed: number; ms: number; error: string | null; pruned: number };
  sessions: number; onlyHere: number; files: number; bytes: number; originalBytes: number; prunedBefore: number;
}

export interface Project {
  cwd: string | null; name: string; exists: boolean; sessions: number; live: number;
  lastActiveAt: number; costUSD: number; origins: Record<string, number>; activity: number[];
  machine?: string;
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
  version?: string | null;
  archive?: ArchiveStatus;
  machines?: Machine[];
}

export interface TEvent { seq: number; uuid?: string | null; kind: 'user' | 'assistant' | 'tool_use' | 'tool_result'; ts: number; text?: string; name?: string; input?: string; error?: boolean }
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
/** Which tool a session came from. */
export type Tool = 'claude' | 'codex' | 'chatgpt';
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
export type OutcomeLabel = 'verified' | 'reported' | 'needs-review' | 'accepted';
export interface Source { seq: number; uuid: string | null; ts: number; kind: 'user' | 'assistant'; score: number; excerpt: string }
export interface Check { seq: number; cmd: string; ok: boolean; exit: number; kinds: string[]; masked: boolean; ts: number }
export interface Outcome { id: string; text: string; label: OutcomeLabel; auto: OutcomeLabel; why: string; evidence: { seq: number; cmd: string; ok: boolean; exit: number } | null; markedAt: number | null; source: Source | null }
export interface Evidence { outcomes: Outcome[]; decisions: { text: string; source: Source | null }[]; checks: Check[]; writes: number; outline: { seq: number; ts: number; text: string }[]; stale?: boolean; excluded?: boolean }
export interface Decision { id: string; text: string; sources: (Source & { key: string; title: string })[]; firstAt: number; lastAt: number; state: 'proposed' | 'accepted' | 'superseded' | 'corrected'; correction: string | null; supersededBy: string | null; markedAt: number | null }
export interface DiffLine { t: ' ' | '-' | '+'; a?: number; b?: number; s: string }
export interface Compare { path: string; from: { label: string; at: number; text?: string; error?: string }; to: { label: string; at: number | null; text?: string; error?: string }; diff: { tooBig: boolean; hunks: { lines: DiffLine[] }[]; added: number; removed: number } | null; accepted: { version: number | 'now'; at: number } | null }
export interface Overlap { file: string; cwd: string | null; live: number; sessions: { key: string; title: string; live: boolean; lastActiveAt: number }[] }
export interface Objective { id: string; name: string; sessions: string[]; why?: { files: string[]; words: string[] }; lastAt?: number; at?: number }
export interface FileVersion { path: string; version: number; backup: string; at: number; messageId: string | null; available: boolean }
export interface ContinueOption { id: 'running' | 'resume' | 'note' | 'new'; available: boolean; label: string; evidence: string[]; unavailable?: string | null; sessionKey?: string; noteId?: string; title?: string }
export interface ProjectDetail {
  project: Project; sessions: Session[]; summaries: Record<string, Summary>; notes: Handoff[];
  memory: { instructions: MemFile[]; notes: MemFile[]; index: MemFile | null } | null;
  usage: { week: number; fiveHour: number; cacheReads: number; byModel: { model: string; tokens: number; share: number }[]; codexWeek?: number };
  outputs: { path: string; rel: string; name: string; inside: boolean; lastAt: number; sessions: string[] }[];
  continuation: { recommended: ContinueOption['id']; why: string; options: ContinueOption[]; brief: string; portable?: string; excluded?: boolean };
  excluded?: boolean;
}
export interface ProjectHit { cwd: string; sessions: number; notes: number; lastTs: number; best: { kind: string; key: string | null; text: string } }
export interface Thresholds { fiveHour: number | null; week: number | null }
export interface UsageReport {
  unit: 'tokens'; note: string;
  fiveHour: { tokens: number; cacheReads: number; busiestThisWeek: number; bySession: { key: string; title: string; tokens: number; share: number }[] };
  week: { tokens: number; cacheReads: number; byProject: { cwd: string | null; name: string; tokens: number; share: number }[]; byModel: { model: string; tokens: number; share: number }[] };
  hourly: number[]; thresholds: Thresholds; over: { fiveHour: boolean; week: boolean };
  otherTools?: { provider: ProviderId; label: string; weekTokens: number; note: string }[];
}
export interface Capabilities { resume: boolean; reply: 'orbit-terminal' | 'none'; live: boolean; conversation: boolean; versions: boolean; usage: 'tokens' | 'none'; summarize?: 'auto' | 'on-request'; projectFolder?: boolean }
export interface Sources {
  codex: { found: boolean; enabled: boolean; sessions: number; helpers: number; unreadable: number; zstd: boolean };
  chatgpt: { conversations: number; importedAt: number | null };
  providers: { id: ProviderId; label: string; note?: string; capabilities: Capabilities }[];
}
export interface ImportResult { added: number; updated: number; skippedEmpty: number; total: number; sources: Sources }
export interface TermInfo { id: string; title: string; cwd: string; exited: boolean; createdAt: number; pid?: number | null }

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
  usage: () => req<UsageReport>('GET', '/api/v2/usage'),
  sources: () => req<Sources>('GET', '/api/v2/sources'),
  setSources: (b: { codex: boolean }) => req<Sources>('POST', '/api/v2/sources', b),
  removeChatGPT: () => req<{ removed: number; sources: Sources }>('POST', '/api/v2/import/chatgpt/remove', { confirm: true }),
  importChatGPT: async (file: File): Promise<ImportResult> => {
    // Raw bytes: the export can be large, and the server reads zip or JSON itself.
    const res = await fetch('/api/v2/import/chatgpt', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/octet-stream', 'x-orbit': '1' }, body: file });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data as { error?: string }).error || (res.status === 413 ? 'That file is over 512 MB. Unzip the export and choose conversations.json instead.' : `${res.status} ${res.statusText}`));
    return data as ImportResult;
  },
  project: (cwd: string) => req<ProjectDetail>('GET', `/api/v2/project?cwd=${encodeURIComponent(cwd)}`),
  versions: (key: string) => req<{ versions: FileVersion[] }>('GET', `/api/v2/session/versions?key=${encodeURIComponent(key)}`),
  prefs: () => req<{ usageThresholds: Thresholds }>('GET', '/api/v2/prefs'),
  setPrefs: (b: { usageThresholds: Thresholds }) => req<{ usageThresholds: Thresholds }>('POST', '/api/v2/prefs', b),
  reviews: () => req<{ since: number; acks: Record<string, number> }>('GET', '/api/v2/reviews'),
  markSeen: (b: { keys: string[] } | { all: true }) => req<{ ok: boolean }>('POST', '/api/v2/reviews', b),
  replyTerm: (id: string, b: { text: string } | { key: string }) => req<{ ok: boolean }>('POST', `/api/terminals/${encodeURIComponent(id)}/reply`, b),
  termScreen: (id: string) => req<{ text: string; exited: boolean }>('GET', `/api/terminals/${encodeURIComponent(id)}/screen`),
  openTerminal: (b: { mode: 'resume' | 'new' | 'shell' | 'handoff' | 'attach' | 'cloud'; key?: string; cwd?: string | null; prompt?: string; id?: string; action?: 'new' | 'attach' | 'teleport'; ref?: string }) => req<TermInfo>('POST', '/api/terminals', b),
  closeTerminal: (id: string) => req('DELETE', `/api/terminals/${id}`),
  reveal: (path: string) => req('POST', '/api/reveal', { path }),
  revealHandoff: (id: string) => req('POST', '/api/reveal', { handoff: id }),
  handoffs: () => req<HandoffState>('GET', '/api/handoffs'),
  handoff: (id: string) => req<Handoff & { content: string }>('GET', `/api/handoff?id=${encodeURIComponent(id)}`),
  setHandoffRoots: (roots: string[]) => req<HandoffState>('POST', '/api/handoffs/roots', { roots }),
  rescanHandoffs: () => req<HandoffState>('POST', '/api/handoffs/rescan', {}),
  projectSearch: (q: string) => req<{ projects: ProjectHit[]; terms: string[]; indexing: boolean }>('GET', `/api/v2/projects/search?q=${encodeURIComponent(q)}`),
  search: (p: { q: string; kinds?: HitKind[]; cwd?: string | null; since?: number; tool?: Tool | null }) => {
    const u = new URLSearchParams({ q: p.q });
    if (p.kinds?.length) u.set('kinds', p.kinds.join(','));
    if (p.cwd) u.set('cwd', p.cwd);
    if (p.since) u.set('since', String(p.since));
    if (p.tool) u.set('tool', p.tool);
    return req<SearchResult>('GET', `/api/search?${u}`);
  },
  summaries: () => req<SummaryStatus>('GET', '/api/summaries'),
  summarySettings: (b: { enabled?: boolean; model?: SumModel }) => req<{ enabled: boolean; model: SumModel }>('POST', '/api/summaries/settings', b),
  summarize: (b: { keys?: string[]; all?: boolean }) => req<SummaryStatus & { added: number }>('POST', '/api/summaries/run', b),
  cancelSummaries: () => req<SummaryStatus>('POST', '/api/summaries/cancel', {}),
  toolkit: () => req<Toolkit>('GET', '/api/toolkit'),
  checkToolkit: () => req<Toolkit['status']>('POST', '/api/toolkit/check', {}),
  archive: () => req<ArchiveStatus>('GET', '/api/archive'),
  archiveSettings: (b: { enabled?: boolean; capMB?: number }) => req<ArchiveStatus>('POST', '/api/archive/settings', b),
  archiveNow: () => req<ArchiveStatus>('POST', '/api/archive/sync', {}),
  restore: (key: string) => req<{ restored: number; skipped: number; path: string | null }>('POST', '/api/archive/restore', { key }),
  restoreAll: () => req<{ sessions: number; files: number; failed: number }>('POST', '/api/archive/restore', { all: true }),
  sessionHandoff: (key: string) => req<{ markdown: string; fileName: string; folder: string | null }>('GET', `/api/session/handoff?key=${encodeURIComponent(key)}`),
  saveSessionHandoff: (key: string) => req<{ path: string }>('POST', '/api/session/handoff', { key }),
  jobs: (fresh = false) => req<{ jobs: Job[]; available: boolean }>('GET', `/api/jobs${fresh ? '?fresh=1' : ''}`),
  job: (id: string) => req<Job>('GET', `/api/job?id=${encodeURIComponent(id)}`),
  jobAction: (id: string, action: 'logs' | 'stop' | 'rm') => req<{ ok?: boolean; text?: string }>('POST', `/api/jobs/${encodeURIComponent(id)}/${action}`, {}),
  startJob: (b: { cwd: string | null; prompt: string }) => req<{ ok: boolean; output: string }>('POST', '/api/jobs', b),
  memory: () => req<{ groups: MemGroup[] }>('GET', '/api/memory'),
  memoryFile: (id: string) => req<MemFile & { body: string }>('GET', `/api/memory/file?id=${encodeURIComponent(id)}`),
  revealMemory: (id: string) => req('POST', '/api/reveal', { memory: id }),
  cloud: () => req<{ recent: CloudItem[]; claude: boolean }>('GET', '/api/cloud'),
  machines: () => req<Machine[]>('GET', '/api/machines'),
  addMachine: (b: { name: string; host: string; command: string }) => req<Machine[]>('POST', '/api/machines', b),
  refreshMachine: (name: string) => req<Machine[]>('POST', `/api/machines/${encodeURIComponent(name)}/refresh`, {}),
  removeMachine: (name: string) => req<Machine[]>('DELETE', `/api/machines/${encodeURIComponent(name)}`),
  evidence: (key: string) => req<Evidence>('GET', `/api/v2/session/evidence?key=${encodeURIComponent(key)}`),
  markOutcome: (key: string, text: string, state: 'accepted' | 'needs-review' | null) => req<{ ok: boolean }>('POST', '/api/v2/outcomes', { key, text, state }),
  decisions: (cwd: string) => req<{ decisions: Decision[]; unsourced: number; excluded?: boolean }>('GET', `/api/v2/project/decisions?cwd=${encodeURIComponent(cwd)}`),
  markDecision: (b: { id: string; cwd: string; text: string; action: 'accept' | 'supersede' | 'correct' | 'reset'; correction?: string; supersededBy?: string }) => req<{ ok: boolean }>('POST', '/api/v2/decisions', b),
  compare: (key: string, path: string, version: number) => req<Compare>('GET', `/api/v2/session/compare?key=${encodeURIComponent(key)}&path=${encodeURIComponent(path)}&version=${version}`),
  acceptVersion: (key: string, path: string, version: number | 'now' | null) => req<{ ok: boolean }>('POST', '/api/v2/versions/accept', { key, path, version }),
  overlaps: (cwd?: string) => req<{ overlaps: Overlap[] }>('GET', `/api/v2/overlaps${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''}`),
  objectives: (cwd: string) => req<{ suggested: Objective[]; confirmed: Objective[] }>('GET', `/api/v2/project/objectives?cwd=${encodeURIComponent(cwd)}`),
  setObjective: (b: { action: 'confirm' | 'dismiss' | 'rename' | 'delete'; id: string; cwd: string; name?: string; sessions?: string[] }) => req<{ ok: boolean }>('POST', '/api/v2/objectives', b),
  privacy: () => req<{ exclusions: { cwd: string; at: number }[] }>('GET', '/api/v2/privacy'),
  setPrivacy: (cwd: string, excluded: boolean) => req<{ exclusions: { cwd: string; at: number }[] }>('POST', '/api/v2/privacy', { cwd, excluded }),
  forgetArchive: (b: { keys: string[] } | { project: string }) => req<{ sessions: number; files: number; bytes: number }>('POST', '/api/v2/archive/forget', { ...b, confirm: true }),
  setRetention: (days: number) => req<IndexData['retention'] & { backup: string }>('POST', '/api/retention', { days }),
};
