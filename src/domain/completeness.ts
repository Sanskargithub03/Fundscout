import { getProfile, getPrefs, currentFacts } from './repo.js';

/** Profile items that drive matching and eligibility, in the order the guided setup asks for them. */
export const SETUP_ITEMS: { key: string; label: string; step: number }[] = [
  { key: 'sector', label: 'Sector', step: 1 },
  { key: 'description', label: 'What you do', step: 1 },
  { key: 'entity_type', label: 'Company type', step: 1 },
  { key: 'stage', label: 'Stage', step: 2 },
  { key: 'geographies', label: 'Where you operate', step: 2 },
  { key: 'incorporation_date', label: 'Founding date', step: 2 },
  { key: 'dpiit', label: 'DPIIT recognition', step: 2 },
  { key: 'funding_types', label: 'Funding types', step: 3 },
  { key: 'target_amount', label: 'Amount to raise', step: 3 },
  { key: 'revenue', label: 'Annual revenue', step: 3 },
];

export async function profileCompleteness(wsId: string) {
  const [p, prefs, facts] = await Promise.all([getProfile(wsId), getPrefs(wsId), currentFacts(wsId)]);
  const has: Record<string, boolean> = {
    sector: !!p.sector, description: !!p.description, entity_type: !!p.entity_type, stage: !!p.stage,
    geographies: !!(p.operating_geographies?.length || p.country_of_incorporation), incorporation_date: !!p.incorporation_date,
    dpiit: !!facts.dpiit_recognised, funding_types: !!prefs.funding_types?.length, target_amount: prefs.target_amount != null,
    revenue: !!facts.revenue_annual,
  };
  const missing = SETUP_ITEMS.filter((i) => !has[i.key]);
  const pct = Math.round(((SETUP_ITEMS.length - missing.length) / SETUP_ITEMS.length) * 100);
  return { pct, missing, nextStep: missing[0]?.step ?? null };
}
