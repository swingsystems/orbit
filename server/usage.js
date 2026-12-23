/*
 * Usage, honestly. Orbit sums the token counts Claude Code records in each conversation, by hour and
 * model. It does not know Anthropic's limits, so it never says "% remaining": it shows what you used,
 * where it went, and how it compares with your own busiest stretch or a threshold you set.
 *
 * "Tokens" = input + output + cache writes. Cache reads are reported separately: they are usually
 * far larger and cheaper, and mixing them in would make every number look alarming.
 */

const HOUR = 3600000;

export function usageReport(sessions, { now = Date.now(), thresholds = {}, names = new Map() } = {}) {
  const nowH = Math.floor(now / HOUR);
  const weekStart = nowH - 167;
  const hourly = new Array(168).fill(0);
  let fiveHour = 0, fiveHourCache = 0, week = 0, weekCache = 0;
  const byProject = new Map(), byModel = new Map(), fiveBySession = new Map();

  for (const s of sessions) {
    for (const [h, model, t, cr] of s.usage || []) {
      if (h < weekStart || h > nowH) continue;
      hourly[h - weekStart] += t;
      week += t; weekCache += cr;
      const proj = s.cwd || '';
      byProject.set(proj, (byProject.get(proj) || 0) + t);
      const m = (model || 'unknown').replace(/^claude-/, '');
      byModel.set(m, (byModel.get(m) || 0) + t);
      if (h > nowH - 5) { fiveHour += t; fiveHourCache += cr; fiveBySession.set(s.key, (fiveBySession.get(s.key) || 0) + t); }
    }
  }
  // Your busiest 5-hour stretch this week: a scale from your own habits, not a provider limit.
  let busiest = 0, run = 0;
  for (let i = 0; i < hourly.length; i++) { run += hourly[i] - (i >= 5 ? hourly[i - 5] : 0); busiest = Math.max(busiest, run); }

  const share = (m, total) => [...m].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 6)
    .map(([k, v]) => ({ key: k, tokens: v, share: total ? v / total : 0 }));
  const titles = new Map(sessions.map((s) => [s.key, s.displayTitle]));
  return {
    unit: 'tokens', note: 'Input, output and cache-write tokens recorded in your conversations. Orbit cannot see Anthropic\'s limits.',
    fiveHour: { tokens: fiveHour, cacheReads: fiveHourCache, busiestThisWeek: busiest,
      bySession: share(fiveBySession, fiveHour).map((x) => ({ ...x, title: titles.get(x.key) || x.key })) },
    week: { tokens: week, cacheReads: weekCache,
      byProject: share(byProject, week).map((x) => ({ ...x, cwd: x.key || null, name: names.get(x.key) || (x.key ? x.key.split(/[\\/]/).filter(Boolean).pop() : 'No folder') })),
      byModel: share(byModel, week).map((x) => ({ model: x.key, tokens: x.tokens, share: x.share })) },
    hourly,
    thresholds: { fiveHour: thresholds.fiveHour ?? null, week: thresholds.week ?? null },
    over: {
      fiveHour: thresholds.fiveHour ? fiveHour > thresholds.fiveHour : false,
      week: thresholds.week ? week > thresholds.week : false,
    },
  };
}
