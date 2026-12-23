#!/usr/bin/env node
/*
 * UI audit: opens every page of Orbit (demo data) in Chrome via Playwright, in dark and light, at desktop,
 * laptop and phone sizes. Saves screenshots and checks for defects people notice:
 *   overflow (page scrolls sideways), cut-off text, overlapping text, low contrast, tiny tap targets,
 * and how consistent the design system is (font families, sizes, radii, colours in use).
 *
 *   npm run audit:ui -- [outdir]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const OUT = path.resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) || 'ui-audit');
fs.mkdirSync(OUT, { recursive: true });
const PORT = 4820 + Math.floor(Math.random() * 60);
const SIZES = [{ name: 'desktop', width: 1440, height: 900 }, { name: 'laptop', width: 1280, height: 760 }, { name: 'phone', width: 390, height: 844 }];
const THEMES = ['dark', 'light'];

// Each view: how to get there from a fresh page.
const VIEWS = [
  { name: 'now', go: async (p) => nav(p, 'Now') },
  { name: 'projects-list', go: async (p) => nav(p, 'Projects') },
  { name: 'projects-search-topic', go: async (p) => { await nav(p, 'Projects'); await p.locator('.crumbs button', { hasText: /^Projects$/ }).click().catch(() => {}); await p.getByLabel('Find a project').fill('redis'); await p.waitForTimeout(900); } },
  { name: 'project-overview', go: async (p) => openProj(p, 'acme-api') },
  { name: 'project-objective', go: async (p) => { await openProj(p, 'acme-api'); await p.locator('.obj.suggested').first().scrollIntoViewIfNeeded(); } },
  { name: 'project-conversations', go: async (p) => { await openProj(p, 'acme-api'); await projTab(p, 'Sessions'); } },
  { name: 'project-outputs', go: async (p) => { await openProj(p, 'acme-api'); await projTab(p, 'Files'); } },
  { name: 'project-knowledge', go: async (p) => { await openProj(p, 'acme-api'); await projTab(p, 'Memory'); } },
  { name: 'project-decisions', go: async (p) => { await openProj(p, 'acme-api'); await projTab(p, 'Decisions'); } },
  { name: 'project-more', go: async (p) => { await openProj(p, 'acme-api'); await projTab(p, 'More'); } },
  { name: 'project-continue', go: async (p) => { await openProj(p, 'data-pipeline'); await p.getByRole('button', { name: 'Continue', exact: true }).click(); await p.waitForTimeout(500); } },
  { name: 'session', go: async (p) => { await openProj(p, 'acme-api'); await p.locator('.srow-main', { hasText: 'Rate limits for tenants' }).first().click(); await p.waitForTimeout(1200); } },
  { name: 'session-evidence', go: async (p) => { await openProj(p, 'acme-api'); await projTab(p, 'Sessions'); await p.locator('.srow-main', { hasText: 'Orders endpoint latency' }).first().click(); await p.waitForTimeout(1500); await p.getByRole('button', { name: /^Outline/ }).click(); await p.waitForTimeout(300); } },
  { name: 'session-compare', go: async (p) => { await openProj(p, 'acme-api'); await projTab(p, 'Sessions'); await p.locator('.srow-main', { hasText: 'Orders endpoint latency' }).first().click(); await p.waitForTimeout(1200); await p.getByRole('button', { name: 'Changes', exact: true }).click(); await p.waitForTimeout(600); await p.getByRole('button', { name: 'Compare with version 2' }).click(); await p.waitForTimeout(700); } },
  { name: 'session-changes', go: async (p) => { await openProj(p, 'acme-api'); await p.locator('.srow-main', { hasText: 'Orders endpoint latency' }).first().click(); await p.waitForTimeout(1200); await p.getByRole('button', { name: 'Changes', exact: true }).click(); await p.waitForTimeout(600); } },
  { name: 'lib-find', go: async (p) => { await lib(p, 'Search'); await p.locator('input[aria-label=Search]').fill('redis'); await p.waitForTimeout(700); } },
  { name: 'lib-timeline', go: async (p) => lib(p, 'Timeline') },
  { name: 'lib-notes', go: async (p) => lib(p, 'Handoffs & plans') },
  { name: 'lib-kept', go: async (p) => lib(p, 'Deleted sessions') },
  { name: 'lib-agents', go: async (p) => lib(p, 'Background agents') },
  { name: 'lib-knows', go: async (p) => lib(p, 'Memory') },
  ...['Appearance', 'Notifications', 'AI summaries', 'Storage', 'Privacy', 'Remote machines', 'Plugins & MCP', 'Keyboard', 'About'].map((sec) => ({
    name: `settings-${sec.toLowerCase().replace(/\s+/g, '-')}`, go: async (p) => { await p.locator('.side-settings').click(); await p.waitForTimeout(300); await p.locator('.settings .libnav button', { hasText: new RegExp(`^${sec}$`) }).click(); await p.waitForTimeout(700); },
  })),
  { name: 'usage-detail', go: async (p) => { await nav(p, 'Now'); await p.locator('.usage-card').click(); await p.waitForTimeout(400); } },
  { name: 'palette', go: async (p) => { await nav(p, 'Now'); await p.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k'); await p.waitForTimeout(300); await p.keyboard.type('rate'); await p.waitForTimeout(400); } },
  { name: 'settings-other-tools', go: async (p) => { await p.locator('.side-settings').click(); await p.waitForTimeout(300); await p.locator('.settings .libnav button', { hasText: /^Other tools$/ }).click(); await p.waitForTimeout(700); } },
  { name: 'session-codex', go: async (p) => { await openProj(p, 'acme-api'); await projTab(p, 'Sessions'); await p.locator('.srow-main', { hasText: 'OpenAPI examples for rate-limit headers' }).first().click(); await p.waitForTimeout(1200); } },
  { name: 'lib-find-tool', go: async (p) => { await lib(p, 'Search'); await p.getByRole('combobox', { name: 'Tool' }).selectOption('chatgpt'); await p.locator('input[aria-label=Search]').fill('SKIP LOCKED'); await p.waitForTimeout(700); } },
  { name: 'lib-find-chatgpt', go: async (p) => { await lib(p, 'Search'); await p.locator('input[aria-label=Search]').fill('SKIP LOCKED'); await p.waitForTimeout(700); } },
  { name: 'privacy-confirm', go: async (p) => { await p.locator('.side-settings').click(); await p.waitForTimeout(300); await p.locator('.settings .libnav button', { hasText: /^Privacy$/ }).click(); await p.waitForTimeout(600); await p.locator('.set-plist button', { hasText: "Delete Orbit's copies" }).first().click(); await p.waitForTimeout(300); } },
];
async function nav(p, label) { await p.locator('.side-nav button', { hasText: label }).first().click(); await p.waitForTimeout(700); }
async function openProj(p, name) { await nav(p, 'Projects'); await p.locator('.prow-main', { hasText: name }).first().click(); await p.waitForTimeout(1000); }
async function projTab(p, label) { await p.locator('.proj-tabs button', { hasText: label }).first().click(); await p.waitForTimeout(500); }
async function lib(p, label) { await nav(p, 'History'); await p.locator('.libnav button', { hasText: new RegExp(`^${label}$`) }).click(); await p.waitForTimeout(900); }

/** Runs inside the page: find defects and collect design-system usage. */
function inspect() {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0.05 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth; };
  const label = (el) => (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  const where = (el) => { const c = el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''; return el.tagName.toLowerCase() + c; };
  const rgb = (c) => { const m = c.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/); return m ? [+m[1], +m[2], +m[3], m[4] == null ? 1 : +m[4]] : null; };
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c && c[3] > 0.6) return c; if (getComputedStyle(e).backgroundImage !== 'none') return null; } return rgb(getComputedStyle(document.body).backgroundColor); };
  // Only text a person can actually see: not covered by an overlay such as the ⌘K palette or a panel.
  const onTop = (el) => { const r = el.getBoundingClientRect(); const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2)), y = Math.min(innerHeight - 1, Math.max(0, r.top + Math.min(r.height / 2, 8))); const hit = document.elementFromPoint(x, y); return !!hit && (hit === el || el.contains(hit) || hit.contains(el)); };
  const texts = [...document.querySelectorAll('body *')].filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && vis(el) && onTop(el));
  const issues = [];
  if (document.documentElement.scrollWidth > innerWidth + 1) issues.push({ kind: 'page scrolls sideways', detail: `${document.documentElement.scrollWidth}px wide in a ${innerWidth}px window` });
  for (const el of texts) {
    const s = getComputedStyle(el);
    if (el.scrollWidth > el.clientWidth + 2 && (s.overflow === 'hidden' || s.overflowX === 'hidden') && s.textOverflow !== 'ellipsis' && !/-webkit-box/.test(s.display)) issues.push({ kind: 'text cut off', at: where(el), text: label(el) });
    const fg = rgb(s.color), bg = bgOf(el);
    if (fg && bg && fg[3] > 0.5) {
      const a = lum(fg), b = lum(bg), ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const big = parseFloat(s.fontSize) >= 18.6 || (parseFloat(s.fontSize) >= 14 && +s.fontWeight >= 700);
      if (ratio < (big ? 3 : 4.5) && !el.closest('[disabled],:disabled,.xterm')) issues.push({ kind: 'low contrast', at: where(el), text: label(el), detail: `${ratio.toFixed(2)}:1` });
    }
  }
  // Overlapping text boxes (ignores parent/child pairs).
  const boxes = texts.slice(0, 500).map((el) => ({ el, r: el.getBoundingClientRect() }));
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
    // Menus, dialogs and the palette sit over the page on purpose; rows scrolling under a sticky footer are normal.
    const layer = (el) => el.closest('[role=menu],[role=dialog],.palette,.gear-menu,.panel,.drawer,.modal');
    if (layer(a.el) !== layer(b.el)) continue;
    const scroller = (el) => { for (let e = el.parentElement; e; e = e.parentElement) { const o = getComputedStyle(e).overflowY; if (o === 'auto' || o === 'scroll') return e; } return null; };
    if (layer(a.el) && scroller(a.el) !== scroller(b.el)) continue;
    // Compare the actual line boxes: a wrapped inline element's outer box is not where its text is.
    // Only the part of each line a person can see: text scrolled out of a scrolling box is clipped away.
    const visible = (el) => {
      const clips = [];
      for (let e = el.parentElement; e; e = e.parentElement) { const s = getComputedStyle(e); if (s.overflowY !== 'visible' || s.overflowX !== 'visible') clips.push(e.getBoundingClientRect()); }
      return [...el.getClientRects()].map((r) => clips.reduce((c, k) => ({ left: Math.max(c.left, k.left), right: Math.min(c.right, k.right), top: Math.max(c.top, k.top), bottom: Math.min(c.bottom, k.bottom) }), { left: r.left, right: r.right, top: r.top, bottom: r.bottom })).filter((r) => r.right > r.left && r.bottom > r.top);
    };
    const hit = visible(a.el).some((ra) => visible(b.el).some((rb) => Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left) > 4 && Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top) > 4));
    if (hit && getComputedStyle(a.el).position !== 'fixed' && getComputedStyle(b.el).position !== 'fixed') issues.push({ kind: 'text overlaps', at: `${where(a.el)} × ${where(b.el)}`, text: `${label(a.el)} | ${label(b.el)}` });
  }
  if (innerWidth < 500) for (const el of document.querySelectorAll('button, a, [role=button], input, select')) {
    const r = el.getBoundingClientRect();
    if (vis(el) && (r.height < 28 || r.width < 28) && label(el)) issues.push({ kind: 'tap target too small', at: where(el), text: label(el), detail: `${Math.round(r.width)}×${Math.round(r.height)}` });
  }
  const sys = { fonts: {}, sizes: {}, radii: {}, colors: {}, weights: {} };
  const bump = (m, k) => { m[k] = (m[k] || 0) + 1; };
  for (const el of texts) { const s = getComputedStyle(el); bump(sys.fonts, s.fontFamily.split(',')[0].replace(/["']/g, '').trim()); bump(sys.sizes, s.fontSize); bump(sys.weights, s.fontWeight); bump(sys.colors, s.color); }
  for (const el of document.querySelectorAll('body *')) { const s = getComputedStyle(el); if (vis(el) && s.borderRadius !== '0px' && (s.borderStyle !== 'none' || rgb(s.backgroundColor)?.[3] > 0)) bump(sys.radii, s.borderRadius.split(' ')[0]); }
  return { issues, sys };
}

const server = spawn(process.execPath, ['bin/orbit.js', '--demo', '--no-open', `--port=${PORT}`], { cwd: path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), stdio: ['ignore', 'pipe', 'pipe'] });
const link = await new Promise((res, rej) => {
  let buf = ''; const t = setTimeout(() => rej(new Error('Orbit did not start')), 30000);
  server.stdout.on('data', (d) => { buf += d; const m = buf.match(/http:\/\/127\.0\.0\.1:\d+\/auth\?t=\S+/); if (m) { clearTimeout(t); res(m[0]); } });
});

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = [];
const total = { fonts: {}, sizes: {}, radii: {}, colors: {}, weights: {} };
try {
  const ctx = await browser.newContext({ viewport: SIZES[0] });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(link); await page.waitForSelector('.side');
  for (const theme of THEMES) for (const size of SIZES) for (const v of VIEWS) {
    await page.setViewportSize({ width: size.width, height: size.height });
    await page.evaluate((t) => { localStorage.clear(); localStorage.setItem('orbit.themePref', t); localStorage.setItem('orbit.page', 'board'); }, theme);
    await page.reload(); await page.waitForSelector('.side'); await page.waitForTimeout(900);
    let failed = null;
    try { await v.go(page); } catch (e) { failed = e.message.split('\n')[0]; }
    const file = `${v.name}-${theme}-${size.name}.png`;
    await page.screenshot({ path: path.join(OUT, file) });
    const r = failed ? { issues: [{ kind: 'could not open', detail: failed }], sys: null } : await page.evaluate(inspect);
    if (r.sys) for (const k of Object.keys(total)) for (const [x, n] of Object.entries(r.sys[k])) total[k][x] = (total[k][x] || 0) + n;
    report.push({ view: v.name, theme, size: size.name, file, issues: r.issues });
    process.stdout.write(`${r.issues.length ? '✗' : '✓'} ${v.name} ${theme} ${size.name}${r.issues.length ? ` · ${r.issues.length} issue(s)` : ''}\n`);
  }
  if (errors.length) report.push({ view: 'console', issues: errors.map((e) => ({ kind: 'script error', detail: e })) });
} finally { await browser.close(); server.kill(); }

// Summary: defects grouped by kind and where, plus design-system spread.
const byKind = {};
for (const r of report) for (const i of r.issues) {
  const k = `${i.kind} · ${i.at ?? ''}`.trim();
  (byKind[k] ??= { kind: i.kind, at: i.at, views: new Set(), sample: i.text ?? i.detail ?? '' }).views.add(`${r.view}/${r.theme}/${r.size}`);
}
const lines = ['# Orbit UI audit', '', `${report.length} screens checked. ${report.filter((r) => r.issues.length).length} with issues.`, '', '## Defects', ''];
for (const d of Object.values(byKind).sort((a, b) => b.views.size - a.views.size)) lines.push(`- **${d.kind}** ${d.at ? `\`${d.at}\`` : ''} on ${d.views.size} screen(s), e.g. ${[...d.views][0]}${d.sample ? ` — “${d.sample}”` : ''}`);
const top = (m, n = 12) => Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k} (${v})`).join(', ');
lines.push('', '## Design system in use', '',
  `- Font families: ${Object.keys(total.fonts).length} — ${top(total.fonts)}`,
  `- Font sizes: ${Object.keys(total.sizes).length} — ${top(total.sizes, 20)}`,
  `- Font weights: ${Object.keys(total.weights).length} — ${top(total.weights)}`,
  `- Corner radii: ${Object.keys(total.radii).length} — ${top(total.radii, 20)}`,
  `- Text colours: ${Object.keys(total.colors).length}`);
fs.writeFileSync(path.join(OUT, 'report.md'), lines.join('\n') + '\n');
fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ report, total }, null, 2));
console.log(`\n${lines.slice(2).join('\n')}\n\nScreenshots and report: ${OUT}`);

// --strict (CI): fail on any defect not covered by a documented exception.
// Exceptions: timeline bars are a chart, not buttons; links inside sentences follow normal text size.
const EXCEPT = [/tap target too small · button\.tl-span/, /tap target too small · a$/];
if (process.argv.includes('--strict')) {
  const bad = Object.keys(byKind).filter((k) => !EXCEPT.some((re) => re.test(k)));
  if (bad.length) { console.error(`\n${bad.length} defect type(s) outside documented exceptions:\n- ${bad.join('\n- ')}`); process.exit(1); }
}
