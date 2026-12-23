import { useEffect, useState } from 'react';
import { api, type UsageReport } from '../api';

/** Compact token count: 2.3M, 840k. */
export const tokens = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

/**
 * Sidebar usage meter. Honest by construction: it shows what you used, scaled against a threshold you
 * set or your own busiest 5 hours this week. It never claims to know Anthropic's limit.
 */
export function UsageMeter() {
  const [u, setU] = useState<UsageReport | null>(null);
  const [open, setOpen] = useState(false);
  const load = () => api.usage().then(setU).catch(() => {});
  useEffect(() => { load(); const t = setInterval(load, 60_000); return () => clearInterval(t); }, []);
  if (!u) return null;
  const fiveScale = u.thresholds.fiveHour || u.fiveHour.busiestThisWeek || 1;
  const fivePct = Math.min(1, u.fiveHour.tokens / fiveScale);
  const weekPct = u.thresholds.week ? Math.min(1, u.week.tokens / u.thresholds.week) : null;
  const top = u.week.byProject[0];
  return (
    <div className="usage">
      <button className={`usage-card ${u.over.fiveHour || u.over.week ? 'over' : ''}`} onClick={() => setOpen((v) => !v)} aria-expanded={open}
        title="Tokens recorded in your sessions. Orbit cannot see Anthropic's limits.">
        <span className="usage-row"><span>Last 5 hours</span><b>{tokens(u.fiveHour.tokens)}</b></span>
        <span className="usage-bar" aria-hidden><i style={{ width: `${fivePct * 100}%` }} /></span>
        <span className="usage-row"><span>This week</span><b>{tokens(u.week.tokens)}</b></span>
        {weekPct != null && <span className="usage-bar week" aria-hidden><i style={{ width: `${weekPct * 100}%` }} /></span>}
        {top && <span className="usage-row faint"><span className="usage-proj">Most: {top.name}</span><span>{Math.round(top.share * 100)}%</span></span>}
      </button>
      {open && <UsageDetail u={u} onClose={() => setOpen(false)} onSaved={load} />}
    </div>
  );
}

function UsageDetail({ u, onClose, onSaved }: { u: UsageReport; onClose: () => void; onSaved: () => void }) {
  const [five, setFive] = useState(u.thresholds.fiveHour ? String(u.thresholds.fiveHour / 1e6) : '');
  const [week, setWeek] = useState(u.thresholds.week ? String(u.thresholds.week / 1e6) : '');
  const [err, setErr] = useState<string | null>(null);
  const num = (v: string) => (v.trim() ? Math.round(Number(v) * 1e6) : null);
  const save = async () => {
    try { await api.setPrefs({ usageThresholds: { fiveHour: num(five), week: num(week) } }); onSaved(); onClose(); }
    catch (e) { setErr((e as Error).message); }
  };
  const max = Math.max(1, ...u.hourly);
  return (
    <>
      <div className="gear-veil" onClick={onClose} />
      <div className="usage-pop" role="dialog" aria-label="Usage">
        <p className="usage-h">Your usage</p>
        <p className="usage-note">{u.note} Cache reads, counted separately: {tokens(u.week.cacheReads)} this week.</p>
        <div className="usage-spark" aria-label="Tokens per hour, last 7 days">{u.hourly.map((v, i) => <i key={i} style={{ height: `${Math.max(2, (v / max) * 100)}%` }} />)}</div>
        <p className="usage-sub">Last 7 days, per hour</p>
        <div className="usage-cols">
          <div><p className="usage-sub">By project, this week</p>{u.week.byProject.map((p) => <p key={p.name} className="usage-row"><span>{p.name}</span><b>{tokens(p.tokens)} · {Math.round(p.share * 100)}%</b></p>)}</div>
          <div><p className="usage-sub">By model</p>{u.week.byModel.map((m) => <p key={m.model} className="usage-row"><span>{m.model}</span><b>{Math.round(m.share * 100)}%</b></p>)}</div>
        </div>
        <p className="usage-sub">Tell me when I go over (million tokens)</p>
        <div className="usage-th">
          <label>5 hours <input inputMode="decimal" value={five} onChange={(e) => setFive(e.target.value)} placeholder="none" /></label>
          <label>Week <input inputMode="decimal" value={week} onChange={(e) => setWeek(e.target.value)} placeholder="none" /></label>
          <button className="primary small" onClick={save}>Save</button>
        </div>
        {err && <p className="usage-err">{err}</p>}
        <p className="usage-note">Without a threshold, the 5-hour bar compares with your own busiest 5 hours this week ({tokens(u.fiveHour.busiestThisWeek)}).</p>
        {u.otherTools?.map((t) => <p key={t.provider} className="usage-other"><b>{t.label}: {tokens(t.weekTokens)} this week.</b> {t.note}</p>)}
      </div>
    </>
  );
}
