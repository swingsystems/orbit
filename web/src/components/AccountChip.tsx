import { useEffect, useRef, useState } from 'react';
import type { Account } from '../api';

const BILLING_URL = 'https://claude.ai/settings/billing';
const day = (t: number | string) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const BILLED_BY: Record<string, string> = { apple_subscription: 'the App Store', google_play_subscription: 'Google Play' };

/** Who Claude Code is signed in as, their plan and the next renewal. Click for details. */
export function AccountChip({ a }: { a: Account }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); window.removeEventListener('keydown', esc); };
  }, [open]);

  const who = a.name || a.email?.split('@')[0] || (a.kind === 'apikey' ? 'API key' : 'Claude');
  const initial = who.trim()[0]?.toUpperCase() ?? 'C';
  return (
    <div className="acct" ref={box}>
      <button className={`acct-chip ${open ? 'on' : ''}`} onClick={() => setOpen((v) => !v)} aria-expanded={open}
        title={`Claude Code is signed in as ${a.email ?? who}`}>
        <span className="acct-av" aria-hidden>{initial}</span>
        <span className="acct-name">{who}</span>
        {a.plan && <span className="acct-plan">{a.plan}</span>}
      </button>
      {open && (
        <div className="acct-card" role="dialog" aria-label="Claude account">
          <div className="acct-head">
            <span className="acct-av big" aria-hidden>{initial}</span>
            <div>
              <b>{a.name ?? who}</b>
              {a.email && <span className="mono dim">{a.email}</span>}
            </div>
          </div>
          <dl className="tipfacts">
            {a.plan && <><dt>Plan</dt><dd><span className="acct-plan">{a.plan}</span></dd></>}
            {a.org && <><dt>Organization</dt><dd>{a.org}{a.role ? ` · ${a.role}` : ''}</dd></>}
            {a.renewsAt ? <><dt>Next billing</dt><dd>{day(a.renewsAt)} <span className="faint" title={`Claude Code doesn't store your billing date. This is your subscription start (${a.subscribedAt ? day(a.subscribedAt) : '?'}) carried forward monthly. Annual plans, upgrades or plan changes move it — check Billing for the exact date.`}>est. ⓘ</span></dd></>
              : a.billing && BILLED_BY[a.billing] ? <><dt>Billing</dt><dd>Through {BILLED_BY[a.billing]}</dd></> : null}
            {a.subscribedAt && <><dt>Member since</dt><dd>{day(a.subscribedAt)}</dd></>}
            {a.trialEndsAt && <><dt>Trial ends</dt><dd>{day(a.trialEndsAt)}</dd></>}
            {a.kind === 'claude' && <><dt>Extra usage</dt><dd>{a.extraUsage ? 'On' : 'Off'}</dd></>}
            {a.kind === 'apikey' && <><dt>Billing</dt><dd>Pay as you go (Console)</dd></>}
          </dl>
          <a className="acct-link" href={a.kind === 'apikey' ? 'https://console.anthropic.com/settings/billing' : BILLING_URL} target="_blank" rel="noreferrer noopener">Manage plan and billing ↗</a>
        </div>
      )}
    </div>
  );
}
