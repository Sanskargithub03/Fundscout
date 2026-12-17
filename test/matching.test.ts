import { describe, it, expect } from 'vitest';
import { computeMatch, MatchProfile, MatchOpportunity, Criterion } from '../src/domain/matching.js';
import { deadlineView } from '../src/domain/deadlines.js';

const now = new Date('2026-12-17T00:00:00Z');
const profile = (over: Partial<MatchProfile> = {}): MatchProfile => ({
  sector: 'agritech', sub_sector: null, business_model: 'b2b', stage: 'seed', entity_type: 'private_limited',
  country_of_incorporation: 'IN', operating_geographies: ['IN-MH'], incorporation_date: '2023-01-01',
  themes: ['agriculture', 'climate'], technology_focus: ['ai'],
  facts: { revenue_annual: { value_num: 4_000_000, value_text: null, currency: 'INR', period: 'FY2025-26', valid_from: '2026-04-01', verification: 'self_reported' } },
  prefs: { funding_types: ['grant'], stages: ['seed'], target_amount: 5_000_000, currency: 'INR', geo_scope: 'india_only', intl_priority: 'india_first', weights: null, blocker_policy: 'flag_and_rank_lower' },
  ...over,
});
const crit = (c: Partial<Criterion>): Criterion => ({ key: 'revenue_annual', label: 'Annual revenue', operator: 'gte', value_num: 5_000_000, value_text: null, value_list: null, currency: 'INR', hard: true, source_wording: 'Minimum revenue of ₹50 lakh', evidence_url: 'https://example.invalid/rules', confidence: 'high', ...c });
const opp = (over: Partial<MatchOpportunity> = {}): MatchOpportunity => ({
  lead_type: 'open_call', category: 'grant', sectors: ['agritech'], stages: ['seed'], entity_types: [], themes: ['agriculture'],
  geographies: ['IN'], is_international: false, amount_min: 1_000_000, amount_max: 10_000_000, currency: 'INR',
  deadline_at: '2027-01-30T18:29:00Z', deadline_basis: 'confirmed', status: 'open', criteria: [], ...over,
});

describe('fit score', () => {
  it('scores a strong match 5 with factor breakdown', () => {
    const r = computeMatch(profile(), opp(), now);
    expect(r.fit).toBe(5);
    expect(r.factors).toHaveLength(6);
    expect(r.factors.reduce((a, f) => a + f.weight, 0)).toBe(100);
  });
  it('treats unknown factors as neutral and says so', () => {
    const r = computeMatch(profile(), opp({ sectors: [], themes: [] }), now);
    const s = r.factors.find((f) => f.key === 'sector')!;
    expect(s.value).toBeNull();
    expect(s.explanation).toMatch(/does not state/);
  });
  it('does not compare amounts across currencies', () => {
    const r = computeMatch(profile(), opp({ currency: 'USD', amount_max: 100000, amount_min: null }), now);
    expect(r.factors.find((f) => f.key === 'funding')!.explanation).toMatch(/different currency/);
  });
});

describe('eligibility', () => {
  it('PRD example: ₹40 lakh vs ₹50 lakh minimum is Not met, showing both values', () => {
    const r = computeMatch(profile(), opp({ criteria: [crit({})] }), now);
    const c = r.criteria[0];
    expect(c.result).toBe('not_met');
    expect(c.explanation).toContain('₹50 lakh');
    expect(c.explanation).toContain('₹40 lakh');
    expect(r.eligibility).toBe('Not eligible');
    expect(r.fit).toBe(5); // thematic fit stays visible
    expect(r.rankingScore).toBeLessThan(r.fitExact); // blocker policy is transparent
    expect(r.rankingNotes.join(' ')).toMatch(/hard requirement/);
  });
  it('missing revenue is unknown, never assumed', () => {
    const r = computeMatch(profile({ facts: {} }), opp({ criteria: [crit({})] }), now);
    expect(r.criteria[0].result).toBe('unknown');
    expect(r.eligibility).toBe('Cannot determine');
  });
  it('currency mismatch is unknown', () => {
    const p = profile({ facts: { revenue_annual: { value_num: 100000, value_text: null, currency: 'USD', period: null, valid_from: null, verification: 'verified' } } });
    expect(computeMatch(p, opp({ criteria: [crit({})] }), now).criteria[0].result).toBe('unknown');
  });
  it('low-confidence hard miss is a potential blocker, not a definitive no', () => {
    expect(computeMatch(profile(), opp({ criteria: [crit({ confidence: 'medium' })] }), now).eligibility).toBe('Potential blocker');
  });
  it('self-reported facts give Likely eligible, verified give Eligible', () => {
    const c = [crit({ value_num: 1_000_000 })];
    expect(computeMatch(profile(), opp({ criteria: c }), now).eligibility).toBe('Likely eligible');
    const p = profile({ facts: { revenue_annual: { value_num: 4_000_000, value_text: null, currency: 'INR', period: null, valid_from: null, verification: 'verified' } } });
    expect(computeMatch(p, opp({ criteria: c }), now).eligibility).toBe('Eligible');
  });
  it('no rules recorded is Cannot determine', () => {
    expect(computeMatch(profile(), opp(), now).eligibility).toBe('Cannot determine');
  });
  it('investor focus is a preference: a match is at most Likely eligible, a miss is a potential blocker', () => {
    const pref = (list: string[]) => crit({ key: 'stage', label: 'Stage focus', operator: 'in', value_num: null, currency: null, value_list: list, hard: false });
    const ok = computeMatch(profile(), opp({ criteria: [pref(['seed', 'series_a'])] }), now);
    expect(ok.eligibility).toBe('Likely eligible');
    expect(ok.criteria[0].requirement).toBe('one of: Seed, Series A');
    expect(computeMatch(profile(), opp({ criteria: [pref(['series_b'])] }), now).eligibility).toBe('Potential blocker');
    expect(computeMatch(profile({ stage: null }), opp({ criteria: [pref(['seed'])] }), now).eligibility).toBe('Cannot determine');
  });
  it('rules a person must check do not hide checked rules', () => {
    const m = crit({ key: 'custom', label: 'Indian promoters hold 51%', operator: 'manual', value_num: null });
    const age = crit({ key: 'company_age_years', label: 'Incorporated within 5 years', operator: 'lte', value_num: 5, currency: null });
    const r = computeMatch(profile(), opp({ criteria: [age, m] }), now);
    expect(r.eligibility).toBe('Likely eligible');
    expect(r.eligibilityReason).toContain('Confirm yourself: Indian promoters hold 51%');
    expect(computeMatch(profile(), opp({ criteria: [m] }), now).eligibility).toBe('Cannot determine');
  });
  it('flag_only policy does not change ranking', () => {
    const p = profile(); p.prefs.blocker_policy = 'flag_only';
    const r = computeMatch(p, opp({ criteria: [crit({})] }), now);
    expect(r.rankingScore).toBe(r.fitExact);
  });
});

describe('deadlines', () => {
  it('never computes time remaining without a valid basis', () => {
    expect(deadlineView(null, null, 'unknown', now).relative).toBeNull();
    expect(deadlineView('2027-01-01T00:00:00Z', null, 'inferred', now).relative).toBeNull();
    expect(deadlineView('2027-01-01T00:00:00Z', 'Asia/Kolkata', 'rolling', now).relative).toBeNull();
  });
  it('shows days left for confirmed deadlines', () => {
    expect(deadlineView('2026-12-21T12:00:00Z', 'Asia/Kolkata', 'confirmed', now).relative).toBe('Deadline in 4 days');
  });
});
