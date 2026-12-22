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
  check(tabsP.join('|') === 'Overview|Conversations|Outputs|Knowledge|Decisions|More', `project tabs: ${tabsP.join(', ')}`);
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
  check(hist.join('|') === 'Find|Timeline|Kept by Orbit|Notes and plans|Background and cloud|What Claude knows', `History views: ${hist.join(', ')}`);
  await page.locator('.libnav button', { hasText: 'Kept by Orbit' }).click(); await page.waitForTimeout(600);
  const keptRows = await page.locator('.kept-list li').count();
  check(keptRows >= 1, `Kept by Orbit lists conversations Claude Code deleted (${keptRows})`);
  // Settings is a page with every section, and the 0.5 Toolkit page lands in Settings › Tools.
  await page.locator('.side-settings').click(); await page.waitForTimeout(500);
  const secs = await page.locator('.settings .libnav button').allInnerTexts();
  check(secs.join('|') === 'Appearance|Notifications|AI summaries|Storage|Privacy|Other computers|Tools|Keyboard|About', `Settings sections: ${secs.join(', ')}`);
  for (const sname of secs) { await page.locator('.settings .libnav button', { hasText: new RegExp(`^${sname}$`) }).click(); await page.waitForTimeout(350); }
  check(/not made by or affiliated with Anthropic/.test(await page.locator('.set-page').innerText()), 'About states Orbit is independent of Anthropic');
  // Privacy: a private project never appears in search, summaries or the brief.
  const srchBefore = await api('/api/search?q=rate');
  check(srchBefore.body.groups.some((g) => g.cwd === acme), 'before: search finds acme-api');
  await page.locator('.settings .libnav button', { hasText: /^Privacy$/ }).click(); await page.waitForTimeout(500);
  await page.getByLabel('Keep acme-api private').check(); await page.waitForTimeout(700);
  const after = await api('/api/search?q=rate');
  check(!after.body.groups.some((g) => g.cwd === acme), 'private project left out of search results');
  const idx2 = (await api('/api/index')).body;
  const acmeKeys = idx2.sessions.filter((x) => x.cwd === acme).map((x) => x.key);
  check(!acmeKeys.some((k) => idx2.headlines?.[k]), 'private project has no AI summaries shown');
  const pd = (await api('/api/v2/project?cwd=' + encodeURIComponent(acme))).body;
  check(pd.excluded && Object.keys(pd.summaries).length === 0 && !/Where things stand|Files changed|Still open/.test(pd.continuation.brief), 'private project brief carries none of its history');
  const sumTry = await api('/api/summaries/run', { keys: acmeKeys });
  check(sumTry.status !== 200 || sumTry.body.added === 0, 'private project sessions are never queued for summaries');
  await page.getByLabel('Keep acme-api private').uncheck(); await page.waitForTimeout(700);
  check((await api('/api/search?q=rate')).body.groups.some((g) => g.cwd === acme), 'making it public again restores search');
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
