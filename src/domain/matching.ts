import { money } from './format.js';
import { STAGES, SECTORS, ENTITY_TYPES } from './options.js';

export const SCORING_VERSION = 'fit-v1';

/** Older and newer ISO codes for the same Indian states are treated as one. */
const GEO_ALIAS: Record<string, string> = { 'IN-TS': 'IN-TG', 'IN-CG': 'IN-CT', 'IN-UK': 'IN-UT', 'IN-OD': 'IN-OR', 'IN-DN': 'IN-DH', 'IN-DD': 'IN-DH' };
const normGeo = (g: string) => { const u = g.trim().toUpperCase(); return GEO_ALIAS[u] ?? u; };

export const DEFAULT_WEIGHTS = { sector: 25, stage: 15, geography: 15, funding: 20, theme: 10, timing: 15 };
export type Weights = typeof DEFAULT_WEIGHTS;

export type Fact = { value_num: number | null; value_text: string | null; currency: string | null; period: string | null; valid_from: string | null; verification: 'self_reported' | 'verified' | 'unknown' };

export type MatchProfile = {
  sector: string | null;
  sub_sector: string | null;
  business_model: string | null;
  stage: string | null;
  entity_type: string | null;
  country_of_incorporation: string | null;
  operating_geographies: string[];
  incorporation_date: string | null;
  themes: string[];
  technology_focus: string[];
  facts: Record<string, Fact>;
  prefs: {
    funding_types: string[];
    stages: string[];
    target_amount: number | null;
    currency: string | null;
    geo_scope: 'india_only' | 'india_plus_international';
    intl_priority: 'india_first' | 'balanced' | 'international_first';
    weights: Partial<Weights> | null;
    blocker_policy: 'flag_only' | 'flag_and_rank_lower';
  };
};

export type Criterion = {
  id?: string; key: string; label: string; operator: 'gte' | 'lte' | 'eq' | 'in' | 'exists' | 'manual';
  value_num: number | null; value_text: string | null; value_list: string[] | null; currency: string | null;
  hard: boolean; source_wording: string | null; evidence_url: string | null; confidence: 'high' | 'medium' | 'low';
};

export type MatchOpportunity = {
  lead_type: string; category: string; sectors: string[]; stages: string[]; entity_types: string[]; themes: string[];
  geographies: string[]; is_international: boolean; amount_min: number | null; amount_max: number | null; currency: string | null;
  deadline_at: string | Date | null; deadline_basis: string; status: string; criteria: Criterion[];
};

export type FactorResult = { key: keyof Weights; label: string; weight: number; value: number | null; contribution: number; explanation: string };
export type CriterionResult = Criterion & { result: 'met' | 'not_met' | 'unknown'; profileValue: string; requirement: string; explanation: string };
export type Eligibility = 'Eligible' | 'Likely eligible' | 'Potential blocker' | 'Not eligible' | 'Cannot determine';

export type MatchResult = {
  fit: number;              // 1..5 integer shown to users
  fitExact: number;         // 1.0..5.0 before rounding
  factors: FactorResult[];
  eligibility: Eligibility;
  eligibilityReason: string;
  criteria: CriterionResult[];
  rankingScore: number;
  rankingNotes: string[];
  scoringVersion: string;
};

const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
const overlap = (a: string[], b: string[]) => { const B = new Set(b.map(norm)); return a.map(norm).filter((x) => x && B.has(x)); };
const ANY = new Set(['any', 'all', 'sector_agnostic', 'agnostic']);

const CATEGORY_TO_PREF: Record<string, string> = {
  grant: 'grant', government_scheme: 'government_scheme', equity: 'equity', debt: 'debt', accelerator: 'accelerator', prize: 'prize', other: 'other',
};


