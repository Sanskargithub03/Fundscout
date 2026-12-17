/**
 * Eligibility rules, batch 1 (researched 17 Dec 2026). Every rule comes from the funder's own official page or
 * guidelines, linked in evidence_url. Rules the system cannot check automatically are "manual" (the founder confirms).
 * Investor stage/sector focus is recorded as a preference (hard = false): investors decide case by case, so meeting
 * a preference never shows as "Eligible". Records whose official pages state no rules are left without rules
 * ("Cannot determine"), on purpose. Idempotent: replaces only its own rows. Usage: npx tsx scripts/criteria-batch-1.ts
 */
import { pool, q, one } from '../src/db.js';

export const BATCH = 'criteria-2026-12-17';
type R = { key: string; label: string; op: 'eq' | 'in' | 'lte' | 'gte' | 'manual'; num?: number; text?: string; list?: string[]; hard: boolean; conf: 'high' | 'medium' | 'low'; wording?: string; url: string };
const stage = (list: string[], label: string, url: string, conf: R['conf'] = 'medium', wording?: string): R => ({ key: 'stage', label, op: 'in', list, hard: false, conf, url, wording });
const sector = (list: string[], label: string, url: string, conf: R['conf'] = 'medium', wording?: string): R => ({ key: 'sector', label, op: 'in', list, hard: false, conf, url, wording });
const manual = (label: string, url: string, wording: string, hard = true, conf: R['conf'] = 'high'): R => ({ key: 'custom', label, op: 'manual', hard, conf, url, wording });

const SISFS = 'https://www.startupindia.gov.in/content/dam/invest-india/Templates/public/Guidelines%20for%20Startup%20India%20Seed%20Fund%20Scheme.pdf';
const BIG = 'https://www.birac.nic.in/webcontent/1761936564_big_new_guidelines_nov_2025.pdf';

