/**
 * REAL catalog starter entries. Each field below was read from the cited primary source on CHECKED_ON.
 * Anything not stated by the source is left empty (Unknown). Current open/closed status is NOT asserted:
 * the records use status "unknown" until a curator confirms a live call.
 * Re-running is safe (existing names are skipped). Sources are created as manual with status "draft": a curator
 * must review terms/robots and activate them.
 */
import { pool, q, one } from '../src/db.js';
import { migrate } from '../src/migrate.js';

const CHECKED_ON = '2026-12-17T09:30:00Z';

async function org(o: any) {
  const ex = await one<any>(`SELECT id FROM organizations WHERE name=$1 AND NOT is_demo`, [o.name]);
  if (ex) return ex.id as string;
  return (await one<any>(
    `INSERT INTO organizations (name, category, website, description, geographies, support_types, evidence_urls, verification, last_checked_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [o.name, o.category, o.website, o.description, o.geographies, o.support_types, o.evidence, o.verification, CHECKED_ON],
  )).id as string;
}

async function source(orgId: string, name: string, url: string, notes: string) {
  if (await one(`SELECT 1 FROM sources WHERE url=$1`, [url])) return;
  await q(`INSERT INTO sources (organization_id, name, url, connector_type, status, cadence_hours, freshness_days, access_notes, last_success_at) VALUES ($1,$2,$3,'manual','draft',168,30,$4,$5)`,
    [orgId, name, url, notes, CHECKED_ON]);
}

async function opp(o: Record<string, unknown>, criteria: any[], evidence: { url: string; quote: string }[]) {
  if (await one(`SELECT 1 FROM opportunities WHERE name=$1 AND NOT is_demo`, [o.name])) return;
  const cols = Object.keys(o);
  const r = await one<any>(`INSERT INTO opportunities (${cols.join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')}) RETURNING id`, Object.values(o));
  for (const c of criteria) {
    await q(`INSERT INTO opportunity_criteria (opportunity_id, key, label, operator, value_num, value_text, hard, source_wording, evidence_url, confidence) VALUES ($1,$2,$3,$4,$5,$6,true,$7,$8,$9)`,
      [r.id, c.key, c.label, c.op, c.num ?? null, c.text ?? null, c.wording, c.ev, c.conf ?? 'high']);
  }
  for (const e of evidence) {
    await q(`INSERT INTO opportunity_sources (opportunity_id, url, observed_at, evidence_quote, verification) VALUES ($1,$2,$3,$4,'verified')`, [r.id, e.url, CHECKED_ON, e.quote]);
  }
  await q(`INSERT INTO opportunity_versions (opportunity_id, version, snapshot) VALUES ($1,1,'{"seed":"catalog"}')`, [r.id]);
}

async function main() {
  await migrate(false);

  // 1. Startup India Seed Fund Scheme -----------------------------------------------------------------
  const SISFS_PDF = 'https://www.startupindia.gov.in/content/dam/invest-india/Templates/public/Guidelines%20for%20Startup%20India%20Seed%20Fund%20Scheme.pdf';
  const dpiit = await org({
    name: 'DPIIT — Startup India (Ministry of Commerce and Industry)', category: 'government', website: 'https://www.startupindia.gov.in/',
    description: 'Central government startup programme portal.', geographies: ['IN'], support_types: ['government_scheme', 'grant', 'debt'], evidence: [SISFS_PDF], verification: 'verified',
  });
  await source(dpiit, 'Startup India Seed Fund Scheme portal', 'https://seedfund.startupindia.gov.in/',
    'Portal is a JavaScript app; a plain fetch returns no content (checked 2026-12-17). Keep manual, or ask DPIIT for a feed/API.');
  await opp({
    organization_id: dpiit, name: 'Startup India Seed Fund Scheme (SISFS)', lead_type: 'availability_unknown', category: 'government_scheme',
    geographies: ['IN'], sectors: ['any'], stages: ['idea', 'pre_seed', 'seed'],
    summary: 'Seed funding disbursed through selected incubators across India: a grant for proof of concept, prototype or product trials, and convertible debentures or debt-linked instruments for market entry, commercialisation or scale-up (per scheme guidelines). Whether incubators are accepting applications now is not confirmed here.',
    amount_max: 5000000, currency: 'INR',
    amount_text: 'Up to Rs 20 lakh grant (proof of concept / prototype / trials); up to Rs 50 lakh via convertible debentures or debt-linked instruments (per guidelines)',
    application_steps: 'Per the guidelines, apply to up to three incubators selected as disbursing partners, ranked by preference, through the Seed Fund portal.',
    application_url: 'https://seedfund.startupindia.gov.in/',
    deadline_basis: 'unknown', status: 'unknown', last_checked_at: CHECKED_ON, freshness_days: 30, confidence: 'high', verification: 'verified', review_state: 'published',
  }, [
    { key: 'dpiit_recognised', label: 'DPIIT recognition', op: 'eq', text: 'yes', wording: 'A startup, recognized by DPIIT, incorporated not more than 2 years ago at the time of application', ev: SISFS_PDF },
    { key: 'company_age_years', label: 'Incorporated within 2 years', op: 'lte', num: 2, wording: 'incorporated not more than 2 years ago at the time of application', ev: SISFS_PDF },
    { key: 'custom', label: 'Prior government support of at most Rs 10 lakh', op: 'manual', wording: 'should not have received more than Rs 10 lakh of monetary support', ev: SISFS_PDF },
    { key: 'custom', label: 'Indian promoters hold at least 51%', op: 'manual', wording: 'Shareholding by Indian promoters in the startup should be at least 51% at the time of application to incubator', ev: SISFS_PDF },
  ], [{ url: SISFS_PDF, quote: 'Up to Rs. 20 Lakhs as grant for validation of Proof of Concept, or prototype development, or product trials.' }]);

  // 2. BIRAC Biotechnology Ignition Grant ------------------------------------------------------------------
  const birac = await org({
    name: 'BIRAC (Biotechnology Industry Research Assistance Council)', category: 'public_fund', website: 'https://birac.nic.in/',
    description: 'Public-sector enterprise supporting biotech innovation.', geographies: ['IN'], support_types: ['grant'], evidence: ['https://birac.nic.in/big.php'], verification: 'verified',
  });
  await source(birac, 'BIRAC BIG scheme page', 'https://birac.nic.in/big.php',
    'Official page says calls are announced on 1 January and 1 July. Check robots/terms before switching to the page monitor. A newer guidelines PDF (Nov 2025) exists and has not been reviewed yet.');
  await opp({
    organization_id: birac, name: 'BIRAC Biotechnology Ignition Grant (BIG)', lead_type: 'availability_unknown', category: 'grant',
    geographies: ['IN'], sectors: ['biotech'], stages: ['idea', 'pre_seed'],
    summary: 'Early-stage grant to take an idea to proof of concept. The official page says calls are announced twice a year (1 January and 1 July) and typically stay open about 45 days. A current call has not been confirmed here.',
    amount_max: 5000000, currency: 'INR', amount_text: 'Up to INR 50 lakh grant-in-aid for 18 months (per official page)', application_url: 'https://birac.nic.in/big.php',
    deadline_basis: 'unknown', status: 'unknown', last_checked_at: CHECKED_ON, freshness_days: 14, confidence: 'medium', verification: 'verified', review_state: 'published',
  }, [
    { key: 'custom', label: 'Incubatee or company with a functional R&D lab', op: 'manual', wording: 'Applicant must be an incubatee or a registered company with a functional R&D laboratory (paraphrased from the official page; read the current guidelines).', ev: 'https://www.birac.nic.in/description_new.php?id=275', conf: 'medium' },
  ], [{ url: 'https://birac.nic.in/big.php', quote: 'BIG provides early-stage funding support of INR 50 Lakhs as grant-in-aid ... for a period of 18 months.' }]);

  // 3. Credit Guarantee Scheme for Startups (organisation only) ----------------------------------------------
  const cg = await org({
    name: 'Credit Guarantee Scheme for Startups (DPIIT)', category: 'government', website: 'https://www.startupindia.gov.in/content/sih/en/credit-guarantee-scheme-for-startups.html',
    description: 'Guarantee cover on loans to DPIIT-recognised startups from scheduled commercial banks and NBFCs. Limits have been revised over time; confirm current limits on the official notification.',
    geographies: ['IN'], support_types: ['debt'], evidence: ['https://www.startupindia.gov.in/content/sih/en/bloglist/blogs/Credit-guarantee.html'], verification: 'secondary',
  });
  await source(cg, 'CGSS page on Startup India', 'https://www.startupindia.gov.in/content/sih/en/credit-guarantee-scheme-for-startups.html',
    'Only a Startup India blog post was read (2026-12-17); limits not recorded because they may be outdated. Read the official notification and the NCGTC page before creating an opportunity record.');

  console.log('Catalog starter entries loaded: 3 organisations, 3 draft sources, 2 published records with status unknown.');
}

main().then(() => pool.end()).catch((e) => { console.error(e); process.exit(1); });