export function computeMatch(p: MatchProfile, o: MatchOpportunity, now = new Date()): MatchResult {
  const w: Weights = { ...DEFAULT_WEIGHTS, ...(p.prefs.weights ?? {}) };
  const factors: FactorResult[] = [];
  const add = (key: keyof Weights, label: string, value: number | null, explanation: string) =>
    factors.push({ key, label, weight: w[key], value, contribution: 0, explanation });

  // Sector / business alignment
  {
    const oppSectors = o.sectors.map(norm);
    const mine = [p.sector, p.sub_sector, ...p.technology_focus].filter(Boolean) as string[];
    if (oppSectors.length === 0) add('sector', 'Sector / business', null, 'The source does not state sector focus.');
    else if (!mine.length) add('sector', 'Sector / business', null, 'Your profile has no sector yet.');
    else {
      const hit = overlap(mine, oppSectors);
      if (hit.length) add('sector', 'Sector / business', 1, `Matches stated focus: ${hit.join(', ')}.`);
      else if (oppSectors.some((s) => ANY.has(s))) add('sector', 'Sector / business', 0.6, 'Source says it is open to all sectors.');
      else add('sector', 'Sector / business', 0.1, `Source focuses on ${o.sectors.join(', ')}; your profile lists ${mine.join(', ')}.`);
    }
  }
  // Stage / entity
  {
    if (!o.stages.length) add('stage', 'Stage / entity', null, 'The source does not state which stages it supports.');
    else if (!p.stage) add('stage', 'Stage / entity', null, 'Your stage is not set in the profile.');
    else {
      const ok = o.stages.map(norm).includes(norm(p.stage));
      let v = ok ? 1 : 0.1;
      let ex = ok ? `Supports your stage (${p.stage}).` : `Supports ${o.stages.join(', ')}; you are ${p.stage}.`;
      if (o.entity_types.length && p.entity_type) {
        const eok = o.entity_types.map(norm).includes(norm(p.entity_type));
        if (!eok) { v = Math.min(v, 0.3); ex += ` Entity types listed: ${o.entity_types.join(', ')}.`; }
      }
      add('stage', 'Stage / entity', v, ex);
    }
  }
  // Geography
  {
    const og = o.geographies.map(normGeo);
    const mine = [p.country_of_incorporation, ...p.operating_geographies].filter(Boolean).map((g) => normGeo(g!));
    if (!og.length) add('geography', 'Geography', null, 'The source does not state geographic coverage.');
    else if (!mine.length) add('geography', 'Geography', null, 'Your profile has no country or operating geography.');
    else if (og.includes('GLOBAL')) add('geography', 'Geography', 0.8, 'Open internationally per the source.');
    else {
      const exact = mine.filter((m) => og.includes(m));
      const indiaWide = og.includes('IN') && mine.some((m) => /^IN(-|$)/.test(m));
      if (exact.length) add('geography', 'Geography', 1, `Covers ${exact.join(', ')}.`);
      else if (indiaWide) add('geography', 'Geography', 1, 'Covers India, where you are based or operate.');
      else add('geography', 'Geography', 0, `Covers ${og.join(', ')}; your profile lists ${mine.join(', ')}.`);
    }
  }
  // Funding type, amount, instrument
  {
    const pref = CATEGORY_TO_PREF[o.category];
    let parts: string[] = [];
    let typeV: number | null = null;
    if (!p.prefs.funding_types.length) parts.push('You have not chosen preferred funding types.');
    else if (p.prefs.funding_types.includes(pref)) { typeV = 1; parts.push(`Funding type matches your preference.`); }
    else { typeV = 0.2; parts.push(`This is ${o.category.replace('_', ' ')}; you prefer ${p.prefs.funding_types.join(', ')}.`); }
    let amtV: number | null = null;
    if (p.prefs.target_amount != null && (o.amount_min != null || o.amount_max != null)) {
      if (!o.currency || !p.prefs.currency || o.currency.toUpperCase() !== p.prefs.currency.toUpperCase()) {
        parts.push('Amount is in a different currency; not compared (no currency conversion).');
      } else {
        const t = p.prefs.target_amount;
        const lo = o.amount_min ?? 0, hi = o.amount_max ?? Infinity;
        amtV = t >= lo && t <= hi ? 1 : t > hi ? Math.max(0.2, hi / t) : 0.5;
        parts.push(`Your target ${money(t, p.prefs.currency)} vs source range ${o.amount_min != null ? money(o.amount_min, o.currency) : '—'} to ${o.amount_max != null ? money(o.amount_max, o.currency) : '—'}.`);
      }
    } else if (o.amount_min == null && o.amount_max == null) parts.push('Amount not publicly confirmed.');
    const vals = [typeV, amtV].filter((x): x is number => x !== null);
    add('funding', 'Funding type & amount', vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null, parts.join(' '));
  }
  // Theme / impact
  {
    if (!o.themes.length) add('theme', 'Theme / impact', null, 'The source does not state themes.');
    else if (!p.themes.length) add('theme', 'Theme / impact', null, 'Your profile has no themes yet.');
    else {
      const hit = overlap(p.themes, o.themes);
      add('theme', 'Theme / impact', hit.length ? Math.min(1, 0.5 + 0.25 * hit.length) : 0.1,
        hit.length ? `Shared themes: ${hit.join(', ')}.` : `Source themes: ${o.themes.join(', ')}.`);
    }
  }
  // Timing / deadline practicality
  {
    if (o.lead_type === 'historical') add('timing', 'Timing', null, 'Historical lead: no current application window.');
    else if (o.deadline_basis === 'rolling' || o.lead_type === 'rolling_confirmed') add('timing', 'Timing', 0.8, 'Rolling: can be approached at any time.');
    else if (!o.deadline_at || o.deadline_basis === 'unknown' || o.deadline_basis === 'inferred') add('timing', 'Timing', null, 'No confirmed deadline, so timing cannot be judged.');
    else {
      const days = (new Date(o.deadline_at).getTime() - now.getTime()) / 86_400_000;
      if (days < 0) add('timing', 'Timing', 0, 'Deadline has passed.');
      else if (days < 7) add('timing', 'Timing', 0.3, `Only ${Math.floor(days)} days left — tight to prepare.`);
      else if (days < 14) add('timing', 'Timing', 0.6, `${Math.floor(days)} days left.`);
      else add('timing', 'Timing', 1, `${Math.floor(days)} days left — enough time to prepare.`);
    }
  }

  const totalW = factors.reduce((a, f) => a + f.weight, 0) || 1;
  let weighted = 0;
  for (const f of factors) {
    const v = f.value ?? 0.5; // unknown counts as neutral and is labelled as unknown
    f.contribution = Math.round(((v * f.weight) / totalW) * 4 * 100) / 100;
    weighted += (v * f.weight) / totalW;
  }
  const fitExact = Math.round((1 + 4 * weighted) * 10) / 10;
  const fit = Math.min(5, Math.max(1, Math.round(fitExact)));

  const criteria = o.criteria.map((c) => evaluateCriterion(c, p, now));
  const { eligibility, reason } = summarizeEligibility(criteria);

  const rankingNotes: string[] = [];
  let rankingScore = fitExact;
  if (p.prefs.blocker_policy === 'flag_and_rank_lower') {
    if (eligibility === 'Not eligible') { rankingScore *= 0.5; rankingNotes.push('Ranked lower because a hard requirement is not met (your blocker setting).'); }
    else if (eligibility === 'Potential blocker') { rankingScore *= 0.8; rankingNotes.push('Ranked slightly lower because of a potential blocker (your blocker setting).'); }
  }
  if (p.prefs.geo_scope === 'india_plus_international') {
    if (p.prefs.intl_priority === 'india_first' && o.is_international) { rankingScore *= 0.9; rankingNotes.push('International result ranked after Indian results (your preference).'); }
    if (p.prefs.intl_priority === 'international_first' && !o.is_international) { rankingScore *= 0.9; rankingNotes.push('Indian result ranked after international results (your preference).'); }
  }
  return { fit, fitExact, factors, eligibility, eligibilityReason: reason, criteria, rankingScore: Math.round(rankingScore * 100) / 100, rankingNotes, scoringVersion: SCORING_VERSION };
}

