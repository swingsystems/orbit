import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Session } from '../api';
import { useOrbit } from '../ctx';
import { SessionTip } from '../components/bits';
import { Clip } from '../components/Clip';
import { usd } from '../util';

const DAY = 86400000;
const RANGES = [7, 14, 30] as const;

/** Swimlane per folder, sessions as blocks across days. Answers "what did Claude do this week, and where". */
export function Timeline() {
  const o = useOrbit();
  const [days, setDays] = useState<(typeof RANGES)[number]>(14);
  const [hover, setHover] = useState<{ s: Session; x: number; y: number } | null>(null);

  const end = startOfDay(Date.now()) + DAY;
  const start = end - days * DAY;
  const span = end - start;

  const lanes = useMemo(() => {
    const by = new Map<string, Session[]>();
    for (const s of o.data.sessions) {
      if (s.lastActiveAt < start || !s.lastActiveAt) continue;
      const k = s.cwd ?? '(no folder)';
      if (!by.has(k)) by.set(k, []);
      by.get(k)!.push(s);
    }
    return [...by.entries()]
      .map(([cwd, items]) => ({
        cwd, name: cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd, items,
        cost: items.reduce((a, s) => a + (s.costUSD || 0), 0),
        last: Math.max(...items.map((s) => s.lastActiveAt)),
      }))
      .sort((a, b) => b.last - a.last);
  }, [o.data.sessions, start]);

  const ticks = Array.from({ length: days }, (_, i) => start + i * DAY);
  const pct = (t: number) => ((Math.min(end, Math.max(start, t)) - start) / span) * 100;
  const nowPct = pct(Date.now());
  const total = lanes.reduce((a, l) => a + l.items.length, 0);

  return (
    <div className="timeline">
      <header className="tl-head">
        <div>
          <h1>Timeline</h1>
          <p className="dim">{total} sessions in {lanes.length} folders over the last {days} days. Thin line = session span, beads = hours you were active. Hover for details, click to open.</p>
        </div>
        <div className="seg">
          {RANGES.map((r) => <button key={r} className={days === r ? 'on' : ''} onClick={() => setDays(r)}>{r} days</button>)}
        </div>
      </header>
      <div className="tl-grid">
        <div className="tl-axis">
          <div className="tl-label" />
          <div className="tl-track">
            {ticks.map((t, i) => {
              const d = new Date(t);
              const weekend = d.getDay() === 0 || d.getDay() === 6;
              return (
                <span key={t} className={`tl-tick ${weekend ? 'wknd' : ''}`} style={{ left: `${(i / days) * 100}%`, width: `${100 / days}%` }}>
                  {days <= 14 || i % 3 === 0 ? d.toLocaleDateString(undefined, days <= 7 ? { weekday: 'short', day: 'numeric' } : { month: 'short', day: 'numeric' }) : ''}
                </span>
              );
            })}
          </div>
        </div>
        <div className="tl-lanes">
          {lanes.map((l) => (
            <div key={l.cwd} className="tl-lane">
              <button className="tl-label" onClick={() => o.openProject(l.cwd)} title={l.cwd}>
                <Clip text={l.name} />
                <span className="dim small">{l.items.length} · {usd(l.cost)}</span>
              </button>
              <div className="tl-track">
                {ticks.map((t, i) => <span key={t} className={`tl-col ${[0, 6].includes(new Date(t).getDay()) ? 'wknd' : ''}`} style={{ left: `${(i / days) * 100}%`, width: `${100 / days}%` }} />)}
                <span className="tl-now" style={{ left: `${nowPct}%` }} />
                {l.items.map((s) => {
                  const a = pct(Math.max(s.startedAt || s.lastActiveAt, start));
                  const b = pct(s.lastActiveAt);
                  const hrs = (s.activeHours ?? []).filter((h) => h * 3600000 >= start - 3600000);
                  const hourW = (3600000 / span) * 100;
                  const tip = {
                    onMouseEnter: (e: React.MouseEvent) => setHover({ s, x: e.clientX, y: e.clientY }),
                    onMouseMove: (e: React.MouseEvent) => setHover({ s, x: e.clientX, y: e.clientY }),
                    onMouseLeave: () => setHover(null),
                    onClick: () => o.openSession(s),
                  };
                  return (
                    <span key={s.key} className={`tl-sess o-${s.origin} ${s.live ? 'live' : ''}`}>
                      <button className="tl-span" style={{ left: `${a}%`, width: `max(7px, ${b - a}%)` }} {...tip} aria-label={s.displayTitle} />
                      {hrs.length ? hrs.map((h) => (
                        <button key={h} className="tl-bead" tabIndex={-1} style={{ left: `${pct(h * 3600000)}%`, width: `max(5px, ${hourW}%)` }} {...tip} aria-hidden />
                      )) : <button className="tl-bead solo" tabIndex={-1} style={{ left: `${a}%`, width: `max(7px, ${b - a}%)` }} {...tip} aria-hidden />}
                    </span>
                  );
                })}
              </div>
            </div>
          ))}
          {lanes.length === 0 && <p className="dim pad">No sessions in the last {days} days.</p>}
        </div>
      </div>
      <footer className="tl-legend">
        <span><i className="sw o-cli" /> Terminal</span><span><i className="sw o-ide" /> IDE</span><span><i className="sw o-desktop" /> Desktop</span><span><i className="sw live" /> Live</span>
      </footer>
      {hover && createPortal(
        <div className="tipcard" style={{ top: Math.min(hover.y + 14, window.innerHeight - 320), left: Math.min(hover.x + 14, window.innerWidth - 360) }}>
          <SessionTip s={hover.s} />
        </div>, document.body)}
    </div>
  );
}

function startOfDay(t: number) { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }
