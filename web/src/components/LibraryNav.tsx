import type { Page } from '../ctx';
import { useOrbit } from '../ctx';

/** Everything for looking back lives in the Library, under plain names. */
export const LIBRARY: Page[] = ['search', 'timeline', 'kept', 'handoffs', 'agents', 'memory'];
const LABEL: Record<string, string> = {
  search: 'Search', timeline: 'Timeline', kept: 'Deleted sessions', handoffs: 'Handoffs & plans', agents: 'Background agents', memory: 'Memory',
};

export function LibraryNav({ page }: { page: Page }) {
  const o = useOrbit();
  return (
    <nav className="libnav" aria-label="Library">
      {LIBRARY.map((p) => (
        <button key={p} className={page === p ? 'on' : ''} aria-current={page === p ? 'page' : undefined} onClick={() => o.setPage(p)}>{LABEL[p]}</button>
      ))}
    </nav>
  );
}