function companyAgeYears(incorporation: string | null, now: Date): number | null {
  if (!incorporation) return null;
  const d = new Date(incorporation);
  if (Number.isNaN(d.getTime())) return null;
  return (now.getTime() - d.getTime()) / (365.25 * 86_400_000);
}

const OPT_LABELS: Record<string, Record<string, string>> = { stage: STAGES, sector: SECTORS, entity_type: ENTITY_TYPES, country_of_incorporation: { IN: 'India' } };
const optLabel = (key: string, v: string) => OPT_LABELS[key]?.[v] ?? v;
function describeRequirement(c: Criterion): string {
  const num = c.value_num != null ? (c.currency ? money(c.value_num, c.currency) : `${c.value_num}${c.key === 'company_age_years' ? ' years' : ''}`) : c.value_text ?? '';
  switch (c.operator) {
    case 'gte': return `at least ${num}`;
    case 'lte': return `at most ${num}`;
    case 'eq': return c.value_num != null ? `${num}` : optLabel(c.key, c.value_text ?? '');
    case 'in': return `one of: ${(c.value_list ?? []).map((v) => optLabel(c.key, v)).join(', ')}`;
    case 'exists': return 'must be provided';
    default: return c.source_wording ?? 'See source wording';
  }
}

export function evaluateCriterion(c: Criterion, p: MatchProfile, now = new Date()): CriterionResult {
  const requirement = describeRequirement(c);
  const out = (result: CriterionResult['result'], profileValue: string, explanation: string): CriterionResult => ({ ...c, result, profileValue, requirement, explanation });

  if (c.operator === 'manual') return out('unknown', '—', 'This rule needs a human check against the source wording.');

  // Profile-field criteria
  const fieldMap: Record<string, string | null> = {
    country_of_incorporation: p.country_of_incorporation, entity_type: p.entity_type, stage: p.stage, sector: p.sector,
  };
  if (c.key in fieldMap) {
    const v = fieldMap[c.key];
    if (!v) return out('unknown', 'Not in your profile', `Add ${c.label.toLowerCase()} to your profile to check this.`);
    const list = c.operator === 'in' ? c.value_list ?? [] : [c.value_text ?? ''];
    const ok = list.map(norm).includes(norm(v));
    return out(ok ? 'met' : 'not_met', optLabel(c.key, v), ok ? 'Your profile matches the stated requirement.' : 'Your profile does not match the stated requirement.');
  }
  if (c.key === 'company_age_years') {
    const age = companyAgeYears(p.incorporation_date, now);
    if (age === null) return out('unknown', 'Incorporation date not in profile', 'Add your incorporation date to check this.');
    return numeric(c, age, `${age.toFixed(1)} years`, out, 'verified_field');
  }

  // Fact-based criteria
  const f = p.facts[c.key];
  if (!f || f.verification === 'unknown' || (f.value_num === null && (f.value_text === null || f.value_text === ''))) {
    return out('unknown', 'Unknown', `Your ${c.label.toLowerCase()} is not recorded. Add it to check this.`);
  }
  if (c.operator === 'exists') return out('met', f.value_text ?? String(f.value_num), 'Provided in your profile.');
  if (c.operator === 'gte' || c.operator === 'lte') {
    if (f.value_num === null) return out('unknown', f.value_text ?? 'Unknown', 'Your value is not a number, so it cannot be compared.');
    if (c.currency && (!f.currency || f.currency.toUpperCase() !== c.currency.toUpperCase())) {
      return out('unknown', money(f.value_num, f.currency), `Your figure is in ${f.currency ?? 'an unstated currency'} and the requirement is in ${c.currency}. Not compared without a confirmed conversion.`);
    }
    const shown = c.currency ? money(f.value_num, f.currency) : String(f.value_num);
    const r = numeric(c, f.value_num, shown + (f.period ? ` (${f.period})` : ''), out, f.verification);
    return r;
  }
  const list = c.operator === 'in' ? c.value_list ?? [] : [c.value_text ?? ''];
  const v = f.value_text ?? String(f.value_num);
  const ok = list.map(norm).includes(norm(v));
  return out(ok ? 'met' : 'not_met', v, ok ? 'Matches the stated requirement.' : 'Does not match the stated requirement.');
}

