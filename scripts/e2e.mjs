#!/usr/bin/env node
/*
 * End-to-end checks of Orbit 2.0 acceptance criteria, in Chrome via Playwright, on demo data.
 *   npm run test:e2e
 * Exits non-zero on the first failure.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { chromium } from 'playwright-core';

const PORT = 4880 + Math.floor(Math.random() * 60);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const server = spawn(process.execPath, ['bin/orbit.js', '--demo', '--no-open', `--port=${PORT}`], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
const link = await new Promise((res, rej) => {
  let buf = ''; const t = setTimeout(() => rej(new Error('Orbit did not start')), 30000);
  server.stdout.on('data', (d) => { buf += d; const m = buf.match(/http:\/\/127\.0\.0\.1:\d+\/auth\?t=\S+/); if (m) { clearTimeout(t); res(m[0]); } });
});

let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failed++; };
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(link); await page.waitForSelector('.side');
  const api = (url, body) => page.evaluate(async ([u, b]) => { const r = await fetch(u, b === undefined ? { credentials: 'same-origin' } : { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-orbit': '1' }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json().catch(() => null) }; }, [url, body]);

  // Frame and places
  const nav = await page.locator('.side-nav button').allInnerTexts();
  check(nav.map((t) => t.replace(/\d+/g, '').trim()).join('|') === 'Now|Projects|History', `sidebar places: ${nav.join(' | ').replace(/\n/g, ' ')}`);
  check(await page.locator('.side-new').isVisible(), '"New work" is in the sidebar');

  // Needs you: capability-aware actions. Demo sessions run in other terminals, so none may offer "Answer".
  const cards = page.locator('.now-sec[aria-labelledby=sec-needs] .now-card');
  const n = await cards.count();
  check(n >= 1, `Needs you lists waiting agents (${n})`);
  let wrong = 0;
  for (let i = 0; i < n; i++) {
    const c = cards.nth(i);
    const bg = (await c.locator('.now-k').innerText()).includes('background agent');
    const primary = (await c.locator('button.primary').innerText()).trim();
    if (!bg && primary === 'Answer') wrong++; // an outside session offered as answerable here
    if (!bg && primary === 'Open' && !(await c.locator('.now-hint').isVisible())) wrong++;
  }
  check(wrong === 0, 'no unsupported "Answer" for sessions running in other terminals; each says where to answer');
  const sideCount = Number((await page.locator('.side-count').innerText().catch(() => '0')) || 0);
  check(sideCount === n, `sidebar count (${sideCount}) matches Needs you (${n})`);

  // What changed: first visit shows the last day; marking items seen persists across reloads.
  const rows = page.locator('.now-sec[aria-labelledby=sec-changed] .now-row');
  const before = await rows.count();
  check(before >= 1, `"What changed" shows recent events on first visit (${before})`);
  if (before) {
    const title = await rows.first().locator('b').innerText();
    await rows.first().getByRole('button', { name: /Mark .* as seen/ }).click();
    await page.waitForTimeout(500); await page.reload(); await page.waitForSelector('.side'); await page.waitForTimeout(1200);
    const titles = await page.locator('.now-sec[aria-labelledby=sec-changed] .now-row b').allInnerTexts();
    check(!titles.includes(title), `item marked seen stays gone after reload ("${title.slice(0, 40)}")`);
    const mark = page.getByRole('button', { name: 'Mark all as seen' });
    if (await mark.count()) { await mark.click(); await page.waitForTimeout(500); }
    await page.reload(); await page.waitForSelector('.side'); await page.waitForTimeout(1200);
    check(await page.locator('.now-sec[aria-labelledby=sec-changed]').count() === 0, '"Mark all as seen" clears the section across reloads');
  }

  // Usage: matches the server report; never claims a remaining allowance.
  const u = await api('/api/v2/usage');
  check(u.status === 200 && typeof u.body.week.tokens === 'number', 'usage report available');
  check(!/remaining|left/i.test(JSON.stringify(u.body)) && !/remaining|left/i.test(await page.locator('.usage').innerText()), 'usage never claims a remaining allowance');
  await page.locator('.usage-card').click(); await page.waitForTimeout(300);
  await page.getByLabel('5 hours').fill('0.0001'); await page.getByRole('button', { name: 'Save' }).click(); await page.waitForTimeout(600);
  const p = await api('/api/v2/prefs');
  check(p.body.usageThresholds.fiveHour === 100, `threshold saved (${p.body.usageThresholds.fiveHour} tokens)`);
  check(await page.locator('.usage-card.over').count() === (u.body.fiveHour.tokens > 100 ? 1 : 0), 'meter flags going over the user’s own threshold');
  const bad = await api('/api/v2/prefs', { usageThresholds: { fiveHour: -5 } });
  check(bad.status === 400, 'invalid threshold refused');

  // Reply endpoint refuses terminals that do not exist; resume refuses running sessions.
  const r = await api('/api/terminals/nope/reply', { text: 'hi' });
  check(r.status === 404, 'reply only goes to terminals Orbit started');
  const idx = await api('/api/index');
  const running = idx.body.sessions.find((s) => s.live && !s.machine);
  if (running) { const rr = await api('/api/terminals', { mode: 'resume', key: running.key }); check(rr.status === 409, 'resuming a running session is refused'); }
  check(idx.body.sessions.every((s) => !(s.live && s.capabilities?.resume)), 'no running session is marked resumable');

  // Theme follows the system by default.
  await page.evaluate(() => localStorage.removeItem('orbit.themePref'));
  for (const scheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme: scheme }); await page.reload(); await page.waitForSelector('.side');
    check(await page.evaluate(() => document.documentElement.dataset.theme) === scheme, `follows a ${scheme} system setting`);
  }

  // Phase 2: projects, project pages, continue with context.
  await page.locator('.side-nav button', { hasText: 'Projects' }).click(); await page.waitForTimeout(600);
  const rowsP = await page.locator('.prow').count();
  check(rowsP >= 3, `Projects lists projects (${rowsP})`);
  await page.locator('.prow-main', { hasText: 'acme-api' }).first().click(); await page.waitForTimeout(1200);
  const tabsP = (await page.locator('.proj-tabs button').allInnerTexts()).map((t) => t.replace(/\s*\d+$/, '').trim());
  check(tabsP.join('|') === 'Overview|Sessions|Files|Memory|Decisions|More', `project tabs: ${tabsP.join(', ')}`);
  check(await page.locator('.crumbs').innerText().then((t) => /Projects\s*›\s*acme-api/.test(t)), 'breadcrumb shows Projects › acme-api');
  // Parity: every 0.5 folder action is on the project page; a session is one click away.
  for (const label of ['New session', 'Shell', 'Show in folder', 'Continue']) check(await page.getByRole('button', { name: label, exact: true }).count() >= 1, `project page offers "${label}"`);
  await page.locator('.srow-main').first().click(); await page.waitForTimeout(900);
  check(!(await page.locator('.page-ws').isHidden()), 'one click from a project opens the session workbench');
  await page.locator('.crumbs button', { hasText: 'acme-api' }).click(); await page.waitForTimeout(800);
  // Continue: a project with a running session recommends going to it and never offers to resume it.
  await page.getByRole('button', { name: 'Continue', exact: true }).click(); await page.waitForTimeout(500);
  const optLabels = await page.locator('.cont-opt b').allInnerTexts();
  check(/Answer|Watch/.test(optLabels[0] ?? '') && /Recommended/.test(optLabels[0] ?? ''), `running session recommended first: ${optLabels[0]?.split('\n')[0]}`);
  const projApi = await api('/api/v2/project?cwd=' + encodeURIComponent((await api('/api/index')).body.projects.find((x) => x.name === 'acme-api').cwd));
  const runningKeys = projApi.body.sessions.filter((x) => x.live).map((x) => x.key);
  check(!projApi.body.continuation.options.some((x) => x.id === 'resume' && runningKeys.includes(x.sessionKey)), 'continue never offers to resume a running session');
  await page.getByRole('button', { name: 'Close' }).click();
  // The brief preview is exactly what is sent.
  await page.locator('.crumbs button', { hasText: 'Projects' }).click(); await page.waitForTimeout(500);
  await page.locator('.prow-main', { hasText: 'marketing-site' }).first().click(); await page.waitForTimeout(1200);
  await page.getByRole('button', { name: 'Continue', exact: true }).click(); await page.waitForTimeout(400);
  await page.getByRole('button', { name: 'Review the summary' }).click(); await page.waitForTimeout(300);
  const box = page.getByLabel('Opening message for the new session');
  const edited = (await box.inputValue()) + '\n\nAlso: keep the hero copy under 12 words.';
  await box.fill(edited);
  let sent = null;
  await page.route('**/api/terminals', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    sent = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'e2e-fake', title: 'x', cwd: sent.cwd, exited: false, createdAt: Date.now() }) });
  });
  await page.getByRole('button', { name: 'Start new session' }).click(); await page.waitForTimeout(500);
  check(sent && sent.mode === 'new' && sent.prompt === edited, 'the new session receives exactly the edited brief');
  await page.unroute('**/api/terminals');

  // ---- Phase 3: History, Settings, privacy, Orbit's copies -------------------------------
  const acme = (await api('/api/index')).body.projects.find((x) => x.name === 'acme-api').cwd;
  await page.locator('.side-nav button', { hasText: 'History' }).click(); await page.waitForTimeout(600);
  const hist = await page.locator('.libnav button').allInnerTexts();
  check(hist.join('|') === 'Search|Timeline|Deleted sessions|Handoffs & plans|Background agents|Memory', `History views: ${hist.join(', ')}`);
  await page.locator('.libnav button', { hasText: 'Deleted sessions' }).click(); await page.waitForTimeout(600);
  const keptRows = await page.locator('.kept-list li').count();
  check(keptRows >= 1, `Deleted sessions lists sessions Claude Code deleted (${keptRows})`);
  // Settings is a page with every section, and the 0.5 Toolkit page lands in Settings › Tools.
  await page.locator('.side-settings').click(); await page.waitForTimeout(500);
  const secs = await page.locator('.settings .libnav button').allInnerTexts();
  check(secs.join('|') === 'Appearance|Notifications|AI summaries|Storage|Privacy|Other tools|Remote machines|Plugins & MCP|Keyboard|About', `Settings sections: ${secs.join(', ')}`);
  for (const sname of secs) { await page.locator('.settings .libnav button', { hasText: new RegExp(`^${sname}$`) }).click(); await page.waitForTimeout(350); }
  check(/not made by or affiliated with Anthropic/.test(await page.locator('.set-page').innerText()), 'About states Orbit is independent of Anthropic');
  // "Don't send to AI": never summarised, nothing from its history in the brief; still searchable (it is local).
  await page.locator('.settings .libnav button', { hasText: /^Privacy$/ }).click(); await page.waitForTimeout(500);
  await page.getByLabel("Don't send acme-api to AI").check(); await page.waitForTimeout(700);
  const after = await api('/api/search?q=rate');
  check(after.body.groups.some((g) => g.cwd === acme), '"Don\'t send to AI" project is still searchable');
  const idx2 = (await api('/api/index')).body;
  const acmeKeys = idx2.sessions.filter((x) => x.cwd === acme).map((x) => x.key);
  check(!acmeKeys.some((k) => idx2.headlines?.[k]), '"Don\'t send to AI" project has no AI summaries shown');
  const pd = (await api('/api/v2/project?cwd=' + encodeURIComponent(acme))).body;
  check(pd.excluded && Object.keys(pd.summaries).length === 0 && !/Where things stand|Files changed|Still open/.test(pd.continuation.brief) && !/Where things stand|Files changed|Still open/.test(pd.continuation.portable), '"Don\'t send to AI" brief (and its portable copy) carries none of its history');
  const sumTry = await api('/api/summaries/run', { keys: acmeKeys });
  check(sumTry.status !== 200 || sumTry.body.added === 0, '"Don\'t send to AI" sessions are never queued for summaries');
  await page.getByLabel("Don't send acme-api to AI").uncheck(); await page.waitForTimeout(700);
  check(!!(await api('/api/v2/project?cwd=' + encodeURIComponent(acme))).body.continuation.brief.match(/Where things stand/), 'switching it off brings its history back into the brief');
  // Deleting Orbit's copies asks first (UI) and is refused without confirmation (API).
  const kept = idx2.sessions.find((x) => x.archive?.state === 'copy');
  const noConfirm = await page.evaluate(async (k) => (await fetch('/api/v2/archive/forget', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-orbit': '1' }, body: JSON.stringify({ keys: [k] }) })).status, kept.key);
  check(noConfirm === 400, 'deleting Orbit\'s copies without confirmation is refused');
  const delBtn = page.locator('.set-plist li', { hasText: kept.cwd.split('/').pop() }).getByRole('button', { name: /Delete Orbit's copies/ });
  await delBtn.click(); await page.waitForTimeout(300);
  check(await page.locator('.set-confirm').count() === 1 && /Claude Code's own files stay/.test(await page.locator('.set-confirm').innerText()), 'the UI confirms first and says Claude Code\'s files stay');
  await page.locator('.set-confirm').getByRole('button', { name: 'Cancel' }).click();
  const transcriptBefore = (await api('/api/session?key=' + encodeURIComponent(kept.key))).body.transcriptPath;
  const del = await api('/api/v2/archive/forget', { keys: [kept.key], confirm: true });
  const afterDel = (await api('/api/session?key=' + encodeURIComponent(kept.key))).body;
  check(del.status === 200 && del.body.sessions === 1 && afterDel.transcriptPath === transcriptBefore && !afterDel.archive, 'delete removes only Orbit\'s copy; Claude Code\'s transcript remains');

  // ---- Phase 4: evidence labels, decisions with sources, version compare ---------------------
  const { applyOps } = await import('../server/versions.js');
  const fsx = await import('node:fs');
  const idx4 = (await api('/api/index')).body;
  const orders = idx4.sessions.find((x) => x.displayTitle === 'Orders endpoint latency');
  const hooks = idx4.sessions.find((x) => x.displayTitle === 'Webhook retry tests');
  const ev = (await api('/api/v2/session/evidence?key=' + encodeURIComponent(orders.key))).body;
  const lab = Object.fromEntries(ev.outcomes.map((x) => [x.text, x]));
  const reg = lab['Added a latency regression test with a 250 ms budget'];
  check(reg?.label === 'verified' && reg.evidence?.cmd === 'npm test -- orders' && reg.evidence.ok, `a claim backed by a passing test run after the last edit is Verified (${reg?.label})`);
  check(lab['Added covering index orders(tenant_id, created_at) INCLUDE (status, total)']?.label === 'reported', 'a claim nothing checks stays Reported');
  const ev2 = (await api('/api/v2/session/evidence?key=' + encodeURIComponent(hooks.key))).body;
  check(ev2.outcomes.find((x) => /integration tests/.test(x.text))?.label === 'needs-review', 'a claim whose last test run failed Needs review');
  check(ev.outcomes.concat(ev2.outcomes).every((x) => x.label !== 'verified' || (x.evidence && x.evidence.ok)), 'no outcome is Verified without a matching passing result');
  // In the UI: labels show, and "see check" jumps to the command in the conversation.
  await page.locator('.side-nav button', { hasText: 'Projects' }).click(); await page.waitForTimeout(500);
  await page.locator('.crumbs button', { hasText: /^Projects$/ }).click(); await page.waitForTimeout(500); // Projects remembers where you were
  await page.locator('.prow-main', { hasText: 'acme-api' }).first().click(); await page.waitForTimeout(1000);
  await page.locator('.proj-tabs button', { hasText: /^Sessions/ }).click(); await page.waitForTimeout(300);
  await page.locator('.srow-main', { hasText: 'Orders endpoint latency' }).first().click(); await page.waitForTimeout(1500);
  const labels = await page.locator('.outcomes .olabel').allInnerTexts();
  check(labels.includes('Verified') && labels.includes('Reported'), `session shows evidence labels (${labels.join(', ')})`);
  await page.locator('.outcomes li', { hasText: 'latency regression test' }).getByRole('button', { name: 'see check' }).click(); await page.waitForTimeout(700);
  const tgt = page.locator('.ev-target');
  check(await tgt.count() === 1 && /npm test -- orders/.test(await tgt.innerText()) && await tgt.isVisible(), '"see check" opens the exact command in the conversation');
  await page.locator('.outcomes li', { hasText: 'covering index' }).getByRole('button', { name: 'Accept' }).click(); await page.waitForTimeout(600);
  const evA = (await api('/api/v2/session/evidence?key=' + encodeURIComponent(orders.key))).body;
  check(evA.outcomes.find((x) => /covering index/.test(x.text))?.label === 'accepted', 'Accept is saved (Orbit remembers your verdict)');
  check(await page.getByRole('button', { name: /^Outline · \d+/ }).count() === 1, 'conversation outline is offered');
  // Decisions: every one shown has a source; the source opens the message.
  const dd = (await api('/api/v2/project/decisions?cwd=' + encodeURIComponent(acme))).body;
  check(dd.decisions.length >= 2 && dd.decisions.every((x) => x.sources.length > 0), `every decision shown links to a source message (${dd.decisions.length} shown, ${dd.unsourced} without source hidden)`);
  await page.locator('.crumbs button', { hasText: 'acme-api' }).click(); await page.waitForTimeout(800);
  await page.locator('.proj-tabs button', { hasText: 'Decisions' }).click(); await page.waitForTimeout(800);
  const row = page.locator('.dec-row', { hasText: 'keyset-based' });
  await row.getByRole('button', { name: 'Accept' }).click(); await page.waitForTimeout(800);
  check(/Accepted/.test(await page.locator('.dec-row', { hasText: 'keyset-based' }).innerText()), 'accepting a decision is saved');
  await page.locator('.dec-row', { hasText: 'keyset-based' }).locator('.dec-src button').first().click(); await page.waitForTimeout(1400);
  check(/keyset-based/.test(await page.locator('.ev-target').innerText().catch(() => '')), 'a decision\'s source opens the message it came from');
  // Version compare equals Claude Code's saved copies byte for byte.
  const vs = (await api('/api/v2/session/versions?key=' + encodeURIComponent(orders.key))).body.versions;
  const file = vs[0].path;
  const cmp = (await api(`/api/v2/session/compare?key=${encodeURIComponent(orders.key)}&path=${encodeURIComponent(file)}&version=1`)).body;
  const sess = (await api('/api/session?key=' + encodeURIComponent(orders.key))).body;
  const fh = path.join(path.dirname(sess.transcriptPath), '..', '..', 'file-history', orders.id);
  const disk1 = fsx.readFileSync(path.join(fh, vs[0].backup), 'utf8'), disk2 = fsx.readFileSync(path.join(fh, vs[1].backup), 'utf8');
  check(cmp.from.text === disk1 && cmp.to.text === disk2 && applyOps(cmp.from.text, cmp.diff.hunks).join('\n') + '\n' === disk2, 'version compare matches Claude Code\'s file history exactly');
  await page.locator('.crumbs button', { hasText: 'acme-api' }).click(); await page.waitForTimeout(800);
  await page.locator('.proj-tabs button', { hasText: /^Sessions/ }).click(); await page.waitForTimeout(300);
  await page.locator('.srow-main', { hasText: 'Orders endpoint latency' }).first().click(); await page.waitForTimeout(1200);
  await page.getByRole('button', { name: 'Changes', exact: true }).click(); await page.waitForTimeout(600);
  await page.getByRole('button', { name: 'Compare with version 2' }).click(); await page.waitForTimeout(700);
  check(await page.locator('.diff .dl.add').count() > 0 && await page.locator('.diff .dl.del').count() > 0, 'the Changes tab shows the line diff');
  await page.getByRole('button', { name: 'Accept version 1' }).click(); await page.waitForTimeout(600);
  check((await api(`/api/v2/session/compare?key=${encodeURIComponent(orders.key)}&path=${encodeURIComponent(file)}&version=1`)).body.accepted?.version === 1, 'accepting a version is saved');
  const ov = await api('/api/v2/overlaps');
  check(ov.status === 200 && Array.isArray(ov.body.overlaps), 'overlap check available');

  // Suggested objectives: one click groups related sessions; "Not related" makes it go away for good.
  await page.locator('.crumbs button', { hasText: 'acme-api' }).click(); await page.waitForTimeout(900);
  await page.locator('.proj-tabs button', { hasText: 'Overview' }).click(); await page.waitForTimeout(600);
  const sug = page.locator('.obj.suggested');
  check(await sug.count() >= 1, 'a suggested objective is offered on the project overview');
  const groupBtn = sug.first().getByRole('button', { name: /^Group as/ });
  const objName = (await groupBtn.innerText()).replace(/^Group as “|”$/g, '');
  await groupBtn.click(); await page.waitForTimeout(900);
  const objs = (await api('/api/v2/project/objectives?cwd=' + encodeURIComponent(acme))).body;
  check(objs.confirmed.some((x) => x.name === objName && x.sessions.length >= 2) && !objs.suggested.some((x) => x.name === objName), `one click confirms the objective (“${objName}”)`);
  check(await page.locator('.obj:not(.suggested)', { hasText: objName }).count() === 1, 'the confirmed objective shows on the overview');
  const dp = (await api('/api/index')).body.projects.find((x) => x.name === 'data-pipeline').cwd;
  const dsug = (await api('/api/v2/project/objectives?cwd=' + encodeURIComponent(dp))).body.suggested[0];
  await api('/api/v2/objectives', { action: 'dismiss', id: dsug.id, cwd: dp, sessions: dsug.sessions });
  check(!(await api('/api/v2/project/objectives?cwd=' + encodeURIComponent(dp))).body.suggested.some((x) => x.id === dsug.id), '"Not related" is remembered');

  // ---- Project search by topic: names first, then projects whose content mentions it ----------------
  await page.goto(link.replace(/\/auth.*/, '/')); await page.waitForSelector('.side');
  await page.locator('.side-nav button', { hasText: 'Projects' }).click(); await page.waitForTimeout(500);
  await page.locator('.crumbs button', { hasText: /^Projects$/ }).click().catch(() => {}); await page.waitForTimeout(400);
  await page.getByLabel('Find a project').fill('redis'); await page.waitForTimeout(1200);
  const ment = await page.locator('.phits .phit').allInnerTexts();
  check(ment.some((t) => /acme-api/.test(t) && /mention/.test(t)) && await page.locator('.phits mark').count() > 0, `typing a topic lists projects that mention it, with the matching line (${ment.length})`);
  const ps = (await api('/api/v2/projects/search?q=redis')).body;
  check(ps.projects[0]?.cwd === acme, 'the project that talks about it most ranks first');
  check(!(await api('/api/v2/projects/search?q=edis')).body.projects.length, 'matches whole words, not the middle of one ("edis" finds nothing)');
  await page.getByLabel('Find a project').fill('acme api'); await page.waitForTimeout(400);
  check(await page.locator('.prow', { hasText: 'acme-api' }).count() >= 1, 'name search matches each word ("acme api" finds acme-api)');
  await page.getByLabel('Find a project').fill('');

  // ---- Phase 5: other tools (Codex read from its files, ChatGPT from an import) -------------------
  const idx5 = (await api('/api/index')).body;
  const cx = idx5.sessions.find((x) => x.displayTitle === 'OpenAPI examples for rate-limit headers');
  check(cx?.provider === 'codex' && cx.origin === 'codex' && !cx.resumable, 'a Codex session is listed, marked Codex, and not resumable');
  check(!idx5.sessions.some((x) => /header names/.test(x.firstPrompt || '')), 'Codex helper threads are not listed as sessions');
  check(idx5.projects.some((x) => x.name === 'Queue research'), 'a Codex project folder shows the name Codex gives it');
  check(idx5.sessions.filter((x) => x.origin === 'chatgpt').length === 3 && !idx5.projects.some((x) => x.origins?.chatgpt), 'imported ChatGPT conversations are listed, but not as a project');
  const res5 = await api('/api/terminals', { mode: 'resume', key: cx.key });
  check(res5.status === 400, `the server refuses to resume a Codex session (${res5.status})`);
  check((await api(`/api/v2/session/compare?key=${encodeURIComponent(cx.key)}&path=x&version=1`)).status === 404, 'no file-version compare for Codex sessions');
  const cev = (await api('/api/v2/session/evidence?key=' + encodeURIComponent(cx.key))).body;
  check(cev.checks?.length === 2 && cev.checks[0].ok === false && cev.checks[1].ok === true, `Codex test runs are read with their real exit codes (${cev.checks?.map((c) => c.ok).join(', ')})`);
  const use5 = (await api('/api/v2/usage')).body;
  check(use5.otherTools?.[0]?.provider === 'codex' && use5.otherTools[0].weekTokens > 0 && !use5.week.byModel.some((m) => /gpt/.test(m.model)), 'Codex tokens are reported beside Claude usage, never added in');
  await page.goto(link.replace(/\/auth.*/, '/')); await page.waitForSelector('.side');
  await page.locator('.side-nav button', { hasText: 'Projects' }).click(); await page.waitForTimeout(500);
  await page.locator('.crumbs button', { hasText: /^Projects$/ }).click().catch(() => {}); await page.waitForTimeout(500);
  await page.locator('.prow-main', { hasText: 'acme-api' }).first().click(); await page.waitForTimeout(1000);
  await page.locator('.proj-tabs button', { hasText: /^Sessions/ }).click(); await page.waitForTimeout(300);
  const crow = page.locator('.srow', { hasText: 'OpenAPI examples for rate-limit headers' }).first();
  check(await crow.count() === 1 && await crow.getByRole('button', { name: 'Resume' }).count() === 0, 'the Codex session row offers no Resume');
  await crow.locator('.srow-main').click(); await page.waitForTimeout(1500);
  await page.getByRole('checkbox', { name: /Show tool calls/ }).check().catch(() => {}); await page.waitForTimeout(400);
  const conv = await page.locator('.spane').innerText().catch(() => '');
  check(/contract tests/.test(conv) && /exec_command/.test(conv), `the Codex conversation reads in the session pane, commands included${/contract tests/.test(conv) && /exec_command/.test(conv) ? '' : ': ' + conv.slice(0, 400).replace(/\n/g, ' / ')}`);
  // Settings › Other tools: Codex switch, ChatGPT import, the capability table.
  await page.goto(link.replace(/\/auth.*/, '/')); await page.waitForSelector('.side');
  await page.evaluate(() => { location.hash = ''; });
  await page.keyboard.press('g'); await page.keyboard.press(','); await page.waitForTimeout(600);
  await page.locator('.libnav button', { hasText: 'Other tools' }).click(); await page.waitForTimeout(600);
  const mtx = await page.locator('.set-matrix tbody tr').allInnerTexts();
  const rowOf = (name) => (mtx.find((t) => t.startsWith(name)) || '').split('\t').slice(1);
  check(rowOf('Codex').length === 6 && rowOf('Codex')[0] === '✓' && rowOf('Codex').slice(1, 5).every((c) => c === '—'), `the table says Codex can be read but not resumed or answered (${rowOf('Codex').join(' ')})`);
  check(rowOf('ChatGPT').filter((c) => c === '✓').length === 1, 'the table says ChatGPT can only be read');
  check(rowOf('Claude Code')[1] === '✓' && rowOf('Claude Code')[2] === '✓', 'the table says Claude Code sessions can be resumed and answered');
  await page.getByRole('checkbox', { name: 'Show Codex sessions' }).click(); await page.waitForTimeout(1200);
  check(!(await api('/api/index')).body.sessions.some((x) => x.origin === 'codex'), 'turning Codex off hides its sessions');
  await page.getByRole('checkbox', { name: 'Show Codex sessions' }).click(); await page.waitForTimeout(1200);
  check((await api('/api/index')).body.sessions.some((x) => x.origin === 'codex'), 'turning it back on shows them again');
  const exp = JSON.stringify([{ id: 'e2e-conv-0001', title: 'Imported in the e2e run', create_time: Date.now() / 1000 - 3600, update_time: Date.now() / 1000 - 3500, current_node: 'b',
    mapping: { a: { id: 'a', parent: null, children: ['b'], message: { author: { role: 'user' }, create_time: Date.now() / 1000 - 3600, content: { content_type: 'text', parts: ['Explain zebrafish regeneration in one line'] } } },
      b: { id: 'b', parent: 'a', children: [], message: { author: { role: 'assistant' }, create_time: Date.now() / 1000 - 3590, content: { content_type: 'text', parts: ['Zebrafish regrow fins and heart tissue from dedifferentiated cells.'] } } } } }]);
  await page.locator('.btn-file input[type=file]').setInputFiles({ name: 'conversations.json', mimeType: 'application/json', buffer: Buffer.from(exp) });
  await page.waitForTimeout(1500);
  check(/4 conversations imported/.test(await page.locator('.set-sec').innerText()), 'choosing an export imports it (3 → 4 conversations)');
  const sr5 = (await api('/api/search?q=zebrafish')).body;
  check((sr5.results || sr5.hits || []).length >= 1 || JSON.stringify(sr5).includes('zebrafish'), 'imported conversations are searchable');
  const byTool = async (t) => (await api(`/api/search?q=zebrafish&tool=${t}`)).body.total;
  check(await byTool('chatgpt') >= 1 && await byTool('claude') === 0 && await byTool('codex') === 0, 'History search filters by tool: zebrafish is only in ChatGPT');
  await page.locator('.side-nav button', { hasText: 'History' }).click(); await page.waitForTimeout(500);
  await page.locator('.libnav button', { hasText: 'Search' }).click(); await page.waitForTimeout(400);
  const toolSel = page.getByRole('combobox', { name: 'Tool' });
  const toolOpts = await toolSel.locator('option').allInnerTexts();
  check(toolOpts.join('|') === 'All tools|Claude Code|Codex|ChatGPT', `History search offers a Tool filter (${toolOpts.join(', ')})`);
  await toolSel.selectOption('chatgpt'); await page.locator('input[aria-label=Search]').fill('zebrafish'); await page.waitForTimeout(900);
  const zr = page.locator('.sres > li');
  check(await zr.count() === 1 && /ChatGPT/.test(await zr.first().locator('.hit-who').allInnerTexts().then((x) => x.join(' '))), 'filtered to ChatGPT, the match shows and its reply is labelled ChatGPT');
  check(/ChatGPT's replies/.test(await page.locator('.seg[aria-label="What to search"]').innerText()), 'the replies filter names ChatGPT while ChatGPT is picked');
  await toolSel.selectOption('claude'); await page.waitForTimeout(900);
  check(await zr.count() === 0 && await page.getByRole('button', { name: 'Search everything instead' }).count() === 1, 'filtered to Claude Code, nothing matches and it offers to search everything');
  await page.getByRole('button', { name: 'Search everything instead' }).click(); await page.waitForTimeout(900);
  check(await toolSel.inputValue() === '' && await zr.count() === 1, 'search everything clears the tool filter');
  await page.locator('input[aria-label=Search]').fill('');
  await page.locator('.side-settings').click(); await page.waitForTimeout(500);
  await page.locator('.libnav button', { hasText: 'Other tools' }).click(); await page.waitForTimeout(600);
  const badImp = await page.evaluate(async () => (await fetch('/api/v2/import/chatgpt', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/octet-stream', 'x-orbit': '1' }, body: 'not an export' })).status);
  check(badImp === 400, 'a file that is not an export is refused with a reason');
  await page.getByRole('button', { name: 'Delete imported' }).first().click(); await page.waitForTimeout(300);
  await page.locator('.set-confirm').getByRole('button', { name: 'Delete imported' }).click(); await page.waitForTimeout(1200);
  check(/Nothing imported yet/.test(await page.locator('.set-sec').innerText()) && !(await api('/api/index')).body.sessions.some((x) => x.origin === 'chatgpt'), 'deleting imported conversations removes them from Orbit');

  check(errors.length === 0, `no script errors${errors.length ? `: ${errors[0]}` : ''}`);
} finally { await browser.close(); server.kill(); }

// ---- First run with zero sessions: describe the work, press Start (2 interactions) ----------------
{
  const fs = await import('node:fs'); const os = await import('node:os');
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-e2e-empty-'));
  for (const d of ['claude', 'orbit', 'desktop']) fs.mkdirSync(path.join(empty, d));
  const PORT2 = PORT + 61;
  const s2 = spawn(process.execPath, ['bin/orbit.js', '--no-open', `--port=${PORT2}`], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(empty, 'claude'), ORBIT_HOME: path.join(empty, 'orbit'), ORBIT_DESKTOP_DIR: path.join(empty, 'desktop'), ORBIT_DEMO: '1' /* never read the real ~/.claude */ } });
  const link2 = await new Promise((res, rej) => {
    let buf = ''; const t = setTimeout(() => rej(new Error('Orbit (empty) did not start')), 30000);
    s2.stdout.on('data', (d) => { buf += d; const m = buf.match(/http:\/\/127\.0\.0\.1:\d+\/auth\?t=\S+/); if (m) { clearTimeout(t); res(m[0]); } });
  });
  const b2 = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const p2 = await b2.newPage({ viewport: { width: 1280, height: 800 } });
    const errs = []; p2.on('pageerror', (e) => errs.push(e.message));
    await p2.goto(link2); await p2.waitForSelector('.side');
    const idx = await p2.evaluate(async () => (await fetch('/api/index', { credentials: 'same-origin' })).json());
    check(idx.sessions.length === 0, 'first run: no sessions');
    check(await p2.locator('.welcome.first').count() === 1, 'first run explains how to start');
    let sent2 = null;
    await p2.route('**/api/terminals', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      sent2 = route.request().postDataJSON();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'e2e-first', title: 'x', cwd: sent2.cwd, exited: false, createdAt: Date.now() }) });
    });
    await p2.getByLabel('What should Claude do?').fill('Make a README for this folder');   // interaction 1
    await p2.getByRole('button', { name: /^Start/ }).click(); await p2.waitForTimeout(500); // interaction 2
    check(sent2?.mode === 'new' && sent2.prompt === 'Make a README for this folder' && sent2.cwd === idx.home, 'first run: an agent starts in 2 interactions (in the home folder)');
    check(await p2.locator('.compose-done').count() === 1, 'first run: says the agent started and how to watch it');
    check(errs.length === 0, `first run: no script errors${errs.length ? `: ${errs[0]}` : ''}`);
  } finally { await b2.close(); s2.kill(); }
}
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
