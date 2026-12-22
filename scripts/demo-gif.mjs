#!/usr/bin/env node
/*
 * Record docs/demo.gif: a short tour of Orbit on demo data (never your real sessions). Needs ffmpeg.
 *   node scripts/demo-gif.mjs
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-gif-'));
const PORT = 4990 + Math.floor(Math.random() * 9);
const server = spawn(process.execPath, ['bin/orbit.js', '--demo', '--no-open', `--port=${PORT}`], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
const link = await new Promise((res, rej) => {
  let buf = ''; const t = setTimeout(() => rej(new Error('Orbit did not start')), 30000);
  server.stdout.on('data', (d) => { buf += d; const m = buf.match(/http:\/\/127\.0\.0\.1:\d+\/auth\?t=\S+/); if (m) { clearTimeout(t); res(m[0]); } });
});
const W = 1280, H = 800;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const frames = []; // Chrome's own screencast (no extra downloads): { file, t }
try {
  // Sign in and skip the welcome card outside the recording.
  const pre = await browser.newContext({ viewport: { width: W, height: H } });
  const p0 = await pre.newPage(); await p0.goto(link); await p0.waitForSelector('.side');
  const state = await pre.storageState(); await pre.close();
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, colorScheme: 'light', storageState: state });
  await ctx.addInitScript(() => { try { localStorage.setItem('orbit.welcomed', '1'); } catch {} });
  const p = await ctx.newPage();
  const cdp = await ctx.newCDPSession(p);
  cdp.on('Page.screencastFrame', async (f) => {
    const file = path.join(tmp, `f${String(frames.length).padStart(5, '0')}.jpg`);
    fs.writeFileSync(file, Buffer.from(f.data, 'base64'));
    frames.push({ file, t: f.metadata.timestamp });
    await cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
  });
  const wait = (ms) => p.waitForTimeout(ms);
  const click = async (loc, ms = 900) => { await loc.hover(); await wait(250); await loc.click(); await wait(ms); };
  await p.goto(`http://127.0.0.1:${PORT}/`); await p.waitForSelector('.side'); await wait(800);
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
  await wait(2600);   // Now
  await click(p.locator('.side-nav button', { hasText: 'Projects' }), 1600);
  await click(p.locator('.prow-main', { hasText: 'acme-api' }).first(), 2200);
  for (const t of ['Conversations', 'Outputs', 'Knowledge']) await click(p.locator('.proj-tabs button', { hasText: t }).first(), 1300);
  await click(p.locator('.crumbs button', { hasText: 'Projects' }), 800);
  await click(p.locator('.prow-main', { hasText: 'marketing-site' }).first(), 1400);
  await click(p.getByRole('button', { name: 'Continue', exact: true }), 1600);
  await click(p.getByRole('button', { name: 'Review the summary' }), 2600);
  await click(p.getByRole('button', { name: 'Close' }), 600);
  await click(p.locator('.side-nav button', { hasText: 'History' }), 600);
  await click(p.locator('.libnav button', { hasText: /^Find$/ }), 400);
  await p.locator('input[aria-label=Search]').pressSequentially('rate limit', { delay: 90 }); await wait(2000);
  await click(p.locator('.libnav button', { hasText: 'Kept by Orbit' }), 1800);
  await click(p.locator('.side-settings'), 500);
  await click(p.locator('.settings .libnav button', { hasText: /^Privacy$/ }), 2200);
  await p.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k'); await wait(500);
  await p.keyboard.type('webhook', { delay: 90 }); await wait(1800);
  await p.keyboard.press('Escape'); await click(p.locator('.side-nav button', { hasText: 'Now' }), 1500);
  await cdp.send('Page.stopScreencast');
  frames.push({ file: frames[frames.length - 1].file, t: frames[frames.length - 1].t + 1.5 }); // hold the last frame
  await ctx.close();
} finally { await browser.close(); server.kill(); }

const out = path.join(root, 'docs', 'demo.gif');
// Frames arrive only when the screen changes; keep each on screen until the next one.
const list = path.join(tmp, 'frames.txt');
fs.writeFileSync(list, frames.slice(0, -1).map((f, i) => `file '${f.file}'\nduration ${Math.max(0.02, frames[i + 1].t - f.t).toFixed(3)}`).join('\n') + `\nfile '${frames[frames.length - 1].file}'\n`);
const video = path.join(tmp, 'tour.mp4');
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-vf', 'fps=20,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p', video]);
const pal = path.join(tmp, 'pal.png');
const vf = 'fps=10,scale=960:-1:flags=lanczos';
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', video, '-vf', `${vf},palettegen=stats_mode=diff`, pal]);
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', video, '-i', pal, '-lavfi', `${vf}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`, out]);
fs.rmSync(tmp, { recursive: true, force: true });
console.log('saved', out, `${(fs.statSync(out).size / 1e6).toFixed(1)} MB`);
