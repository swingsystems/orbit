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

  check(errors.length === 0, `no script errors${errors.length ? `: ${errors[0]}` : ''}`);
} finally { await browser.close(); server.kill(); }
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
