import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classify, extractEvidence, labelOutcome, findSource, overlaps, outputVerdict } from '../server/evidence.js';
import { diffLines, applyOps, readSide, backupPath } from '../server/versions.js';
import { projectDecisions, sessionEvidence, hash } from '../server/continuity.js';
import { Workbook } from '../server/store.js';

let seq = 0, tid = 0;
const say = (kind, text) => ({ seq: seq++, uuid: `u${seq}`, kind, ts: seq, text });
const call = (name, input, out, error = false) => {
  const id = `t${tid++}`;
  return [{ seq: seq++, kind: 'tool_use', ts: seq, name, id, input: JSON.stringify(input) }, { seq: seq++, kind: 'tool_result', ts: seq, forId: id, error, text: out }];
};
const bash = (command, ok = true, code = 1) => call('Bash', { command }, ok ? 'ok' : `Exit code ${code}\nfailed`, !ok);
const edit = (file) => call('Edit', { file_path: file }, 'updated');

describe('recognising checks', () => {
  it('only counts a program at the start of a command, and notices hidden exit codes', () => {
    expect(classify('npm test').kinds).toEqual(['test']);
    expect(classify('git commit -m "add tests and build"').kinds).toEqual([]);
    expect(classify('echo npm test').kinds).toEqual([]);
    expect(classify('cd web && npx tsc --noEmit').kinds).toEqual(['types']);
    expect(classify('npx vitest run | tail').masked).toBe(true);
    expect(classify('npm test; echo done').masked).toBe(true);
    expect(classify('npm test || true').masked).toBe(true);
    expect(classify('npm run build && npm test').masked).toBe(false);
    expect(classify('set -o pipefail; npm test | tail').masked).toBe(false);
    expect(classify("python3 - <<'EOF'\nrun('npx tsc')\nnpm test\nEOF\n").kinds).toEqual([]);
    expect(classify("cat <<EOF > x\nnpm test\nEOF\nnpm run build").kinds).toEqual(['build']);
  });

  it('ignores commands that never ran (blocked by a hook or permission)', () => {
    const ev = extractEvidence([...call('Bash', { command: 'npm test' }, 'PreToolUse:Bash hook error: blocked', true)]);
    expect(ev.commands).toEqual([]);
  });
});

