import { describe, it, expect } from 'vitest';
import { planLabel, nextRenewal } from '../server/sources/account.js';

describe('account', () => {
  it('labels plans', () => {
    expect(planLabel('claude_max', 'default_claude_max_5x')).toBe('Max 5×');
    expect(planLabel('claude_max', 'default_claude_max_20x')).toBe('Max 20×');
    expect(planLabel('claude_pro', null)).toBe('Pro');
    expect(planLabel(null, null)).toBeNull();
  });
  it('carries the subscription day forward monthly, clamping short months', () => {
    const now = Date.UTC(2026, 11, 18);
    expect(new Date(nextRenewal('2025-07-17T10:00:00Z', now)).toISOString().slice(0, 10)).toBe('2027-01-17');
    expect(new Date(nextRenewal('2025-07-20T10:00:00Z', now)).toISOString().slice(0, 10)).toBe('2026-12-20');
    expect(new Date(nextRenewal('2025-01-31T10:00:00Z', Date.UTC(2027, 1, 1))).toISOString().slice(0, 10)).toBe('2027-02-28');
    expect(nextRenewal('garbage')).toBeNull();
  });
});
