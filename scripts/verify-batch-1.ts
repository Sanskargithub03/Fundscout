/**
 * Verification batch 1 for the user's 207-row list (batch "user-list-2026-12-17"), checked on 17 Dec 2026.
 * Each entry records only what the official page said when it was fetched. "follow_up" means the official site
 * could not be read (JavaScript-only, robots.txt, site error) or did not confirm the key facts. Those rows stay unverified.
 * Verified rows get an organisation (verification=verified) and a draft manual source. Investors and programmes with
 * a verified focus also get a "Potential investor lead" record, which never claims they are taking pitches now.
 * Usage: npx tsx scripts/verify-batch-1.ts
 */
import { pool, q, one, tx } from '../src/db.js';
import { migrate } from '../src/migrate.js';

const BATCH = 'user-list-2026-12-17';
const CHECKED = '2026-12-17T10:30:00Z';

type Lead = { sectors: string[]; stages: string[]; category: string; summary: string; amount_text?: string; submission_route?: string; geographies?: string[]; is_international?: boolean };
type Entry = {
  row: number; status: 'verified' | 'needs_follow_up';
  official: string; evidence: string; note: string; discrepancy?: string;
  linkOrg?: string;       // existing organisation name to link instead of creating a new one
  lead?: Lead;
};

const E: Entry[] = [
  // ---- Government schemes and organisations ----
  { row: 1, status: 'verified', linkOrg: 'DPIIT — Startup India (Ministry of Commerce and Industry)', official: 'https://www.startupindia.gov.in/', evidence: 'https://www.startupindia.gov.in/content/dam/invest-india/Templates/public/Guidelines%20for%20Startup%20India%20Seed%20Fund%20Scheme.pdf', note: 'Guidelines: up to Rs 20 lakh grant; up to Rs 50 lakh via convertible debentures/debt-linked instruments; DPIIT-recognised, incorporated not more than 2 years ago; apply to up to three incubators.', discrepancy: 'List does not mention the 2-year age limit, the Rs 10 lakh prior-support cap or the 51% Indian promoter rule.' },
  { row: 2, status: 'verified', official: 'https://www.sidbiventure.co.in/', evidence: 'https://www.sidbiventure.co.in/', note: 'Investment management company and wholly owned subsidiary of SIDBI (incorporated 1999). Applicants are asked to email the specific fund; investment appears to be through its managed funds.' },
  { row: 3, status: 'needs_follow_up', official: 'https://www.startupindia.gov.in/content/sih/en/credit-guarantee-scheme-for-startups.html', evidence: 'https://www.startupindia.gov.in/content/sih/en/bloglist/blogs/Credit-guarantee.html', note: 'Only a Startup India blog post confirmed the scheme (DPIIT-recognised startups; loans from scheduled commercial banks and NBFCs). The NCGTC home page did not mention CGSS. Current limits are not confirmed.' },
  { row: 4, status: 'verified', official: 'https://nidhi.dst.gov.in/', evidence: 'https://nidhi.dst.gov.in/about-department/about-nidhi/', note: 'NIDHI PRAYAS: "Support from Idea to Prototype" (DST NIDHI component).', discrepancy: 'The "up to ~Rs 10L" amount in the list is not confirmed on this page.' },
  { row: 5, status: 'verified', official: 'https://nidhi.dst.gov.in/', evidence: 'https://nidhi.dst.gov.in/about-department/about-nidhi/', note: 'NIDHI Seed Support System: "Providing early stage investment". The site menu now calls it NIDHI Seed Support Program (NIDHI-SSP).', discrepancy: 'Name now shown as NIDHI-SSP; the "up to ~Rs 50L" amount is not confirmed on this page.' },
  { row: 6, status: 'verified', official: 'https://nidhi.dst.gov.in/', evidence: 'https://nidhi.dst.gov.in/nidhieir/', note: 'Up to Rs 30,000 per month (minimum Rs 10,000) for graduate students, for at most 12 months. Students apply through NIDHI-EIR centres at selected TBIs.' },
  { row: 7, status: 'verified', official: 'https://nidhi.dst.gov.in/', evidence: 'https://nidhi.dst.gov.in/about-department/about-nidhi/', note: 'NIDHI Accelerator: "Startup Acceleration Programme — fast tracking a start-up through focused intervention".' },
  { row: 8, status: 'verified', linkOrg: 'BIRAC (Biotechnology Industry Research Assistance Council)', official: 'https://birac.nic.in/', evidence: 'https://birac.nic.in/big.php', note: 'BIG: up to INR 50 lakh grant-in-aid for 18 months. Calls are announced on 1 January and 1 July and typically stay open about 45 days.' },
  { row: 11, status: 'verified', official: 'https://aim.gov.in/', evidence: 'https://aim.gov.in/', note: 'Government of India flagship innovation initiative. Runs Atal Incubation Centres (72 listed), Atal New India Challenges, RISE Accelerator, AIM-Prime and the Deeptech Reactor Program. The site says the application portals for setting up ATL/AIC/ACIC are not currently open.' },
  { row: 12, status: 'needs_follow_up', official: 'https://aim.gov.in/', evidence: 'https://aim.gov.in/', note: 'AIM lists 72 Atal Incubation Centres. How startups apply to an individual AIC was not found on the AIM home page.' },
  { row: 13, status: 'needs_follow_up', official: 'https://msh.meity.gov.in/', evidence: 'https://msh.meity.gov.in/', note: 'Site is JavaScript-only, so no content could be read automatically. Check manually.' },
  { row: 17, status: 'needs_follow_up', official: 'https://indiaai.gov.in/', evidence: 'https://indiaai.gov.in/', note: 'Home page describes IndiaAI as a MeitY umbrella programme but does not list startup support or current calls.' },
  { row: 18, status: 'verified', official: 'https://tdb.gov.in/', evidence: 'https://tdb.gov.in/', note: 'Provides financial assistance to Indian industrial concerns for developing and commercialising indigenous technology, or adapting imported technology.', discrepancy: 'Whether support is a loan, equity or grant is not stated on the home page (see "Modes of Funding").' },
  { row: 20, status: 'verified', official: 'https://idex.gov.in/', evidence: 'https://idex.gov.in/', note: 'Runs challenges (DISC, Open Challenge, Thematic Open Challenge) for Indian startups, MSMEs and individual innovators in defence technology. ADITI is listed.', discrepancy: 'Grant amounts (~Rs 1.5 Cr, ADITI larger) are not stated on the home page.' },
  { row: 25, status: 'needs_follow_up', official: 'https://www.kvic.gov.in/', evidence: 'https://www.kvic.gov.in/', note: 'KVIC site disallows automated access (robots.txt), so it was not read. Check manually.' },
  { row: 26, status: 'needs_follow_up', official: 'https://www.mudra.org.in/', evidence: 'https://www.mudra.org.in/', note: 'MUDRA site names Shishu, Kishore and Tarun and says loans "up to 10 lakh" for non-corporate, non-farm small/micro enterprises, given by commercial banks, RRBs, small finance banks, MFIs and NBFCs.', discrepancy: 'List says up to Rs 20L with Tarun Plus; the MUDRA page read still says up to Rs 10 lakh. Confirm the current limit.' },
  { row: 27, status: 'verified', official: 'https://www.standupmitra.in/', evidence: 'https://www.standupmitra.in/', note: 'Facilitates bank loans between Rs 10 lakh and Rs 1 crore for at least one SC/ST borrower and at least one woman borrower per bank branch.' },
  { row: 28, status: 'verified', official: 'https://www.cgtmse.in/', evidence: 'https://www.cgtmse.in/', note: 'Guarantees collateral-free credit from member lending institutions to micro and small enterprises. Guarantee ceiling raised from Rs 500 lakh to Rs 10 crore.' },
  { row: 29, status: 'needs_follow_up', official: 'https://www.sidbi.in/', evidence: 'https://www.sidbi.in/', note: 'SIDBI home page names the Fund of Funds for Startups (FFS) and FFS 2.0. A "Startup Mitra" or direct startup loan product was not found.' },
  { row: 31, status: 'needs_follow_up', official: 'https://rkvy.da.gov.in/', evidence: 'https://rkvy.da.gov.in/', note: 'Official RKVY site returned an error when fetched. Current agri-startup grant amounts are not confirmed.' },
  { row: 32, status: 'verified', official: 'https://nabard.org/nabventures.aspx', evidence: 'https://nabard.org/nabventures.aspx', note: 'Wholly owned NABARD subsidiary managing NABVENTURES Fund I (target corpus INR 500 crore). Invests in early to mid-stage startups in agriculture, agtech, agri-biotech, food, agri/rural fintech and rural businesses. Contact by email listed on the page; no formal pitch form.',
    lead: { category: 'equity', sectors: ['agritech', 'fintech', 'climate'], stages: ['seed', 'series_a', 'series_b'], summary: 'NABARD subsidiary investing in early to mid-stage agriculture, agtech, agri-biotech, food, agri/rural fintech and rural businesses (per nabard.org). Whether it is taking new pitches now is not confirmed.', submission_route: 'https://nabard.org/nabventures.aspx' } },
  { row: 33, status: 'needs_follow_up', official: 'https://pmfme.mofpi.gov.in/', evidence: 'https://pmfme.mofpi.gov.in/', note: 'Page content could not be read (no subsidy details returned). Check manually.' },
  // ---- State programmes ----
  { row: 36, status: 'needs_follow_up', official: 'https://startup.karnataka.gov.in/', evidence: 'https://startup.karnataka.gov.in/', note: 'Karnataka Startup Cell home page links the Karnataka Startup Policy 2015 but does not describe Elevate or Idea2PoC amounts.' },
  { row: 37, status: 'verified', official: 'https://startupmission.kerala.gov.in/', evidence: 'https://startupmission.kerala.gov.in/', note: 'Offers Early Stage Funding, a Women Productisation Grant (women and transgender-led startups), a Fund of Funds and a Creative Economy Fund. Apply via "Submit Your Idea".', discrepancy: 'Amounts are not stated on the home page.' },
  { row: 38, status: 'needs_follow_up', official: 'https://startuptn.in/', evidence: 'https://startuptn.in/', note: 'Site is JavaScript-only; TANSEED details could not be read automatically.' },
  { row: 39, status: 'verified', official: 'https://t-hub.co/', evidence: 'https://t-hub.co/', note: 'Hyderabad startup enabler running programmes such as the Foundation Program, AIC T-Hub sector programmes and corporate innovation challenges. Some programmes show "Apply Now".' },
  { row: 42, status: 'needs_follow_up', official: 'https://msins.in/', evidence: 'https://msins.in/', note: 'Site is JavaScript-only, so no content could be read automatically.' },
  // ---- Incubators, accelerators and programmes ----
  { row: 54, status: 'needs_follow_up', official: 'https://www.ciie.co/', evidence: 'https://www.ciie.co/', note: 'Site robots.txt could not be read, so the page was not fetched.' },
  { row: 55, status: 'verified', official: 'https://www.nsrcel.org/', evidence: 'https://www.nsrcel.org/', note: 'IIM Bangalore incubator offering accelerator programmes, curated investor connects and challenges. Listed as open on 17 Dec 2026: Impact Orbit (AgeTech; Skilling and Livelihood), Circular Bharat Accelerator, Women Startup Program.' },
  { row: 64, status: 'verified', official: 'https://villgro.org/', evidence: 'https://villgro.org/programs/', note: 'Incubates social enterprises. Sectors include Climate-Smart Agriculture, Healthcare, Climate Action and Inclusive Livelihoods. Has an "Apply for Incubation" form; several programmes were tagged "Applications open" on 17 Dec 2026.',
    lead: { category: 'accelerator', sectors: ['agritech', 'healthtech', 'climate'], stages: ['idea', 'pre_seed', 'seed'], summary: 'Incubator for social enterprises with programmes in climate-smart agriculture, healthcare, climate action and inclusive livelihoods (per villgro.org). Check each programme page for current calls.', submission_route: 'https://villgro.org/programs/' } },
  { row: 65, status: 'verified', official: 'https://www.socialalpha.org/', evidence: 'https://www.socialalpha.org/', note: 'Offers catalytic grants and seed investments, market access, regulatory support and labs, in energy, resources, materials, food systems and health. Has a "Pitch to Us" button.',
    lead: { category: 'accelerator', sectors: ['climate', 'agritech', 'healthtech'], stages: ['idea', 'pre_seed', 'seed'], summary: 'Offers catalytic grants and seed investment for innovations in energy, resources, materials, food systems and health (per socialalpha.org). Has a "Pitch to Us" route; availability of specific programmes varies.', submission_route: 'https://www.socialalpha.org/' } },
  { row: 72, status: 'verified', official: 'https://www.ycombinator.com/', evidence: 'https://www.ycombinator.com/deal', note: 'Standard deal: USD 500,000 total, of which USD 125,000 is for 7% and USD 375,000 is an uncapped MFN SAFE.',
    lead: { category: 'accelerator', sectors: ['any'], stages: ['idea', 'pre_seed', 'seed'], geographies: ['GLOBAL'], is_international: true, amount_text: 'USD 500,000 standard deal (USD 125k for 7% + USD 375k uncapped MFN SAFE), per ycombinator.com/deal', summary: 'US accelerator with a published standard deal. Batch application dates are not recorded here; check the official site.', submission_route: 'https://www.ycombinator.com/' } },
  { row: 75, status: 'verified', official: 'https://surge.peakxv.com/', evidence: 'https://surge.peakxv.com/', note: 'Invests USD 500k to USD 5M in seed capital from Peak XV, with full-stack programme support. Apply via surge.peakxv.com/apply.',
    lead: { category: 'accelerator', sectors: ['any'], stages: ['pre_seed', 'seed'], amount_text: 'USD 500k to USD 5M seed (per surge.peakxv.com)', summary: 'Peak XV early-stage programme with seed investment and hands-on support.', submission_route: 'https://surge.peakxv.com/apply' } },
  // ---- Investors ----
  { row: 94, status: 'verified', official: 'https://omnivore.vc/', evidence: 'https://omnivore.vc/', note: 'Site describes Omnivore as a VC firm investing in entrepreneurs building resilient agrifood systems. Stage and pitch route are not stated on the home page.',
    lead: { category: 'equity', sectors: ['agritech'], stages: [], summary: 'VC firm investing in entrepreneurs building resilient agrifood systems (per omnivore.vc). Stage and pitch route are not publicly stated on the home page.' } },
  { row: 115, status: 'verified', official: 'https://www.ankurcapital.com/', evidence: 'https://www.ankurcapital.com/', note: 'Early-stage VC investing in digital and deep science technologies, pre-seed to Series A; initial cheques USD 500K–2M. FAQ says founders can write in directly ("We read everything").', discrepancy: 'The list says "science, deeptech, agri"; the home page does not mention agriculture.',
    lead: { category: 'equity', sectors: ['deeptech'], stages: ['pre_seed', 'seed', 'series_a'], amount_text: 'Initial cheques USD 500K to 2M (per ankurcapital.com)', summary: 'Early-stage VC backing scientists and engineers in digital and deep science technologies. Its FAQ invites founders to write in directly.', submission_route: 'https://www.ankurcapital.com/' } },
  { row: 116, status: 'needs_follow_up', official: 'https://www.aavishkaarcapital.in/', evidence: 'https://www.aavishkaarcapital.in/', note: 'Home page gives no investment criteria or submission route. Check the About and Offerings pages.' },
  { row: 118, status: 'needs_follow_up', official: 'https://www.unitusventures.com/', evidence: 'https://www.unitusventures.com/', note: 'Site robots.txt could not be read, so the page was not fetched.' },
  { row: 133, status: 'verified', official: 'https://www.100x.vc/', evidence: 'https://www.100x.vc/', note: 'Invests in early-stage startups using India SAFE (iSAFE) notes.', discrepancy: 'Cheque size and how to apply are not stated on the home page.',
    lead: { category: 'equity', sectors: ['any'], stages: ['pre_seed', 'seed'], summary: 'Early-stage VC that invests using India SAFE notes (per 100x.vc). Cheque size and application route are not stated on the home page.' } },
  { row: 136, status: 'verified', official: 'https://zerodha.com/z-connect/rainmatter', evidence: 'https://zerodha.com/z-connect/rainmatter', note: 'Zerodha describes Rainmatter as its fund for fintech, health, climate and deep tech. How to reach out is not stated on that page.',
    lead: { category: 'equity', sectors: ['fintech', 'healthtech', 'climate', 'deeptech'], stages: [], summary: "Zerodha's fund for fintech, health, climate and deep tech (per zerodha.com). Stage and pitch route are not stated on the page read." } },
  { row: 152, status: 'verified', official: 'https://iangroup.vc/', evidence: 'https://iangroup.vc/submit-plan/', note: 'indianangelnetwork.com redirects to iangroup.vc. IAN describes 20+ years of early-stage investing. Its "Submit Plan" page has an "Apply Now" form; IANPL "acts as an introducer between the investor and start-up companies".', discrepancy: 'Now branded IAN Group (iangroup.vc).',
    lead: { category: 'equity', sectors: ['any'], stages: ['seed', 'series_a'], summary: 'Early-stage angel network and funds (IAN Angel Fund, IAN Alpha Fund). Its site has a "Submit Plan" application form.', submission_route: 'https://iangroup.vc/submit-plan/' } },
  { row: 153, status: 'needs_follow_up', official: 'https://www.mumbaiangels.com/', evidence: 'https://www.mumbaiangels.com/', note: 'Site returned an error when fetched.' },
  { row: 159, status: 'verified', official: 'https://lvxventures.com/', evidence: 'https://lvxventures.com/', note: 'letsventure.com redirects to lvxventures.com (LVX). Offers fundraising, mentoring and an investor community; founders sign up via "Raise Funds for My Startup".', discrepancy: 'LetsVenture is now branded LVX.',
    lead: { category: 'equity', sectors: ['any'], stages: ['pre_seed', 'seed'], summary: 'Online fundraising platform (formerly LetsVenture) connecting founders with angel investors. Founders sign up via the site.', submission_route: 'https://lvxventures.com/founders' } },
];