describe('evidence labels', () => {
  const claim = 'All 42 tests pass';
  it('verified only when a passing, unmasked check of the right kind ran after the last change', () => {
    const ev = extractEvidence([...edit('/w/a.ts'), ...bash('npm test')]);
    const r = labelOutcome(claim, ev);
    expect(r.label).toBe('verified');
    expect(r.evidence.cmd).toBe('npm test');
  });
  it('needs review when the last check failed', () => {
    const ev = extractEvidence([...bash('npm test'), ...edit('/w/a.ts'), ...bash('npm test', false)]);
    expect(labelOutcome(claim, ev)).toMatchObject({ label: 'needs-review', evidence: { exit: 1 } });
  });
  it('stays reported when files changed after the check, the exit code was hidden, or nothing checked it', () => {
    expect(labelOutcome(claim, extractEvidence([...bash('npm test'), ...edit('/w/a.ts')])).label).toBe('reported');
    expect(labelOutcome(claim, extractEvidence([...edit('/w/a.ts'), ...bash('npm test | tail')])).label).toBe('reported');
    expect(labelOutcome(claim, extractEvidence([...edit('/w/a.ts'), ...bash('npm run build')])).label).toBe('reported');
    expect(labelOutcome('Added a covering index', extractEvidence([...edit('/w/a.ts'), ...bash('npm test')])).label).toBe('reported');
  });
  it('never labels an outcome verified without a matching recorded result (random transcripts)', () => {
    const cmds = ['npm test', 'npm run build', 'npx tsc', 'npm run lint', 'git status', 'echo npm test', 'npm test | tail', 'ls'];
    const claims = ['Tests pass', 'The build is green', 'No type errors', 'Lint is clean', 'Refactored the parser'];
    for (let i = 0; i < 400; i++) {
      seq = 0;
      const events = [];
      for (let j = 0; j < 8; j++) {
        if (Math.random() < 0.4) events.push(...edit('/w/x.ts'));
        else events.push(...bash(cmds[Math.floor(Math.random() * cmds.length)], Math.random() < 0.7));
      }
      const ev = extractEvidence(events);
      for (const c of claims) {
        const r = labelOutcome(c, ev);
        if (r.label !== 'verified') continue;
        const run = ev.commands.find((x) => x.seq === r.evidence.seq);
        expect(run.ok && !run.masked && run.kinds.length > 0).toBe(true);
        expect(ev.writes.every((w) => w.seq < run.seq)).toBe(true);
      }
    }
  });
  it('reads the runner\'s own summary when a pipe hides the exit code', () => {
    expect(outputVerdict('test', '      Tests  70 passed (70)')).toBe('pass');
    expect(outputVerdict('test', 'Tests  1 failed | 69 passed (70)')).toBe('fail');
    expect(outputVerdict('test', '12 passing\n  1 failing')).toBe('fail');
    expect(outputVerdict('test', '1 check(s) failed')).toBe('fail');
    expect(outputVerdict('test', 'something else')).toBeNull();
    const piped = (out) => { const ev = extractEvidence([...edit('/w/a.ts'), ...call('Bash', { command: 'npx vitest run | tail' }, out)]); return labelOutcome(claim, ev); };
    expect(piped('      Tests  70 passed (70)')).toMatchObject({ label: 'verified', why: expect.stringMatching(/read the output/) });
    expect(piped('Tests  2 failed | 68 passed (70)').label).toBe('needs-review');
    expect(piped('done').label).toBe('reported');
    const echoed = (out) => labelOutcome('No type errors', extractEvidence([...edit('/w/a.ts'), ...call('Bash', { command: 'npx tsc --noEmit -p . ; echo "exit $?"' }, out)]));
    expect(echoed('exit 0').label).toBe('verified');
    expect(echoed('src/a.ts(3,1): error TS2304\nexit 2').label).toBe('needs-review');
  });
  it('lets the person override a label, stored in the workbook', () => {
    const wb = new Workbook(fs.mkdtempSync(path.join(os.tmpdir(), 'p4-wb-')));
    const s = { key: 's1' };
    const events = [...edit('/w/a.ts'), ...bash('npm test', false)];
    const before = sessionEvidence(s, events, { done: [claim] }, wb).outcomes[0];
    expect(before.label).toBe('needs-review');
    wb.put('outcomes', { id: before.id, key: 's1', text: claim, state: 'accepted' });
    const after = sessionEvidence(s, events, { done: [claim] }, wb).outcomes[0];
    expect(after).toMatchObject({ label: 'accepted', auto: 'needs-review' });
  });
});

describe('decisions with sources', () => {
  const events = [say('user', 'How should we page the orders list?'), say('assistant', 'I will keep pagination keyset-based on created_at instead of OFFSET, because OFFSET slows down on deep pages.'), say('assistant', 'Done. Tests pass.')];
  it('finds the message a decision came from', () => {
    const src = findSource('Kept pagination keyset-based instead of OFFSET', events);
    expect(src.seq).toBe(events[1].seq);
    expect(src.excerpt).toMatch(/keyset-based/);
    expect(findSource('Switched the database to MongoDB', events)).toBeNull();
  });
  it('shows only decisions with a source, and counts the rest', async () => {
    const wb = new Workbook(fs.mkdtempSync(path.join(os.tmpdir(), 'p4-wb-')));
    const sessions = [{ key: 'a', displayTitle: 'Orders', transcript: '/t/a.jsonl', lastActiveAt: 2 }];
    const summaries = { a: { decisions: ['Kept pagination keyset-based instead of OFFSET', 'Moved billing to a new provider'] } };
    const r = await projectDecisions({ cwd: '/w', sessions, summaries, workbook: wb, cache: { get: async () => events } });
    expect(r.decisions).toHaveLength(1);
    expect(r.unsourced).toBe(1);
    for (const d of r.decisions) expect(d.sources.length).toBeGreaterThan(0);
    expect(r.decisions[0]).toMatchObject({ state: 'proposed', id: `${hash('/w')}:${hash('Kept pagination keyset-based instead of OFFSET')}` });
  });
});

