/** A choice Claude Code is showing in its terminal, e.g. "Do you want to proceed? 1. Yes 2. … 3. No". */
export type Choice = { key: string; label: string };

/** Read a permission question off the end of the terminal screen. Only trusts one near the very end. */
export function readChoices(screen: string): { question: string; choices: Choice[] } | null {
  const tail = screen.slice(-1600);
  const m = [...tail.matchAll(/(Do you want[^\n?]*\?|Would you like[^\n?]*\?|[^\n]*proceed\?)/gi)].pop();
  if (!m || m.index == null || tail.length - m.index > 900) return null;
  const after = tail.slice(m.index + m[0].length).split('\n');
  const choices: Choice[] = [];
  for (const line of after) {
    const c = line.match(/^\s*(?:[❯›>]\s*)?([1-9])[.)]\s+(.+?)\s*$/);
    if (c) choices.push({ key: c[1], label: c[2].replace(/\s*\((esc|shift\+tab|tab)\)\s*$/i, '').trim() });
    else if (choices.length && line.trim()) break;
  }
  return choices.length >= 2 ? { question: m[0].trim(), choices } : null;
}

