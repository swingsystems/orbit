/*
 * Evidence: what the transcript records, as opposed to what a summary says.
 *
 * Labels for a reported outcome (plan decision 2):
 *   verified      a recorded result supports it: a check of the right kind (tests, build, lint, types)
 *                 ran after the last file change and exited 0, unpiped so the exit code is the check's own.
 *   needs-review  the most recent check of that kind failed.
 *   reported      anything else: the summary says so and Orbit has nothing to check it against.
 *   accepted      the person said so (stored in the workbook; overrides the others).
 * Never "verified" from a file write alone: a write shows a file changed, not that the claim is true.
 */

const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
// A check is recognised only by the program that starts a command segment, never by words elsewhere
// (so `git commit -m "add tests"` is not a test run).
const PM = String.raw`(?:npm|pnpm|yarn|bun)(?:\s+run)?`;
const KINDS = [
  ['test', new RegExp(String.raw`^(?:${PM}\s+(?:t|test|test:[\w:-]+|e2e)\b|npx\s+(?:vitest|jest|playwright\s+test|mocha)\b|vitest\b|jest\b|pytest\b|python3?\s+-m\s+(?:pytest|unittest)\b|go\s+test\b|cargo\s+test\b|make\s+test\b|bun\s+test\b|deno\s+test\b|node\s+--test\b|rspec\b|phpunit\b|mvn\s+test\b|gradle\w*\s+test\b)`)],
  ['build', new RegExp(String.raw`^(?:${PM}\s+build\b|npx\s+vite\s+build\b|vite\s+build\b|cargo\s+build\b|go\s+build\b|make\b(?!\s+test)|gradle\w*\s+build\b|mvn\s+(?:package|install)\b)`)],
  ['types', new RegExp(String.raw`^(?:${PM}\s+(?:typecheck|type-check|tsc)\b|npx\s+tsc\b|tsc\b|mypy\b|pyright\b)`)],
  ['lint', new RegExp(String.raw`^(?:${PM}\s+lint\b|npx\s+eslint\b|eslint\b|ruff\b|flake8\b|cargo\s+clippy\b)`)],
];

/** Split a shell command into segments with the operator that follows each. Quotes are respected roughly. */
function segments(cmd) {
  // Here-document bodies (`<<'EOF' … EOF`) are input to a program, not commands.
  cmd = cmd.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2\s*(?=\n|$)/g, '<<$2$3');
  const out = []; let cur = '', q = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q) { if (c === q) q = null; cur += c; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    const two = cmd.slice(i, i + 2);
    if (two === '&&' || two === '||') { out.push({ text: cur.trim(), next: two }); cur = ''; i++; continue; }
    if (c === ';' || c === '\n') { out.push({ text: cur.trim(), next: ';' }); cur = ''; continue; }
    if (c === '|') { out.push({ text: cur.trim(), next: '|' }); cur = ''; continue; }
    cur += c;
  }
  out.push({ text: cur.trim(), next: null });
  return out.filter((x) => x.text);
}

/** Which checks a command runs, and whether something after them hides their exit code. */
export function classify(cmd) {
  const segs = segments(cmd);
  const kinds = new Set();
  let masked = false;
  const pipefail = /pipefail/.test(cmd);
  segs.forEach((sg, i) => {
    const prog = sg.text.replace(/^(?:\w+=\S*\s+)+/, '').replace(/^(?:sudo|time|env)\s+/, '');
    const hit = KINDS.filter(([, re]) => re.test(prog)).map(([k]) => k);
    if (!hit.length) return;
    hit.forEach((k) => kinds.add(k));
    // After the check: `|` (without pipefail), `;` or `||` mean the exit code we see is someone else's.
    for (let j = i; j < segs.length; j++) {
      const n = segs[j].next;
      if (n === '|' && !pipefail) masked = true;
      if (n === ';' || n === '||') { masked = true; break; }
      if (n === '&&' || n === null) break;
    }
  });
  return { kinds: [...kinds], masked };
}

