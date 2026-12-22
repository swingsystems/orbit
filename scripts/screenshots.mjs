#!/usr/bin/env node
/*
 * Screenshots for the README and landing page, from demo data (never your real sessions).
 *   node scripts/screenshots.mjs [light|dark]
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { chromium } from 'playwright-core';

const scheme = process.argv[2] === 'dark' ? 'dark' : 'light';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const out = path.join(root, 'docs', 'screenshots');
const PORT = 4950 + Math.floor(Math.random() * 40);
const server = spawn(process.execPath, ['bin/orbit.js', '--demo', '--no-open', `--port=${PORT}`], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
const link = await new Promise((res, rej) => {
  let buf = ''; const t = setTimeout(() => rej(new Error('Orbit did not start')), 30000);
  server.stdout.on('data', (d) => { buf += d; const m = buf.match(/http:\/\/127\.0\.0\.1:\d+\/auth\?t=\S+/); if (m) { clearTimeout(t); res(m[0]); } });
});
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await p.emulateMedia({ colorScheme: scheme });
  await p.goto(link); await p.waitForSelector('.side');
  await p.evaluate(() => localStorage.setItem('orbit.welcomed', '1'));
  await p.reload(); await p.waitForSelector('.side'); await p.waitForTimeout(1500);
  const shot = async (name) => { await p.waitForTimeout(500); await p.screenshot({ path: path.join(out, `${name}${scheme === 'dark' ? '-dark' : ''}.jpg`), type: 'jpeg', quality: 82 }); console.log('saved', name); };
  const nav = async (label) => { await p.locator('.side-nav button', { hasText: label }).first().click(); await p.waitForTimeout(800); };
  await shot('now');
  await nav('Projects'); await shot('projects');
  await p.locator('.prow-main', { hasText: 'acme-api' }).first().click(); await p.waitForTimeout(1200); await shot('project');
  await p.locator('.crumbs button', { hasText: 'Projects' }).click(); await p.waitForTimeout(500);
  await p.locator('.prow-main', { hasText: 'marketing-site' }).first().click(); await p.waitForTimeout(1200);
  await p.getByRole('button', { name: 'Continue', exact: true }).click(); await p.waitForTimeout(400);
  await p.getByRole('button', { name: 'Review the summary' }).click(); await p.waitForTimeout(400); await shot('continue');
  await p.getByRole('button', { name: 'Close' }).click();
  await nav('History'); await p.locator('.libnav button', { hasText: /^Search$/ }).click(); await p.locator('input[aria-label=Search]').fill('rate limit'); await p.waitForTimeout(900); await shot('history');
  await p.locator('.libnav button', { hasText: 'Deleted sessions' }).click(); await p.waitForTimeout(700); await shot('kept');
  await p.locator('.side-settings').click(); await p.locator('.settings .libnav button', { hasText: /^Privacy$/ }).click(); await p.waitForTimeout(700); await shot('settings');
} finally { await browser.close(); server.kill(); }
