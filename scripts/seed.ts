/**
 * Seeds SYNTHETIC demo data for local development and demos. Every organisation, programme, amount and URL here is
 * invented, flagged is_demo=true, prefixed "[DEMO]", and uses the reserved .invalid domain so nothing can be mistaken
 * for, or resolve to, a real funder. Never run against production.
 */
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { pool, q, one } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { config } from '../src/config.js';

const days = (n: number) => new Date(Date.now() + n * 86_400_000);

async function main() {
  if (config.isProd) throw new Error('Refusing to seed demo data in production.');
  await migrate(false);
  const existing = await one(`SELECT 1 FROM organizations WHERE is_demo LIMIT 1`);
  if (existing) { console.log('Demo data already present. To reseed: npm run seed -- --reset'); if (!process.argv.includes('--reset')) return; await reset(); }

  const pw = process.env.SEED_PASSWORD || crypto.randomBytes(9).toString('base64url');
  const hash = await bcrypt.hash(pw, 12);
  const mk = async (email: string, name: string, role = 'user') => (await one<any>(`INSERT INTO users (email, display_name, password_hash, platform_role) VALUES ($1,$2,$3,$4)
    ON CONFLICT (email) DO UPDATE SET password_hash=$3 RETURNING id`, [email, name, hash, role])).id;
  const founder = await mk('founder@demo.fundscout.invalid', 'Demo Founder');
  const teammate = await mk('teammate@demo.fundscout.invalid', 'Demo Teammate');
  await mk('advisor@demo.fundscout.invalid', 'Demo Advisor');
  await mk('curator@demo.fundscout.invalid', 'Demo Curator', 'curator');
  await mk('admin@demo.fundscout.invalid', 'Demo Platform Admin', 'platform_admin');

  const ws = (await one<any>(`INSERT INTO workspaces (legal_name, trading_name) VALUES ('[DEMO] Sample Agri AI Pvt Ltd','[DEMO] Sample Agri AI') RETURNING id`)).id;
  await q(`INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1,$2,'owner'),($1,$3,'fundraiser'),($1,(SELECT id FROM users WHERE email='advisor@demo.fundscout.invalid'),'viewer')`, [ws, founder, teammate]);
  await q(`INSERT INTO startup_profiles (workspace_id, website, country_of_incorporation, operating_geographies, incorporation_date, entity_type, description, sector, business_model, customer_type, stage, technology_focus, themes)
    VALUES ($1,'https://sample-agri-ai.invalid','IN','{IN-MH,IN-KA}','2023-03-15','private_limited','[DEMO] Synthetic startup used to test FundScout: crop advisory app for smallholder farmers.','agritech','b2b2c','smallholder farmers via FPOs','seed','{ai,satellite imagery}','{agriculture,climate,rural_livelihoods}')`, [ws]);
  await q(`INSERT INTO funding_preferences (workspace_id, funding_types, stages, target_amount, currency, instrument, geo_scope, intl_priority) VALUES ($1,'{grant,government_scheme,equity,accelerator}','{seed}',5000000,'INR','grant or equity','india_plus_international','india_first')`, [ws]);
  await q(`INSERT INTO profile_facts (workspace_id, key, value_num, currency, period, valid_from, verification, created_by) VALUES ($1,'revenue_annual',4000000,'INR','FY2025-26 (synthetic)','2026-04-01','self_reported',$2)`, [ws, founder]);
  await q(`INSERT INTO profile_facts (workspace_id, key, value_num, verification, created_by) VALUES ($1,'team_size',9,'self_reported',$2)`, [ws, founder]);
  await q(`INSERT INTO profile_facts (workspace_id, key, value_text, verification, created_by) VALUES ($1,'dpiit_recognised','yes','verified',$2)`, [ws, founder]);

  const org = async (name: string, category: string, rolling = 'unknown', extra: any = {}) => (await one<any>(`INSERT INTO organizations (name, category, website, description, accepts_rolling_pitches, submission_route, evidence_urls, verification, last_checked_at, is_demo, geographies, sectors)
    VALUES ($1,$2,$3,$4,$5,$6,$7,'unconfirmed',now(),true,$8,$9) RETURNING id`,
    [`[DEMO] ${name}`, category, `https://${name.toLowerCase().replace(/[^a-z]+/g, '-')}.example.invalid`, 'Synthetic organisation for testing. Not real.', rolling,
     extra.route ?? null, extra.evidence ?? [], extra.geos ?? ['IN'], extra.sectors ?? []])).id;
  const gov = await org('State Agri Innovation Mission', 'government');
  const fund = await org('Rural Impact Grant Foundation', 'foundation');
  const acc = await org('Harvest Accelerator', 'incubator_accelerator', 'confirmed', { route: 'https://harvest-accelerator.example.invalid/apply', evidence: ['https://harvest-accelerator.example.invalid/faq'] });
  const angels = await org('Deccan Angels Collective', 'angel_network', 'not_stated');
  const intl = await org('Global Climate Ag Challenge', 'competition', 'unknown', { geos: ['GLOBAL'] });
  const bank = await org('Kisan Credit Bank', 'bank_nbfc');
  const vc = await org('Seedfield Ventures', 'micro_vc', 'unknown');

  const src = (await one<any>(`INSERT INTO sources (organization_id, name, url, connector_type, status, cadence_hours, freshness_days, is_demo, access_notes)
    VALUES ($1,'[DEMO] State mission programme page','https://state-agri-innovation-mission.example.invalid/programmes','manual','active',24,14,true,'Synthetic source; manual connector so it is never fetched.') RETURNING id`, [gov])).id;
  await q(`INSERT INTO sources (name, url, connector_type, status, is_demo, access_notes) VALUES ('[DEMO] Broken feed example','https://broken-feed.example.invalid/rss','rss','paused',true,'Synthetic; paused.')`);

  const opp = async (o: any, criteria: any[] = []) => {
    const cols = Object.keys(o);
    const r = await one<any>(`INSERT INTO opportunities (${cols.join(',')}, is_demo, review_state) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')}, true, 'published') RETURNING id`, Object.values(o));
    for (const c of criteria) {
      await q(`INSERT INTO opportunity_criteria (opportunity_id, key, label, operator, value_num, value_text, value_list, currency, hard, source_wording, evidence_url, confidence) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [r.id, c.key, c.label, c.op, c.num ?? null, c.text ?? null, c.list ?? null, c.cur ?? null, c.hard ?? true, c.wording ?? null, c.ev ?? null, c.conf ?? 'high']);
    }
    await q(`INSERT INTO opportunity_sources (opportunity_id, source_id, url, verification, evidence_quote) VALUES ($1,$2,$3,'unconfirmed','Synthetic evidence for demo purposes.')`, [r.id, o.organization_id === gov ? src : null, (o.application_url ?? 'https://evidence.example.invalid/') ]);
    await q(`INSERT INTO opportunity_versions (opportunity_id, version, snapshot) VALUES ($1,1,'{"seed":true}')`, [r.id]);
    return r.id;
  };
  const ev = 'https://state-agri-innovation-mission.example.invalid/guidelines.pdf';
  await opp({ organization_id: gov, name: '[DEMO] Agri-Tech Scale-up Grant 2027', lead_type: 'open_call', category: 'grant', summary: 'Synthetic grant for agritech startups scaling farmer-facing technology. Used to demonstrate the revenue blocker example.',
    geographies: ['IN'], sectors: ['agritech'], stages: ['seed', 'series_a'], themes: ['agriculture', 'rural_livelihoods'], amount_max: 5000000, currency: 'INR', amount_text: 'Up to ₹50 lakh (synthetic)',
    application_url: 'https://state-agri-innovation-mission.example.invalid/apply', application_steps: 'Register on the portal, fill the online form, upload deck and financials.',
    required_documents: ['Pitch deck', 'Audited financials for last year', 'Certificate of incorporation', 'DPIIT recognition certificate'],
    deck_requirements: JSON.stringify([
      { id: 'r1', label: 'Problem and solution', keywords: ['problem', 'solution'], explicit: true, source_url: ev, quote: 'Describe the problem addressed and the proposed solution (synthetic).' },
      { id: 'r2', label: 'Impact on farmers', keywords: ['impact', 'farmers', 'beneficiar'], explicit: true, source_url: ev, quote: 'Quantify impact on farmer incomes (synthetic).' },
      { id: 'r3', label: 'Fund utilisation plan', keywords: ['use of funds', 'fund utilisation', 'fund utilization'], explicit: true, source_url: ev, quote: 'Provide a fund utilisation plan (synthetic).' },
      { id: 'r4', label: 'Financial projections (3 years)', keywords: ['projections', 'financials', 'p&l'], explicit: true, source_url: ev, quote: 'Three-year financial projections (synthetic).' }]),
    deadline_at: days(18), deadline_timezone: 'Asia/Kolkata', deadline_basis: 'confirmed', status: 'open', last_checked_at: days(-2), confidence: 'high', verification: 'unconfirmed' }, [
    { key: 'revenue_annual', label: 'Annual revenue', op: 'gte', num: 5000000, cur: 'INR', wording: 'Applicants must have minimum annual revenue of ₹50 lakh in the last financial year (synthetic).', ev },
    { key: 'country_of_incorporation', label: 'Incorporated in India', op: 'in', list: ['IN'], wording: 'Registered in India (synthetic).', ev },
    { key: 'dpiit_recognised', label: 'DPIIT recognition', op: 'eq', text: 'yes', wording: 'DPIIT-recognised startups only (synthetic).', ev },
    { key: 'company_age_years', label: 'Company age', op: 'lte', num: 10, wording: 'Incorporated within the last 10 years (synthetic).', ev },
  ]);
  await opp({ organization_id: fund, name: '[DEMO] Rural Livelihoods Innovation Grant', lead_type: 'open_call', category: 'grant', summary: 'Synthetic early-stage grant for technology that improves rural incomes.',
    geographies: ['IN'], sectors: ['agritech', 'fintech'], stages: ['pre_seed', 'seed'], themes: ['rural_livelihoods', 'gender_impact'], amount_min: 1000000, amount_max: 2500000, currency: 'INR',
    application_url: 'https://rural-impact-grant-foundation.example.invalid/apply', deadline_at: days(4), deadline_timezone: 'Asia/Kolkata', deadline_basis: 'source_reported', status: 'open', last_checked_at: days(-1), confidence: 'medium' }, [
    { key: 'team_size', label: 'Team size', op: 'lte', num: 25, wording: 'Teams of up to 25 people (synthetic).', ev: 'https://rural-impact-grant-foundation.example.invalid/rules' },
    { key: 'women_led', label: 'Women-led', op: 'eq', text: 'yes', hard: false, wording: 'Preference for women-led teams (synthetic).', ev: 'https://rural-impact-grant-foundation.example.invalid/rules', conf: 'medium' },
  ]);
  await opp({ organization_id: acc, name: '[DEMO] Harvest Accelerator — rolling admissions', lead_type: 'rolling_confirmed', category: 'accelerator', summary: 'Synthetic accelerator that states it reviews applications on a rolling basis.',
    geographies: ['IN'], sectors: ['agritech', 'climate'], stages: ['pre_seed', 'seed'], themes: ['agriculture', 'climate'], amount_text: 'Not publicly confirmed', deadline_basis: 'rolling', status: 'rolling',
    application_url: 'https://harvest-accelerator.example.invalid/apply', last_checked_at: days(-5), confidence: 'high' });
  await opp({ organization_id: angels, name: '[DEMO] Deccan Angels Collective', lead_type: 'potential_investor', category: 'equity', summary: 'Synthetic angel network. Past (synthetic) deals suggest interest in agri and rural fintech; ongoing pitch intake not confirmed.',
    geographies: ['IN-KA', 'IN-TG', 'IN-MH'], sectors: ['agritech', 'fintech', 'saas'], stages: ['pre_seed', 'seed'], deadline_basis: 'unknown', status: 'unknown', last_checked_at: days(-20), freshness_days: 14, confidence: 'medium' });
  await opp({ organization_id: vc, name: '[DEMO] Seedfield Ventures', lead_type: 'potential_investor', category: 'equity', summary: 'Synthetic micro-VC. No public statement about taking pitches.', geographies: ['IN'], sectors: ['any'], stages: ['seed'], deadline_basis: 'unknown', status: 'unknown', last_checked_at: days(-3), confidence: 'low' });
  await opp({ organization_id: intl, name: '[DEMO] Global Climate-Smart Agriculture Prize', lead_type: 'open_call', category: 'prize', is_international: true, summary: 'Synthetic international prize open to startups from any country.',
    geographies: ['GLOBAL'], sectors: ['agritech', 'climate'], stages: ['seed', 'series_a'], themes: ['climate', 'agriculture'], amount_max: 100000, currency: 'USD', deadline_at: days(45), deadline_timezone: 'UTC', deadline_basis: 'confirmed', status: 'open', last_checked_at: days(-4) }, [
    { key: 'revenue_annual', label: 'Annual revenue', op: 'gte', num: 50000, cur: 'USD', wording: 'Minimum USD 50,000 revenue (synthetic).', ev: 'https://global-climate-ag-challenge.example.invalid/rules' },
  ]);
  await opp({ organization_id: bank, name: '[DEMO] Agri Startup Working Capital Loan', lead_type: 'availability_unknown', category: 'debt', summary: 'Synthetic loan product. Current availability and terms not confirmed.',
    geographies: ['IN'], sectors: ['agritech'], stages: ['seed', 'series_a', 'later'], amount_text: 'Not publicly confirmed', deadline_basis: 'unknown', status: 'unknown', last_checked_at: days(-40), freshness_days: 30, confidence: 'low', verification: 'unavailable' });
  await opp({ organization_id: gov, name: '[DEMO] Farm Data Challenge (inferred deadline)', lead_type: 'open_call', category: 'prize', summary: 'Synthetic challenge whose deadline was inferred from an old poster; shows how inferred deadlines are labelled.',
    geographies: ['IN-MH'], sectors: ['agritech'], stages: ['idea', 'pre_seed', 'seed'], amount_max: 500000, currency: 'INR', deadline_at: days(10), deadline_basis: 'inferred', status: 'upcoming', last_checked_at: days(-6) });
  await opp({ organization_id: vc, name: '[DEMO] Seedfield Ventures backed a synthetic farm-credit startup', lead_type: 'historical', category: 'equity', summary: 'Synthetic historical lead to show how past activity is displayed.',
    geographies: ['IN'], sectors: ['agritech', 'fintech'], stages: ['seed'], historical_startup: '[DEMO] Example FarmCredit Co.', historical_description: 'Synthetic startup offering credit scoring for farmers.', historical_date: 'Approx. 2024 (synthetic)',
    amount_text: 'Not publicly confirmed', deadline_basis: 'unknown', status: 'announced', last_checked_at: days(-8) });

  console.log('\nSeeded SYNTHETIC demo data.');
  console.log('Demo accounts (all share one password):');
  for (const e of ['founder', 'teammate', 'advisor', 'curator', 'admin']) console.log(`  ${e}@demo.fundscout.invalid`);
  console.log(`Password: ${pw}`);
  console.log('Curator/admin accounts must set up an authenticator app on first sign-in (REQUIRE_ADMIN_MFA=true).');
}

async function reset() {
  await q(`DELETE FROM workspaces WHERE legal_name LIKE '[DEMO]%'`);
  await q(`DELETE FROM opportunities WHERE is_demo`);
  await q(`DELETE FROM sources WHERE is_demo`);
  await q(`DELETE FROM organizations WHERE is_demo`);
}

main().then(() => pool.end()).catch((e) => { console.error(e); process.exit(1); });
