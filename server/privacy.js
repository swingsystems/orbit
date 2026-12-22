import path from 'node:path';

/*
 * Per-project privacy. An excluded project (and every folder inside it) is left out of:
 *   - search results,
 *   - AI summaries (none are made, and existing ones are hidden),
 *   - continuation briefs (the brief carries no prompts, summaries, files or notes from it).
 * Its sessions still show in Orbit, because hiding work you did is a different feature.
 * Stored in the workbook log "exclusions", one record per folder: { id: cwd }.
 */
export class Exclusions {
  constructor(workbook) {
    this.workbook = workbook;
  }

  list() {
    return this.workbook.list('exclusions').map((r) => ({ cwd: r.id, at: r.at })).sort((a, b) => a.cwd.localeCompare(b.cwd));
  }

  /** True when cwd is an excluded folder or inside one. */
  has(cwd) {
    if (!cwd) return false;
    for (const r of this.workbook.read('exclusions').keys()) {
      if (cwd === r || cwd.startsWith(r.endsWith(path.sep) ? r : r + path.sep) || cwd.startsWith(r + '/')) return true;
    }
    return false;
  }

  /** A per-call memo, for loops over many documents that share a few folders. */
  matcher() {
    const memo = new Map();
    return (cwd) => {
      if (!cwd) return false;
      let v = memo.get(cwd);
      if (v === undefined) { v = this.has(cwd); memo.set(cwd, v); }
      return v;
    };
  }

  set(cwd, excluded) {
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || cwd.length > 4096) throw new Error('Pick a project folder');
    if (excluded) this.workbook.put('exclusions', { id: cwd });
    else if (this.workbook.get('exclusions', cwd)) this.workbook.del('exclusions', cwd);
    return this.list();
  }
}