const CLAIM = {
  test: /\b(tests?|passing|passes|pass|green|e2e|spec)\b/i,
  build: /\b(builds?|built|compiles?|compiled)\b/i,
  types: /\b(types?|typecheck|tsc|type errors?)\b/i,
  lint: /\b(lint|eslint|clean lint)\b/i,
};

const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };

/**
 * When a pipe or `;` hides the exit code, the runner's own printed summary is the recorded result.
 * Returns 'pass' only for an explicit all-passed summary with no failures, 'fail' for any reported failure, else null.
 */
export function outputVerdict(kind, text) {
  const t = String(text || '');
  const failed = /\b([1-9]\d*)\s+(?:\S+\s+)?(failed|failing|errors?)\b/i.test(t) || /^\s*(FAIL|FAILED)\b/m.test(t) || /\btest result: FAILED\b/.test(t) || /^\s*×\s/m.test(t) || /\berror TS\d+/.test(t) || /Build failed|ERROR in /i.test(t);
  if (failed) return 'fail';
  if (kind === 'test') {
    if (/\bTests?:?\s+\d+\s+passed\b/i.test(t) || /\b\d+\s+passing\b/.test(t) || /\b\d+\s+passed\b(?!.*\bfailed\b)/.test(t) || /\btest result: ok\b/.test(t) || /^ok\s+\S+/m.test(t) || /All checks passed/.test(t)) return 'pass';
  }
  if (kind === 'build' && /\bbuilt in \d|Compiled successfully|Finished .*release|Finished .*dev/i.test(t)) return 'pass';
  // tsc and friends print nothing when there is nothing wrong.
  if (kind === 'types' && !t.trim()) return 'pass';
  return null;
}

/** Commands and file writes, paired with their results, in order. */
// Claude Code's Bash tool and Codex's exec_command: both record the command and its real exit code.
const SHELL_TOOLS = new Set(['Bash', 'exec_command']);