export const RULES: Record<string, R[]> = {
  // Formal schemes and incubators: hard rules from official guidelines.
  'Startup India Seed Fund Scheme (SISFS)': [
    manual('Technology used in the core product, service, business model or distribution', SISFS, 'Startup should be using technology in its core product or service, or business model, or distribution model, or methodology to solve the problem being targeted'),
    manual('Not funded before under the same SISFS route', SISFS, 'A startup can receive seed support only once under each of the two seed-support routes (grant for proof of concept; investment)'),
  ],
  'BIRAC Biotechnology Ignition Grant (BIG)': [
    { key: 'entity_type', label: 'Company or LLP registered in India', op: 'in', list: ['private_limited', 'llp'], hard: true, conf: 'high', url: BIG, wording: 'The Company/LLP should be registered under the Indian Companies Act, 1956/2013' },
    { key: 'company_age_years', label: 'Incorporated within 5 years', op: 'lte', num: 5, hard: true, conf: 'high', url: BIG, wording: 'The incorporation date of the Company/LLP should not be earlier than 5 years' },
    manual('At least 51% owned by resident Indian citizens', BIG, 'minimum 51% of the capital is beneficially owned by resident Indian citizen(s)'),
    manual('Not received BIG before', BIG, 'BIG support can be provided only once to any startup.'),
  ],
  'FITT (IIT Delhi)': [
    { key: 'entity_type', label: 'Private limited company registered in India', op: 'eq', text: 'private_limited', hard: true, conf: 'medium', url: 'https://fitt-iitd.in/web/incubation', wording: 'Registered in India as private limited companies under the Companies Act 2013. Individuals/LLPs can only be considered if they have an innovation grant from government programs' },
    { key: 'company_age_years', label: 'Within 5 years of inception (preferred)', op: 'lte', num: 5, hard: false, conf: 'high', url: 'https://fitt-iitd.in/web/incubation', wording: 'Preferably in the first five years since inception at the time of application' },
    manual('Resident Indian citizens hold more than 50% of shares', 'https://fitt-iitd.in/web/incubation', 'Resident Indian citizens should hold the majority (> 50%) of shares.'),
    manual('At least one promoter works full-time on the startup', 'https://fitt-iitd.in/web/incubation', 'At least one of the promoters works full-time with the startup.'),
  ],
  'SINE (IIT Bombay)': [
    manual('IP-based, product-focused technology startup', 'https://sineiitb.org/incubation', 'SINE accepts IP-based, product-focused technology startups.'),
  ],
  'Techstars': [
    manual('US corporation, or willing to flip before investment', 'https://www.techstars.com/investment-terms', 'Techstars invests in US corporations or approved foreign equivalents; companies incorporated elsewhere (the page names India) must reorganise ("flip") before investment', false),
  ],
  'Villgro': [
    manual('Social enterprise with high impact and ability to scale', 'https://villgro.org/programs/', 'incubate social enterprises at the intersection of unique innovation, high impact and the ability to scale', false, 'medium'),
  ],
  // Investors: stated focus only, as preferences.
  '100X.VC': [stage(['idea', 'pre_seed', 'seed'], 'Early stage', 'https://www.100x.vc/', 'medium', '100X.VC invests in early-stage Indian startups using founder-friendly India SAFE Notes.')],
  '3one4 Capital': [
    stage(['seed', 'series_a'], 'Early stage (seed to Series A)', 'https://www.3one4capital.com/'),
    sector(['saas', 'consumer', 'fintech', 'healthtech'], 'Sector focus', 'https://www.3one4capital.com/', 'medium', 'SaaS, consumer internet, fintech, digital health, enterprise & SMB digitisation'),
  ],
  'A91 Partners': [stage(['series_b', 'later'], 'Growth stage', 'https://www.a91partners.com/', 'medium', 'founders embarking on a growth journey')],
  'Ankur Capital': [stage(['pre_seed', 'seed', 'series_a'], 'Pre-seed to Series A', 'https://www.ankurcapital.com/', 'high', 'pre-seed to Series A; initial cheques USD 500K–2M')],
  'Blume Ventures': [
    stage(['seed'], 'Seed / pre-Series A', 'https://blume.vc/', 'high', 'We are a seed / pre-Series A fund.'),
    manual('Indian at heart or origin', 'https://blume.vc/', 'We invest in startups that are Indian at heart or origin', false, 'high'),
  ],
  'Endiya Partners': [
    stage(['seed'], 'Seed and pre-Series A', 'https://www.endiya.com/'),
    sector(['saas', 'deeptech', 'healthtech', 'fintech', 'mobility'], 'Sector focus', 'https://www.endiya.com/', 'medium', 'enterprise AI/data/cyber, industrial tech & mobility, healthcare & life sciences, fintech'),
  ],
  'Eximius Ventures': [
    stage(['idea', 'pre_seed'], 'Pre-seed ("Cheque Zero")', 'https://www.eximiusvc.com/', 'high', 'As a pre-seed stage fund, we support startups in their earliest stages.'),
    sector(['fintech', 'saas', 'healthtech', 'consumer'], 'Sector focus', 'https://www.eximiusvc.com/', 'medium', 'FinTech, SaaS, HealthTech, Media & Gaming'),
  ],
  'India Quotient': [stage(['pre_seed', 'seed'], 'Pre-seed and seed', 'https://www.indiaquotient.in/', 'high')],
  'IvyCap Ventures': [stage(['seed', 'series_a', 'series_b'], 'Seed to Series B', 'https://www.ivycapventures.com/')],
  'Lightbox': [sector(['consumer'], 'Technology-led consumer businesses', 'https://www.lightbox.vc/')],
  'NABARD NABVENTURES': [
    stage(['seed', 'series_a', 'series_b'], 'Early to mid stage', 'https://nabard.org/nabventures.aspx'),
    sector(['agritech'], 'Agriculture, food or rural businesses', 'https://nabard.org/nabventures.aspx', 'medium', 'agriculture, agtech, agri-biotech, food, agri/rural fintech and rural businesses'),
  ],
  'Nexus Venture Partners': [stage(['pre_seed', 'seed', 'series_a', 'series_b'], 'Pre-seed to Series B', 'https://nexusvp.com/', 'high', 'pre-seed through Series B, USD 1M–25M')],
  'Omnivore': [sector(['agritech'], 'Agrifood', 'https://omnivore.vc/', 'high', 'investing in entrepreneurs building resilient agrifood systems')],
  'Prime Venture Partners': [
    stage(['seed'], 'Early stage, first institutional cheque', 'https://www.primevp.in/'),
    sector(['saas', 'fintech', 'healthtech', 'deeptech'], 'Sector focus', 'https://www.primevp.in/'),
  ],
  'Rainmatter (Zerodha)': [sector(['fintech', 'healthtech', 'climate', 'deeptech'], 'Fintech, health, climate or deep tech', 'https://zerodha.com/z-connect/rainmatter')],
  'Sauce.vc': [sector(['consumer'], 'Consumer brands', 'https://www.sauce.vc/', 'high')],
  'Social Alpha': [sector(['climate', 'agritech', 'healthtech'], 'Energy, resources, food systems or health', 'https://www.socialalpha.org/')],
  'Stellaris Venture Partners': [stage(['idea', 'pre_seed', 'seed', 'series_a'], 'Idea to Series A', 'https://stellarisvp.com/')],
  'Surge by Peak XV': [stage(['pre_seed', 'seed'], 'Seed', 'https://surge.peakxv.com/', 'medium', 'USD 500k to USD 5M in seed capital')],
  'WaterBridge Ventures': [stage(['seed'], 'Seed and pre-Series A (first institutional cheque)', 'https://www.waterbridge.vc/', 'high', 'We write the first institutional VC cheque — Seed and Pre-Series A')],
};

export async function applyCriteriaBatch() {
  let records = 0, rules = 0;
  const missing: string[] = [];
  for (const [name, rs] of Object.entries(RULES)) {
    const o = await one<any>(`SELECT id FROM opportunities WHERE name=$1 AND NOT is_demo AND owner_workspace_id IS NULL ORDER BY created_at LIMIT 1`, [name]);
    if (!o) { missing.push(name); continue; }
    await q(`DELETE FROM opportunity_criteria WHERE opportunity_id=$1 AND curated_batch=$2`, [o.id, BATCH]);
    for (const r of rs) {
      await q(`INSERT INTO opportunity_criteria (opportunity_id, key, label, operator, value_num, value_text, value_list, hard, source_wording, evidence_url, confidence, curated_batch)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [o.id, r.key, r.label, r.op, r.num ?? null, r.text ?? null, r.list ?? null, r.hard, r.wording ?? null, r.url, r.conf, BATCH]);
      rules++;
    }
    records++;
  }
  return { records, rules, missing };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  applyCriteriaBatch().then((r) => { console.log(`criteria batch 1: ${r.rules} rules on ${r.records} records${r.missing.length ? `; not found: ${r.missing.join(', ')}` : ''}`); return pool.end(); })
    .catch((e) => { console.error(e.message); process.exit(1); });
}