async function main() {
  await migrate(false);
  let verified = 0, followUp = 0, leads = 0;
  for (const e of E) {
    const r = await one<any>(`SELECT * FROM catalog_imports WHERE batch=$1 AND row_no=$2`, [BATCH, e.row]);
    if (!r) { console.warn(`row ${e.row} not found`); continue; }
    await tx(async (c) => {
      let orgId = r.organization_id, srcId = r.source_id;
      if (e.status === 'verified' && !orgId) {
        if (e.linkOrg) orgId = (await one<any>(`SELECT id FROM organizations WHERE name=$1 AND NOT is_demo`, [e.linkOrg], c))?.id;
        if (!orgId) {
          orgId = (await one<any>(`INSERT INTO organizations (name, category, website, description, evidence_urls, verification, last_checked_at, submission_route, accepts_rolling_pitches, sectors, stages, geographies)
            VALUES ($1,$2,$3,$4,$5,'verified',$6,$7,'unknown',$8,$9,$10) RETURNING id`,
            [r.name, r.mapped_category, e.official, e.note, [e.evidence], CHECKED, e.lead?.submission_route ?? null, e.lead?.sectors ?? [], e.lead?.stages ?? [], e.lead?.geographies ?? ['IN']], c)).id;
        }
        const existingSrc = await one<any>(`SELECT id FROM sources WHERE url=$1`, [e.evidence], c);
        srcId = existingSrc?.id ?? (await one<any>(`INSERT INTO sources (organization_id, name, url, connector_type, status, cadence_hours, freshness_days, access_notes, last_success_at)
          VALUES ($1,$2,$3,'manual','draft',168,30,$4,$5) RETURNING id`, [orgId, `${r.name} — official page`, e.evidence, 'From the user list; verified manually on 2026-12-17. Review terms and robots.txt before enabling automated checks.', CHECKED], c)).id;
        if (e.lead && !(await one(`SELECT 1 FROM opportunities WHERE organization_id=$1 AND owner_workspace_id IS NULL`, [orgId], c))) {
          const o = await one<any>(`INSERT INTO opportunities (organization_id, name, lead_type, category, summary, geographies, is_international, sectors, stages, amount_text, application_url, deadline_basis, status, last_checked_at, freshness_days, confidence, verification, review_state)
            VALUES ($1,$2,'potential_investor',$3,$4,$5,$6,$7,$8,$9,$10,'unknown','unknown',$11,30,'medium','verified','published') RETURNING id`,
            [orgId, r.name, e.lead.category, e.lead.summary, e.lead.geographies ?? ['IN'], e.lead.is_international ?? false, e.lead.sectors, e.lead.stages, e.lead.amount_text ?? 'Not publicly confirmed', e.lead.submission_route ?? e.official, CHECKED], c);
          await q(`INSERT INTO opportunity_sources (opportunity_id, source_id, url, observed_at, evidence_quote, verification) VALUES ($1,$2,$3,$4,$5,'verified')`, [o.id, srcId, e.evidence, CHECKED, e.note.slice(0, 500)], c);
          await q(`INSERT INTO opportunity_versions (opportunity_id, version, snapshot) VALUES ($1,1,'{"seed":"verify-batch-1"}')`, [o.id], c);
          leads++;
        }
      }
      await q(`UPDATE catalog_imports SET status=$2, official_url=$3, evidence_url=$4, evidence_note=$5, discrepancy_note=$6, verified_at=$7, verified_by='research session (batch 1)',
        priority=1, organization_id=$8, source_id=$9 WHERE id=$1`, [r.id, e.status, e.official, e.evidence, e.note, e.discrepancy ?? null, CHECKED, orgId ?? null, srcId ?? null], c);
    });
    e.status === 'verified' ? verified++ : followUp++;
  }
  console.log(`Batch 1: ${verified} verified, ${followUp} need follow-up, ${leads} investor/programme leads published.`);
}
main().then(() => pool.end()).catch((e) => { console.error(e); process.exit(1); });
