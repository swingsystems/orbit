import crypto from 'node:crypto';
import path from 'node:path';

/*
 * Suggested objectives: sessions in one project that look like the same piece of work, offered as a
 * group the person can confirm with one click (or dismiss). Nothing is grouped without that click.
 *
 * Two sessions are linked when they edited the same file, or share at least two distinctive words
 * in their titles and first requests, or one rare word (used by no other session in the project).
 * Linked sessions form groups; groups of 2–12 sessions active in the last 60 days are suggested.
 * Confirmed and dismissed groups live in the workbook log "objectives".
 */

const DAY = 864e5;
const STOP = new Set(('the and for with from into that this then than what when where which while your you our are was were have has had not but all any can could should would will just make made add added use using new fix fixed update updated write wrote run ran test tests check get set out about after before over under more less some each very also like want need please help work working session claude code file files change changes thing things look let lets able sure okay start started try here there http https www read text data model done good great thank thanks today know does doing').split(' '));
const stem = (w) => w.replace(/(ies|ied)$/, 'y').replace(/(ing|ed|es|s)$/, '').slice(0, 7);
const words = (t) => [...new Set((String(t || '').toLowerCase().match(/[a-z][a-z0-9-]{3,}/g) || []).filter((w) => !STOP.has(w)).map(stem).filter((w) => w.length >= 4))];

export function suggestObjectives(sessions, { now = Date.now(), known = [] } = {}) {
  const pool = sessions.filter((s) => now - s.lastActiveAt < 60 * DAY);
  const info = pool.map((s) => ({
    // Compare normalised paths, but report each file as it was recorded.
    s, files: new Set((s.filesTouched || []).map((f) => path.normalize(f))),
    shown: new Map((s.filesTouched || []).map((f) => [path.normalize(f), f])),
    words: new Set(words(`${s.displayTitle || ''} ${s.firstPrompt || ''}`)),
  }));
  const df = new Map();
  for (const x of info) for (const w of x.words) df.set(w, (df.get(w) || 0) + 1);
  // Union-find over linked pairs.
  const parent = info.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const link = (i, j) => { parent[find(i)] = find(j); };
  const reasons = [];
  for (let i = 0; i < info.length; i++) for (let j = i + 1; j < info.length; j++) {
    const a = info[i], b = info[j];
    const files = [...a.files].filter((f) => b.files.has(f)).map((f) => a.shown.get(f) || f);
    // Only words that set these sessions apart: used by at most a fifth of the project's sessions.
    const shared = [...a.words].filter((w) => b.words.has(w) && df.get(w) <= Math.max(2, info.length * 0.2));
    const rare = shared.filter((w) => df.get(w) === 2 && w.length >= 5);
    if (files.length || shared.length >= 2 || rare.length >= 1) { link(i, j); reasons.push({ i, j, files, shared }); }
  }
  const groups = new Map();
  info.forEach((x, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i); });
  const dismissed = new Set(known.filter((k) => k.state === 'dismissed').map((k) => k.id));
  const taken = new Set(known.filter((k) => k.state === 'confirmed').flatMap((k) => k.sessions || []));
  const out = [];
  for (const idx of groups.values()) {
    if (idx.length < 2 || idx.length > 12) continue;
    const members = idx.map((i) => info[i].s).sort((a, b) => a.startedAt - b.startedAt || a.lastActiveAt - b.lastActiveAt);
    if (members.every((s) => taken.has(s.key))) continue;
    const id = crypto.createHash('sha1').update(members.map((s) => s.key).sort().join('|')).digest('hex').slice(0, 12);
    if (dismissed.has(id)) continue;
    const inGroup = new Set(idx);
    const rs = reasons.filter((r) => inGroup.has(r.i) && inGroup.has(r.j));
    const files = [...new Set(rs.flatMap((r) => r.files))];
    const shared = [...new Set(rs.flatMap((r) => r.shared))];
    out.push({
      id, name: nameFor(members, shared), sessions: members.map((s) => s.key),
      why: { files: files.slice(0, 5), words: shared.slice(0, 6) },
      lastAt: Math.max(...members.map((s) => s.lastActiveAt)),
    });
  }
  return out.sort((a, b) => b.lastAt - a.lastAt);
}

/** A short name: the shortest session title (long titles are usually pasted prompts). Editable when confirming. */
function nameFor(members, shared) {
  const titles = members.map((s) => String(s.displayTitle || '').replace(/\s+/g, ' ').trim()).filter(Boolean).sort((a, b) => a.length - b.length);
  const t = titles[0] || shared.slice(0, 3).join(', ');
  return t.length > 60 ? t.slice(0, 59) + '…' : t;
}
