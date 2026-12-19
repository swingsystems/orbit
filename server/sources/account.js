import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from '../config.js';

const DAY = 86400000;

/** Where Claude Code keeps its account profile for a config dir: ~/.claude.json, or <CLAUDE_CONFIG_DIR>/.claude.json. */
export function profileFile(dir) {
  return path.resolve(dir) === path.join(homeDir, '.claude') ? path.join(homeDir, '.claude.json') : path.join(dir, '.claude.json');
}

/** "claude_max" + "default_claude_max_5x" → "Max 5×". */
export function planLabel(orgType, tier) {
  const t = String(orgType || '').replace(/^claude_/, '');
  const base = { max: 'Max', pro: 'Pro', team: 'Team', enterprise: 'Enterprise', free: 'Free' }[t] || (t ? t[0].toUpperCase() + t.slice(1) : null);
  const mult = String(tier || '').match(/(\d+)x$/);
  return base ? (mult ? `${base} ${mult[1]}×` : base) : null;
}

/** Next monthly renewal after `now`, on the subscription's start day (clamped to short months). */
export function nextRenewal(startIso, now = Date.now()) {
  const s = new Date(startIso);
  if (Number.isNaN(s.getTime())) return null;
  const at = (y, m) => {
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return Date.UTC(y, m, Math.min(s.getUTCDate(), last), s.getUTCHours(), s.getUTCMinutes());
  };
  const n = new Date(now);
  let y = n.getUTCFullYear(), m = n.getUTCMonth();
  let t = at(y, m);
  if (t <= now) { m += 1; if (m > 11) { m = 0; y += 1; } t = at(y, m); }
  return t;
}

/**
 * The signed-in Claude account, from Claude Code's own profile cache. Only display fields leave this
 * function (no ids or tokens). Claude Code does not store the billing date, so renewal is an estimate
 * from the subscription start, assuming monthly billing.
 */
const cache = new Map();
export function readAccount(dir) {
  const f = profileFile(dir);
  const st = fs.statSync(f, { throwIfNoEntry: false });
  const hit = cache.get(f);
  if (hit && st && hit.mtime === st.mtimeMs && Date.now() - hit.at < 3600000) return hit.value;
  const value = read(f);
  if (st) cache.set(f, { mtime: st.mtimeMs, at: Date.now(), value });
  return value;
}

function read(f) {
  let d;
  try { d = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { d = null; }
  const a = d && d.oauthAccount;
  if (!a) {
    return process.env.ANTHROPIC_API_KEY ? { kind: 'apikey', plan: 'API key', name: null, email: null } : null;
  }
  const sub = a.subscriptionCreatedAt || null;
  // Personal accounts get a generated "<email>'s Organization"; it says nothing, so leave it out.
  const personal = /'s Organization$/.test(a.organizationName || '');
  return {
    kind: 'claude',
    name: a.displayName || a.fullName || null,
    email: a.emailAddress || null,
    org: personal ? null : a.organizationName || null,
    plan: planLabel(a.organizationType, a.organizationRateLimitTier || a.userRateLimitTier),
    role: personal ? null : a.organizationRole || null,
    billing: a.billingType || null,
    extraUsage: a.hasExtraUsageEnabled === true,
    subscribedAt: sub,
    renewsAt: sub && /stripe/.test(a.billingType || '') ? nextRenewal(sub) : null,
    trialEndsAt: a.claudeCodeTrialEndsAt && Date.parse(a.claudeCodeTrialEndsAt) > Date.now() - DAY ? a.claudeCodeTrialEndsAt : null,
    fetchedAt: a.profileFetchedAt || null,
  };
}
