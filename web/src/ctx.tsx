import { createContext, useContext } from 'react';
import type { Section } from './views/Settings';
import type { Handoff, HandoffState, IndexData, Project, Session, SummaryStatus, TermInfo, api } from './api';

export type Page = 'board' | 'workspace' | 'timeline' | 'search' | 'handoffs' | 'agents' | 'memory' | 'toolkit' | 'kept' | 'settings';
export type Tab = { type: 'session'; key: string } | { type: 'term'; id: string } | { type: 'project'; cwd: string };

export interface Orbit {
  data: IndexData;
  home?: string;
  page: Page;
  setPage: (p: Page) => void;
  terms: TermInfo[];
  termSession: Record<string, string>; // termId -> session key it resumed
  tabs: Tab[];
  activeTab: Tab | null;
  openSession: (s: Session, find?: string, seq?: number) => void;
  sessionSeq: Record<string, { seq: number; n: number }>; // session key -> message to show when it opens
  sessionFind: Record<string, string>; // session key -> text to find when it opens
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  openProject: (p: Project | string | null) => void;
  /** Where Projects is: the list, one project's page, or the session workbench. */
  projView: { mode: 'list' | 'project' | 'work'; cwd: string | null };
  showProjects: () => void;
  focusTab: (t: Tab) => void;
  closeTab: (t: Tab) => void;
  resume: (s: Session) => void;
  newHere: (cwd: string | null, prompt?: string) => void;
  shellHere: (cwd: string | null) => void;
  reveal: (p: string) => void;
  canTerm: boolean;
  treeFilter: string;
  setTreeFilter: (q: string) => void;
  projectFocus: string | null;
  flash: (m: string) => void;
  handoffs: HandoffState | null;
  setHandoffs: (h: HandoffState) => void;
  openHandoff: (h: Handoff | string) => void;
  handoffFocus: string | null;
  continueHandoff: (h: Handoff) => void;
  handoffsFor: (cwd: string | null | undefined) => Handoff[];
  summaries: SummaryStatus | null;
  refreshSummaries: (now?: boolean) => Promise<void>;
  summarize: (keys: string[]) => void; // asks for consent first if summaries are off
  openSummaries: () => void;
  openArchive: () => void;
  openMachines: () => void;
  attachJob: (id: string, title?: string) => void;
  /** Open a terminal without leaving the current page (Home starts agents this way). */
  openTermHere: (body: Parameters<typeof api.openTerminal>[0], sessionKey?: string) => Promise<TermInfo | null>;
  /** The Orbit terminal a live session is running in, if Orbit started or resumed it. */
  termOf: (s: Session) => TermInfo | undefined;
  cloud: (b: { action: 'new' | 'attach' | 'teleport'; ref?: string; prompt?: string; cwd?: string | null }) => void;
  restore: (s: Session) => Promise<void>;
  reload: () => Promise<void>;
  settingsSection: Section;
  openSettings: (s?: Section) => void;
  prefs: {
    themePref: 'system' | 'light' | 'dark'; setThemePref: (t: 'system' | 'light' | 'dark') => void;
    boardStyle: 'home' | 'classic'; pickBoard: (b: 'home' | 'classic') => void;
    notify: boolean; toggleNotify: () => void;
    rules: NotifyRules; setRule: (k: keyof NotifyRules, v: boolean) => void;
  };
}

export type NotifyRules = { waiting: boolean; finished: boolean };

export const OrbitCtx = createContext<Orbit | null>(null);
export function useOrbit() {
  const o = useContext(OrbitCtx);
  if (!o) throw new Error('OrbitCtx missing');
  return o;
}

export const tabId = (t: Tab) => (t.type === 'session' ? `s:${t.key}` : t.type === 'term' ? `t:${t.id}` : `p:${t.cwd}`);
export const sameTab = (a: Tab | null, b: Tab | null) => !!a && !!b && tabId(a) === tabId(b);