function numeric(c: Criterion, value: number, shown: string, out: (r: any, pv: string, ex: string) => CriterionResult, verification: string) {
  const target = c.value_num;
  if (target === null) return out('unknown', shown, 'The requirement has no numeric value recorded.');
  const ok = c.operator === 'gte' ? value >= target : value <= target;
  const note = verification === 'self_reported' ? ' Your figure is self-reported.' : '';
  return out(ok ? 'met' : 'not_met', shown, `${c.label} requirement: ${describeRequirement(c)}. Your profile: ${shown}. Requirement ${ok ? 'met' : 'not met'}.${note}`);
}

export function summarizeEligibility(cs: CriterionResult[]): { eligibility: Eligibility; reason: string } {
  if (!cs.length) return { eligibility: 'Cannot determine', reason: 'No eligibility rules have been recorded for this opportunity yet.' };
  const names = (xs: CriterionResult[]) => xs.map((c) => c.label).join(', ');
  const manual = cs.filter((c) => c.operator === 'manual');
  const auto = cs.filter((c) => c.operator !== 'manual');
  const hardNot = auto.filter((c) => c.hard && c.result === 'not_met');
  const softNot = auto.filter((c) => !c.hard && c.result === 'not_met');
  const hardUnknown = auto.filter((c) => c.hard && c.result === 'unknown');
  const softUnknown = auto.filter((c) => !c.hard && c.result === 'unknown');
  const met = auto.filter((c) => c.result === 'met');
  const hardManual = manual.filter((c) => c.hard);
  const confirm = manual.length ? ` Confirm yourself: ${names(manual)}.` : '';
  if (hardNot.length) {
    const firm = hardNot.filter((c) => c.confidence === 'high');
    if (firm.length) return { eligibility: 'Not eligible', reason: `Hard requirement not met: ${names(firm)}.` };
    return { eligibility: 'Potential blocker', reason: `A requirement appears not met (${names(hardNot)}), but the source wording is not certain.` };
  }
  if (softNot.length) return { eligibility: 'Potential blocker', reason: `Outside the stated focus: ${names(softNot)}.${confirm}` };
  if (hardUnknown.length) return { eligibility: 'Cannot determine', reason: `Missing information for: ${names(hardUnknown)}.${confirm}` };
  // Only rules a person must check against the source wording, and nothing checked automatically.
  if (!met.length && !softUnknown.length) return { eligibility: 'Cannot determine', reason: `These rules need your check against the official wording: ${names(manual)}.` };
  if (!met.length) return { eligibility: 'Cannot determine', reason: `Missing information for: ${names(softUnknown)}.${confirm}` };
  const selfReported = cs.some((c) => c.explanation.includes('self-reported'));
  const preferencesOnly = !cs.some((c) => c.hard);
  if (preferencesOnly) return { eligibility: 'Likely eligible', reason: `Matches the stated focus (${names(met)}). Investors and programmes decide case by case.${softUnknown.length ? ` Unknown: ${names(softUnknown)}.` : ''}${confirm}` };
  if (hardManual.length || softUnknown.length || selfReported || manual.length) return { eligibility: 'Likely eligible', reason: `Checked rules are met${softUnknown.length ? `; unknown: ${names(softUnknown)}` : ''}${selfReported ? ' (some figures are self-reported)' : ''}.${confirm}` };
  return { eligibility: 'Eligible', reason: 'All recorded rules are met.' };
}