describe('version compare', () => {
  it('reads Claude Code\'s saved versions byte for byte, and the diff rebuilds the newer one exactly', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p4-fh-'));
    const v1 = 'export const a = 1;\nexport const b = 2;\n// ünïcode ✓\n';
    const v2 = 'export const a = 1;\nexport const b = 3;\nexport const c = 4;\n// ünïcode ✓\n';
    fs.mkdirSync(path.join(dir, 'file-history', 'sess-1'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'file-history', 'sess-1', 'abc@v1'), v1);
    fs.writeFileSync(path.join(dir, 'file-history', 'sess-1', 'abc@v2'), v2);
    const a = readSide(backupPath(dir, 'sess-1', 'abc@v1')), b = readSide(backupPath(dir, 'sess-1', 'abc@v2'));
    expect(a.text).toBe(v1);
    expect(b.text).toBe(v2);
    const d = diffLines(a.text, b.text);
    expect(applyOps(a.text, d.hunks).join('\n') + '\n').toBe(v2);
    expect([d.added, d.removed]).toEqual([2, 1]);
    expect(backupPath(dir, 'sess-1', '../../etc/passwd')).toBeNull();
    fs.writeFileSync(path.join(dir, 'bin'), Buffer.from([1, 0, 2]));
    expect(readSide(path.join(dir, 'bin')).error).toMatch(/text/);
  });
  it('rebuilds random edits exactly', () => {
    const rnd = (n) => Array.from({ length: n }, () => 'abcde'[Math.floor(Math.random() * 5)]).join('\n') + '\n';
    for (let i = 0; i < 2000; i++) {
      const x = rnd(Math.floor(Math.random() * 30)), y = rnd(Math.floor(Math.random() * 30));
      const want = y.split('\n'); want.pop();
      expect(applyOps(x, diffLines(x, y, { context: i % 4 }).hunks)).toEqual(want);
    }
  });
});

describe('overlapping edits', () => {
  it('flags a file two recent sessions both edited, live ones first', () => {
    const now = 1e12;
    const r = overlaps([
      { key: 'a', cwd: '/w', displayTitle: 'A', lastActiveAt: now - 60e3, live: { status: 'busy' }, filesTouched: ['/w/rate.ts', '/w/x.ts'] },
      { key: 'b', cwd: '/w', displayTitle: 'B', lastActiveAt: now - 3600e3, filesTouched: ['/w/rate.ts'] },
      { key: 'c', cwd: '/w', displayTitle: 'C', lastActiveAt: now - 5 * 86400e3, filesTouched: ['/w/x.ts'] },
    ], { now });
    expect(r.map((o) => o.file)).toEqual(['/w/rate.ts']);
    expect(r[0]).toMatchObject({ live: 1 });
  });
});

describe('suggested objectives', async () => {
  const { suggestObjectives } = await import('../server/objectives.js');
  const now = 1e12;
  const s = (key, title, files = [], daysAgo = 1) => ({ key, displayTitle: title, firstPrompt: '', filesTouched: files, lastActiveAt: now - daysAgo * 864e5, startedAt: now - daysAgo * 864e5 });
  const sessions = [
    s('a', 'Rate limiter for tenants', ['/w/src/rate.ts']), s('b', 'Fix flaky limiter test', ['/w/src/rate.ts']),
    s('c', 'Webhook retry queue'), s('d', 'Payment retries and idempotency'),
    s('e', 'Update the README'), s('f', 'Dark mode tokens'), s('g', 'Old work on rate.ts', ['/w/src/rate.ts'], 90),
  ];
  it('groups sessions that share a file or a rare word, ignoring old sessions', () => {
    const g = suggestObjectives(sessions, { now });
    const sets = g.map((x) => x.sessions.slice().sort().join(','));
    expect(sets).toContain('a,b');
    expect(sets).toContain('c,d');
    expect(sets.some((x) => x.includes('g') || x.includes('e') || x.includes('f'))).toBe(false);
    expect(g.find((x) => x.sessions.includes('a')).why.files).toEqual(['/w/src/rate.ts']);
  });
  it('never re-suggests a dismissed group or one already confirmed', () => {
    const g = suggestObjectives(sessions, { now });
    const ab = g.find((x) => x.sessions.includes('a'));
    const cd = g.find((x) => x.sessions.includes('c'));
    const again = suggestObjectives(sessions, { now, known: [{ id: ab.id, state: 'dismissed' }, { id: cd.id, state: 'confirmed', sessions: cd.sessions }] });
    expect(again).toEqual([]);
  });
});
