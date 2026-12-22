import type { Page } from '../ctx';
import { useOrbit } from '../ctx';

/** Everything for looking back lives in the Library, under plain names. */
export const LIBRARY: Page[] = ['search', 'timeline', 'handoffs', 'agents', 'memory', 'toolkit'];
const LABEL: Record<string, string> = {
  search: 'Find', timeline: 'Timeline', handoffs: 'Notes and plans', agents: 'Background agents', memory: 'What Claude knows', toolkit: 'What Claude can use',
};

export function LibraryNav({ page, onArchive }: { page: Page; onArchive: () => void }) {
  const o = useOrbit();
  return (
    <nav className="libnav" aria-label="Library">
      {LIBRARY.map((p) => (
        <button key={p} className={page === p ? 'on' : ''} aria-current={page === p ? 'page' : undefined} onClick={() => o.setPage(p)}>{LABEL[p]}</button>
      ))}
      <button onClick={onArchive}>Archive</button>
    </nav>
  );
}