export function extractEvidence(events) {
  const results = new Map();
  for (const e of events) if (e.kind === 'tool_result' && e.forId) results.set(e.forId, e);
  const commands = [], writes = [];
  for (const e of events) {
    if (e.kind !== 'tool_use') continue;
    const input = parse(e.input) || {};
    const r = e.id ? results.get(e.id) : null;
    if (SHELL_TOOLS.has(e.name) && typeof input.command === 'string') {
      // A result without "Exit code" that is marked as an error was blocked (hook, permission), so it never ran.
      const ran = !!r && (!r.error || /^Exit code \d+/.test(r.text || ''));
      if (!ran) continue;
      const cmd = input.command;
      const { kinds, masked } = classify(cmd);
      // With the exit code hidden, judge each check by what it printed (null when it printed no clear summary).
      // `check; echo "exit $?"` prints the check's own exit code: the most precise record there is.
      const echoed = masked && /;\s*echo\s+["']?exit \$\?["']?\s*$/.test(cmd) ? (String(r.text || '').match(/^exit (\d+)\s*$/m) || [])[1] : undefined;
      const output = masked ? Object.fromEntries(kinds.map((k) => [k, echoed != null ? (echoed === '0' ? 'pass' : 'fail') : outputVerdict(k, r.text)])) : null;
      commands.push({ seq: e.seq, uuid: e.uuid, ts: e.ts, cmd: cmd.slice(0, 300), ok: !r.error, exit: r.error ? Number((r.text.match(/^Exit code (\d+)/) || [])[1]) : 0, kinds, masked, output, resultSeq: r.seq });
    } else if (WRITE_TOOLS.has(e.name)) {
      const file = input.file_path || input.notebook_path;
      if (typeof file === 'string' && r && !r.error) writes.push({ seq: e.seq, ts: e.ts, file });
    } else if (e.name === 'apply_patch' && Array.isArray(input.files) && r && !r.error) {
      // Codex file changes: one record can change several files.
      for (const file of input.files) if (typeof file === 'string') writes.push({ seq: e.seq, ts: e.ts, file });
    }
  }
  return { commands, writes };
}

/** Label one reported outcome against the evidence. */
export function labelOutcome(text, ev) {
  const kinds = Object.entries(CLAIM).filter(([, re]) => re.test(text)).map(([k]) => k);
  const lastWrite = ev.writes.length ? ev.writes[ev.writes.length - 1].seq : -1;
  for (const k of kinds) {
    const runs = ev.commands.filter((c) => c.kinds.includes(k));
    if (!runs.length) continue;
    const last = runs[runs.length - 1];
    const name = k === 'types' ? 'type check' : `${k} run`;
    const verdict = last.masked ? last.output?.[k] ?? null : null;
    const ok = last.masked ? verdict === 'pass' : last.ok;
    const cite = { seq: last.seq, cmd: last.cmd, ok: last.masked ? verdict !== 'fail' : last.ok, exit: last.exit };
    if (!last.ok && !last.masked) return { label: 'needs-review', why: `The last ${name} failed (exit ${last.exit}).`, evidence: cite };
    if (last.masked && verdict === 'fail') return { label: 'needs-review', why: `The output of the last ${name} reports failures.`, evidence: cite };
    if (last.masked && !ok) return { label: 'reported', why: `The last ${name} was piped into another command, so its exit code is hidden, and its output has no clear pass summary.`, evidence: cite };
    if (last.seq < lastWrite) return { label: 'reported', why: `Files changed after the last ${name}.`, evidence: cite };
    return { label: 'verified', why: last.masked
      ? `The output of the ${name} after the last change reports everything passing (its exit code was hidden by a pipe, so Orbit read the output).`
      : `The ${name} after the last change exited 0.`, evidence: cite };
  }
  return { label: 'reported', why: kinds.length ? 'No matching check was run in this session.' : 'The summary says so; nothing in the transcript checks it.', evidence: null };
}

const STOP = new Set('the a an and or of to in on for with from by at as is are was were be been it this that these those we i you they our not no so into over than then also use used using instead keep kept add added make made'.split(' '));
const words = (t) => String(t || '').toLowerCase().match(/[a-z0-9_./-]{3,}/g)?.filter((w) => !STOP.has(w)) ?? [];

/**
 * The message a summary item most likely came from: the user or assistant message sharing the most
 * distinctive words with it. Null when nothing shares enough (then it is not shown as sourced).
 */
export function findSource(text, events) {
  const want = [...new Set(words(text))];
  if (want.length < 2) return null;
  let best = null;
  for (const e of events) {
    if (e.kind !== 'user' && e.kind !== 'assistant') continue;
    const have = new Set(words(e.text));
    let hit = 0;
    for (const w of want) if (have.has(w)) hit++;
    const score = hit / want.length;
    if (hit >= 2 && score >= 0.5 && (!best || score > best.score || (score === best.score && e.kind === 'assistant'))) best = { seq: e.seq, uuid: e.uuid, ts: e.ts, kind: e.kind, score, excerpt: excerpt(e.text, want) };
  }
  return best;
}

function excerpt(t, want) {
  const s = String(t).replace(/\s+/g, ' ');
  const lc = s.toLowerCase();
  let at = -1;
  for (const w of want) { at = lc.indexOf(w); if (at >= 0) break; }
  const start = Math.max(0, at - 60);
  return (start ? '…' : '') + s.slice(start, start + 220).trim() + (s.length > start + 220 ? '…' : '');
}

/** Files more than one session edited within `windowMs` of each other: a chance of conflicting edits. */
export function overlaps(sessions, { now = Date.now(), windowMs = 24 * 3600e3 } = {}) {
  const recent = sessions.filter((s) => (s.live || now - s.lastActiveAt < windowMs) && s.filesTouched?.length);
  const by = new Map();
  for (const s of recent) for (const f of s.filesTouched) { if (!by.has(f)) by.set(f, []); by.get(f).push(s); }
  const out = [];
  for (const [file, ss] of by) {
    if (ss.length < 2) continue;
    const live = ss.filter((s) => s.live).length;
    out.push({ file, cwd: ss[0].cwd, live, sessions: ss.map((s) => ({ key: s.key, title: s.displayTitle, live: !!s.live, lastActiveAt: s.lastActiveAt })) });
  }
  return out.sort((a, b) => b.live - a.live || Math.max(...b.sessions.map((s) => s.lastActiveAt)) - Math.max(...a.sessions.map((s) => s.lastActiveAt)));
}
