/**
 * Government schemes batch 1 (researched 17 Dec 2026). Source: DPIIT's official "Startup Schemes Playbook" (June 2026,
 * startupindia.gov.in) for scheme names, benefits, eligibility and official URLs, plus the scheme's own site where it
 * could be read (CGTMSE, MUDRA, Stand-Up India). Current open/closed status is NOT asserted: records are
 * "availability unknown" unless the source says applications are accepted year-round.
 * Schemes reached only through funds (Fund of Funds, AcE Fund, RDI) or meant for academia (C2S) are left out.
 * Idempotent: existing names are updated in place; rules are replaced via curated_batch.
 * Usage: npx tsx scripts/catalog-batch-schemes.ts
 */
import { pool, q, one } from '../src/db.js';

export const SCHEMES_BATCH = 'schemes-2026-12-17';
const CHECKED = '2026-12-17T20:30:00Z';
const PLAYBOOK = 'https://www.startupindia.gov.in/content/dam/startupindia/homebanners/Startup-Schemes-Playbook-June-2026.pdf';

type Rule = { key: string; label: string; op: 'eq' | 'in' | 'lte' | 'gte' | 'manual'; num?: number; text?: string; list?: string[]; currency?: string; hard?: boolean; conf?: 'high' | 'medium'; wording: string; url?: string };
type Scheme = {
  org: string; orgWebsite: string; name: string; category: 'grant' | 'government_scheme' | 'debt' | 'accelerator' | 'equity';
  summary: string; amount_text: string; amount_max?: number; url: string; sectors: string[]; stages: string[]; themes?: string[];
  rolling?: boolean; lead?: 'open_call' | 'availability_unknown' | 'potential_investor'; status?: 'open' | 'closed' | 'unknown'; deadline_at?: string; deadline_basis?: 'confirmed' | 'source_reported';
  open_date?: string; application_steps?: string; geos?: string[]; rules: Rule[]; evidence: { url: string; quote: string }[];
};
const dpiit: Rule = { key: 'dpiit_recognised', label: 'DPIIT recognition', op: 'eq', text: 'yes', wording: 'DPIIT-recognised startups', url: PLAYBOOK };
const m = (label: string, wording: string, url = PLAYBOOK, hard = true): Rule => ({ key: 'custom', label, op: 'manual', wording, url, hard, conf: 'high' });
const age = (y: number, wording: string, url = PLAYBOOK): Rule => ({ key: 'company_age_years', label: `Incorporated within ${y} years`, op: 'lte', num: y, wording, url, conf: 'high' });
const pb = (quote: string) => ({ url: PLAYBOOK, quote });
const EARLY = ['idea', 'pre_seed', 'seed'];

export const SCHEMES: Scheme[] = [
  { org: 'DPIIT — Startup India (Ministry of Commerce and Industry)', orgWebsite: 'https://www.startupindia.gov.in/', name: 'Credit Guarantee Scheme for Startups (CGSS)', category: 'debt',
    summary: 'Guarantee cover on loans that member banks, NBFCs and other lenders give to DPIIT-recognised startups, so startups can borrow with less collateral. Apply through a member lending institution.',
    amount_text: 'Guarantee up to Rs 20 crore per borrower or the outstanding credit, whichever is less (per DPIIT playbook)', amount_max: 200000000,
    url: 'https://www.ncgtc.in/en/product-details/CGSS/Credit-Guarantee%20Scheme%20for%20Start-ups%20(CGSS)', sectors: ['any'], stages: ['seed', 'series_a', 'series_b', 'later'],
    rules: [dpiit, m('Loan taken from a CGSS member lending institution', 'DPIIT-recognised startups borrowing from member institutions')],
    evidence: [pb('Loan guarantee: max Rs 20 crore or outstanding credit, whichever is less; DPIIT-recognised startups borrowing from member institutions.')] },
  { org: 'Department of Science & Technology (DST) — NIDHI', orgWebsite: 'https://nidhi.dst.gov.in/', name: 'NIDHI Seed Support Programme (NIDHI-SSP)', category: 'government_scheme',
    summary: 'Seed investment (equity, debt or convertible) given through DST-supported incubators (STEPs/TBIs) to startups they incubate.',
    amount_text: 'Up to Rs 1 crore per startup (per DPIIT playbook)', amount_max: 10000000, url: 'https://nidhi.dst.gov.in/nidhissp/', sectors: ['any'], stages: EARLY,
    rules: [dpiit, m('Incubated for at least 3 months at a DST-supported STEP/TBI', 'incubatee for 3+ months at a STEP/TBI'), m('Indian promoters hold at least 51%', '≥51% Indian promoter shareholding')],
    evidence: [pb('Seed support up to Rs 1 crore per startup; DPIIT-recognised incubatee, 3+ months at a STEP/TBI, ≥51% Indian promoter shareholding.')] },
  { org: 'Department of Science & Technology (DST) — NIDHI', orgWebsite: 'https://nidhi.dst.gov.in/', name: 'NIDHI-PRAYAS 2.0', category: 'grant',
    summary: 'Grant to build a prototype from an idea, given through PRAYAS centres (DST-supported incubators). Open to individual innovators and young startups.',
    amount_text: 'Up to Rs 20 lakh (Level 1) or up to Rs 40 lakh (Level 2) (per DPIIT playbook)', amount_max: 4000000, url: 'https://nidhi-prayas.org/', sectors: ['deeptech', 'any'], stages: ['idea', 'pre_seed'],
    rules: [age(5, 'DPIIT-recognised startup (≤5 years, turnover ≤Rs 1 crore) or individual innovator'), { key: 'revenue_annual', label: 'Turnover at most Rs 1 crore', op: 'lte', num: 10000000, currency: 'INR', wording: 'turnover ≤Rs 1 crore', url: PLAYBOOK, conf: 'high' },
      m('DPIIT-recognised startup, or an individual innovator', 'DPIIT-recognised startup (≤5 years, turnover ≤Rs 1 crore) or individual innovator')],
    evidence: [pb('Grant up to Rs 20 lakh (Level 1), up to Rs 40 lakh (Level 2); DPIIT-recognised startup (≤5 years, turnover ≤Rs 1 crore) or individual innovator.')] },
  { org: 'Department of Science & Technology (DST) — National Quantum Mission', orgWebsite: 'https://www.psa.gov.in/mission/national-quantum-mission/26', name: 'National Quantum Mission Startup Support', category: 'grant',
    summary: 'Grant support for quantum technology startups under the National Quantum Mission.', amount_text: 'Up to Rs 25 crore per startup (per DPIIT playbook)', amount_max: 250000000,
    url: 'https://www.psa.gov.in/mission/national-quantum-mission/26', sectors: ['deeptech'], stages: ['pre_seed', 'seed', 'series_a'],
    rules: [dpiit, m('Works on quantum technology', 'DPIIT-recognised quantum startups, preferably Indian-owned')], evidence: [pb('Grant up to Rs 25 crore per startup; DPIIT-recognised quantum startups, preferably Indian-owned.')] },
  { org: 'Department of Scientific & Industrial Research (DSIR)', orgWebsite: 'https://www.dsir.gov.in/', name: 'PRISM (Promoting Innovations in Individuals, Start-ups and MSMEs)', category: 'grant',
    summary: 'Grant for individual innovators, startups and MSMEs to develop an innovation, through DSIR Technology Outreach centres (TOCICs).',
    amount_text: 'Phase I: Rs 2–20 lakh; Phase II: up to Rs 50 lakh (per DPIIT playbook)', amount_max: 5000000,
    url: 'https://www.dsir.gov.in/offerings/schemes-and-services/details/promoting-innovations-in-individuals-start-ups-and-msmes-prism-kjMwITMtQWa', sectors: ['any'], stages: EARLY,
    rules: [], evidence: [pb('Grant Phase I Rs 2–20 lakh; Phase II up to Rs 50 lakh; individual innovators, startups, MSMEs via TOCICs.')] },
  { org: 'BIRAC (Biotechnology Industry Research Assistance Council)', orgWebsite: 'https://birac.nic.in/', name: 'BIRAC SEED Fund', category: 'government_scheme',
    summary: 'Equity or equity-linked seed support for biotech, medtech and life-science startups, given through BIRAC partner incubators.', amount_text: 'Up to Rs 30 lakh per startup (per DPIIT playbook)', amount_max: 3000000,
    url: 'https://www.birac.nic.in/seedFundNew.php', sectors: ['biotech', 'healthtech'], stages: ['pre_seed', 'seed'], rules: [m('Biotech, medtech or life-science startup in a BIRAC partner incubator', 'Biotech, med-tech, and life-science startups via incubators')],
    evidence: [pb('Equity/equity-linked up to Rs 30 lakh per startup; biotech, med-tech and life-science startups via incubators.')] },
  { org: 'BIRAC (Biotechnology Industry Research Assistance Council)', orgWebsite: 'https://birac.nic.in/', name: 'BIRAC LEAP Fund', category: 'government_scheme',
    summary: 'Equity or equity-linked support for biotech, medtech and life-science startups ready to launch or scale a product.', amount_text: 'Rs 30 lakh to Rs 1 crore per startup (per DPIIT playbook)', amount_max: 10000000,
    url: 'https://birac.nic.in/leapFundNew.php', sectors: ['biotech', 'healthtech'], stages: ['seed', 'series_a'], rules: [m('Biotech, medtech or life-science startup', 'Biotech, med-tech, and life-science startups')],
    evidence: [pb('Equity/equity-linked Rs 30 lakh to Rs 1 crore per startup; biotech, med-tech and life-science startups.')] },
  { org: 'BIRAC (Biotechnology Industry Research Assistance Council)', orgWebsite: 'https://birac.nic.in/', name: 'BIRAC SPARSH', category: 'grant',
    summary: 'Grant for biotech solutions with social impact, for young Indian biotech startups, LLPs and academic scientists.', amount_text: 'Up to Rs 50 lakh for up to 18 months (per DPIIT playbook)', amount_max: 5000000,
    url: 'https://www.birac.nic.in/', sectors: ['biotech', 'healthtech'], stages: EARLY, themes: ['health'],
    rules: [age(3, 'Indian biotech startups and LLPs under 3 years old; academic scientists'), { key: 'entity_type', label: 'Company or LLP', op: 'in', list: ['private_limited', 'llp'], wording: 'Indian biotech startups and LLPs', url: PLAYBOOK, conf: 'medium' }],
    evidence: [pb('Grant up to Rs 50 lakh for up to 18 months; Indian biotech startups and LLPs under 3 years old; academic scientists.')] },
  { org: 'NABARD — NABVENTURES', orgWebsite: 'https://nabventures.in/', name: 'AgriSURE Fund', category: 'equity',
    summary: 'Fund for agriculture and rural startups, investing equity, debt or blended capital directly or through AIFs (Ministry of Agriculture and NABARD).', amount_text: 'Rs 750 crore fund; tickets up to Rs 25 crore (per DPIIT playbook)', amount_max: 250000000,
    url: 'https://nabventures.in/agrisure.aspx', sectors: ['agritech'], stages: ['seed', 'series_a', 'series_b'], themes: ['agriculture', 'rural_livelihoods'],
    rules: [{ key: 'sector', label: 'Agriculture or rural startup', op: 'in', list: ['agritech'], hard: false, conf: 'high', wording: 'Agri and rural startups, via AIFs or direct', url: PLAYBOOK }],
    evidence: [pb('Equity/debt/blended, Rs 750 crore fund, tickets up to Rs 25 crore; agri and rural startups, via AIFs or direct.')] },
  { org: 'Ministry of Agriculture & Farmers Welfare — RKVY', orgWebsite: 'https://agristartup.gov.in/', name: 'RKVY Innovation & Agri-Entrepreneurship Programme', category: 'grant',
    summary: 'Grants for agri startups, given through 5 knowledge partners (MANAGE Hyderabad, NIAM Jaipur, IARI Pusa New Delhi, UAS Dharwad, Assam Agricultural University Jorhat) and 24 RKVY agribusiness incubators (R-ABIs) at agricultural universities and ICAR institutes across India (per PIB, Feb 2024). Apply to one of these incubators when it opens a cohort.', amount_text: 'Pre-seed up to Rs 5 lakh; seed up to Rs 25 lakh (per DPIIT playbook)', amount_max: 2500000,
    url: 'https://agristartup.gov.in/', sectors: ['agritech'], stages: EARLY, themes: ['agriculture'],
    rules: [dpiit, { key: 'sector', label: 'Agriculture startup', op: 'in', list: ['agritech'], conf: 'high', wording: 'DPIIT-recognised agri startups', url: PLAYBOOK }],
    evidence: [pb('Grant pre-seed up to Rs 5 lakh; seed up to Rs 25 lakh; DPIIT-recognised agri startups.'), { url: 'https://pib.gov.in/PressReleasePage.aspx?PRID=2004516', quote: 'Knowledge Partners (5) and RKVY-RAFTAAR Agribusiness Incubators (24); up to Rs 5.00 lakh at idea/pre-seed stage and up to Rs 25 lakh at seed stage.' }] },
  { org: 'MeitY Startup Hub (Ministry of Electronics & IT)', orgWebsite: 'https://msh.meity.gov.in/', name: 'MeitY SAMRIDH', category: 'government_scheme',
    summary: 'Matching funding and acceleration for IT-based startups selected through MeitY-approved accelerators.', amount_text: 'Up to Rs 40 lakh per startup, as matching funding (per DPIIT playbook)', amount_max: 4000000,
    url: 'https://msh.meity.gov.in/schemes/samridh', sectors: ['saas', 'deeptech', 'fintech', 'healthtech', 'edtech', 'agritech'], stages: ['seed', 'series_a'],
    rules: [m('IT-based startup selected by a SAMRIDH accelerator', 'IT-based startups selected via accelerators')], evidence: [pb('Matching funding up to Rs 40 lakh per startup; IT-based startups selected via accelerators.')] },
  { org: 'MeitY Startup Hub (Ministry of Electronics & IT)', orgWebsite: 'https://msh.meity.gov.in/', name: 'MeitY GENESIS', category: 'government_scheme', rolling: true,
    summary: 'Support for tech startups in Tier-II and Tier-III cities through implementing agencies, from early-stage grants to deep-tech investment. Applications accepted year-round online (per playbook).',
    amount_text: 'Rs 10 lakh (early stage) to Rs 1 crore (deep tech) (per DPIIT playbook)', amount_max: 10000000, url: 'https://msh.meity.gov.in/schemes/genesis', sectors: ['any'], stages: ['idea', 'pre_seed', 'seed', 'series_a'],
    rules: [m('Tech startup based in a Tier-II or Tier-III city', 'Tech startups in Tier-II/III cities via implementing agencies')], evidence: [pb('Grant/investment Rs 10 lakh (early-stage) to Rs 1 crore (deep-tech); tech startups in Tier-II/III cities. Application: accepted year-round online.')] },
  { org: 'Software Technology Parks of India (STPI)', orgWebsite: 'https://startup.stpi.in/', name: 'STPI Next Generation Incubation Scheme (NGIS)', category: 'accelerator',
    summary: 'Incubation for software product startups at STPI centres, with seed/risk funding, labs, mentoring and challenge grants.', amount_text: 'Seed/risk funding up to Rs 25 lakh (per DPIIT playbook)', amount_max: 2500000,
    url: 'https://startup.stpi.in/', sectors: ['saas', 'deeptech'], stages: EARLY,
    rules: [m('Software product or tech-solution startup', 'Indian startups in software product development or tech solutions. DPIIT-recognised startups are encouraged.'), m('Private limited company, or willing to become one if selected', 'Individuals, academics, LLPs and partnership firms may also take part but may need to become private limited companies if selected', PLAYBOOK, false)],
    evidence: [pb('Seed/risk funding up to Rs 25 lakh; Indian startups in software product development or tech solutions; DPIIT-recognised startups encouraged.')] },
  { org: 'Ministry of Defence — Defence Innovation Organisation (iDEX)', orgWebsite: 'https://idex.gov.in/', name: 'iDEX (Innovations for Defence Excellence)', category: 'grant',
    summary: 'Grants for startups, MSMEs and individual innovators solving published defence and aerospace challenges, from prototype to procurement.', amount_text: 'Rs 1.5 crore (SPARK) to Rs 10 crore (iDEX Prime) (per DPIIT playbook)', amount_max: 100000000,
    url: 'https://idex.gov.in/challenges', sectors: ['deeptech'], stages: ['pre_seed', 'seed', 'series_a'],
    rules: [m('DPIIT-recognised startup, Indian company (mainly MSME) or individual innovator', 'DPIIT-recognised startups, companies incorporated under the Companies Act (primarily MSMEs), and individual innovators'), m('Solves a published iDEX challenge', 'Startups, MSMEs, individual innovators on defence problems')],
    evidence: [pb('Grants of Rs 1.5 crore to Rs 10 crore depending on the scheme or challenge; DPIIT-recognised startups, Companies Act companies (primarily MSMEs), individual innovators.')] },
  { org: 'Ministry of Defence — Defence Innovation Organisation (iDEX)', orgWebsite: 'https://idex.gov.in/', name: 'ADITI (Acing Development of Innovative Technologies with iDEX)', category: 'grant',
    summary: 'Grant for advanced defence deep-tech development: up to half of the product development budget.', amount_text: 'Up to 50% of the product development budget, capped at Rs 25 crore (per DPIIT playbook)', amount_max: 250000000,
    url: 'https://idex.gov.in/', sectors: ['deeptech'], stages: ['seed', 'series_a', 'series_b'],
    rules: [m('DPIIT-recognised startup, Indian company or individual innovator', 'DPIIT-recognised startups, Indian companies under the Companies Act 1956/2013, and individual innovators')],
    evidence: [pb('Grant up to 50% of the product development budget, capped at Rs 25 crore.')] },
  { org: 'DRDO — Technology Development Fund', orgWebsite: 'https://tdf.drdo.gov.in/', name: 'DRDO Technology Development Fund (TDF)', category: 'grant',
    summary: 'Grants for Indian industry, MSMEs and startups to develop defence technologies with DRDO.', amount_text: 'Projects up to Rs 10 crore; funding up to 90% of project cost (per DPIIT playbook)', amount_max: 100000000,
    url: 'https://tdf.drdo.gov.in/', sectors: ['deeptech'], stages: ['seed', 'series_a', 'series_b'],
    rules: [m('At least 50% owned and controlled by Indian citizens', 'At least 50% of shares must be owned and controlled by Indian citizens'), m('DPIIT startups must be incubated at a government-assisted incubator', 'DPIIT-recognised startups must be incubated at a central or state government-assisted incubator')],
    evidence: [pb('Project costs up to Rs 10 crore considered, funding capped at 90%; at least 50% Indian ownership.')] },
  { org: 'IN-SPACe (Department of Space)', orgWebsite: 'https://www.inspace.gov.in/', name: 'IN-SPACe Seed Fund Scheme', category: 'grant',
    summary: 'Milestone-based grant, with mentoring and networking, for early-stage Indian space-technology startups.', amount_text: 'Grant of Rs 1 crore, milestone-based (per DPIIT playbook)', amount_max: 10000000,
    url: 'https://www.inspace.gov.in/inspace?id=announcement_for_opportunities', sectors: ['deeptech'], stages: EARLY,
    rules: [dpiit, m('Space-technology startup', 'DPIIT-recognised early-stage startups using space technology'), m('No more than Rs 50 lakh received under other government schemes', 'Startups must not have received more than Rs 50 lakh under any central or state scheme')],
    evidence: [pb('Grant of Rs 1 crore on a milestone basis; DPIIT-recognised early-stage space-tech startups; not more than Rs 50 lakh from any central or state scheme.')] },
  { org: 'Department of Telecommunications (DoT)', orgWebsite: 'https://dcis.dot.gov.in/', name: 'Digital Communication Innovation Square (DCIS)', category: 'grant',
    summary: 'Milestone-based grants for telecom and ICT innovation by startups, MSMEs, innovators and academia.', amount_text: 'Up to Rs 50 lakh for startups (more for MSMEs and larger products) (per DPIIT playbook)', amount_max: 5000000,
    url: 'https://dcis.dot.gov.in/', sectors: ['deeptech'], stages: ['pre_seed', 'seed', 'series_a'],
    rules: [m('Telecom or ICT innovation', 'Startups, MSMEs, academia in telecom/ICT'), m('DPIIT startup, or Indian company with over 51% Indian/NRI/OCI ownership and HQ in India', 'DPIIT-recognised startups, and Indian companies (primarily MSMEs) with over 51% Indian citizen, NRI or OCI ownership and headquarters in India')],
    evidence: [pb('Up to Rs 50 lakh for startups, Rs 2 crore for MSMEs, Rs 10 crore for products needing more funding.')] },
  { org: 'Ministry of Textiles — National Technical Textiles Mission', orgWebsite: 'https://nttm.texmin.gov.in/', name: 'GREAT (Grants for Technical Textiles Innovators)', category: 'grant',
    summary: 'Grant-in-aid for technical-textile innovators and startups working through an approved incubator.', amount_text: 'Normally up to Rs 50 lakh for up to 18 months (per DPIIT playbook)', amount_max: 5000000,
    url: 'https://nttm.texmin.gov.in/StartupRegistration/StartupUserRegistration', sectors: ['deeptech', 'other'], stages: EARLY,
    rules: [age(5, 'Startups must be private limited companies, partnership firms or LLPs with turnover below Rs 100 crore, incorporated no more than 5 years ago'),
      { key: 'entity_type', label: 'Private limited, partnership or LLP', op: 'in', list: ['private_limited', 'partnership', 'llp'], conf: 'high', wording: 'Startups must be private limited companies, partnership firms or LLPs', url: PLAYBOOK },
      m('At least 51% Indian resident-owned; technical-textile innovation via an eligible incubator', 'at least 51% Indian resident-owned ... working on technical-textile innovation through an eligible incubator')],
    evidence: [pb('Grant-in-aid normally up to Rs 50 lakh per proposal for up to 18 months, released 40:40:20.')] },
  { org: 'APEDA (Ministry of Commerce & Industry)', orgWebsite: 'https://apeda.gov.in/', name: 'APEDA BHARATI (agritech export incubation)', category: 'accelerator',
    summary: 'Acceleration for agri-food and agritech startups with export-oriented products: product development, export readiness, compliance and market access. No fixed grant (per playbook).',
    amount_text: 'Acceleration support; no fixed grant stated (per DPIIT playbook)', url: 'https://apeda.gov.in/bharati/', sectors: ['agritech'], stages: ['pre_seed', 'seed', 'series_a'], themes: ['agriculture'],
    rules: [m('Agri-food or agritech startup with an export focus', 'Agri-food startups with export-oriented products, tech and service startups offering export-enabling solutions', 'https://apeda.gov.in/bharati/Who_Can_Apply.html')],
    evidence: [pb('Pilot cohort of 100 startups; agri-food and agri-tech export-focused startups.')] },
  { org: 'Ministry of Mines', orgWebsite: 'https://mines.gov.in/', name: 'S&T-PRISM (Mining, Minerals & Recycling)', category: 'grant',
    summary: 'Grant and incubation support for early-stage startups turning ideas in mining, metals and recycling into prototypes.', amount_text: 'Up to Rs 2 crore per approved project (per DPIIT playbook)', amount_max: 20000000,
    url: 'https://mines.gov.in/', sectors: ['deeptech', 'climate'], stages: EARLY, rules: [m('Works in mining, metals or recycling', 'Early-stage startups in mining, metals, and recycling')],
    evidence: [pb('Grant up to Rs 2 crore per approved project; early-stage startups in mining, metals, and recycling.')] },
  { org: 'CGTMSE (Credit Guarantee Fund Trust for Micro and Small Enterprises)', orgWebsite: 'https://www.cgtmse.in/', name: 'CGTMSE collateral-free loan guarantee', category: 'debt',
    summary: 'Guarantee cover that lets banks, RRBs and select financial institutions give micro and small enterprises loans without collateral or a third-party guarantee. CGTMSE does not lend itself: apply to a member lender.',
    amount_text: 'Guarantee cover up to Rs 10 crore (per cgtmse.in)', amount_max: 100000000, url: 'https://www.cgtmse.in/', sectors: ['any'], stages: ['seed', 'series_a', 'series_b', 'later'],
    rules: [m('Micro or small enterprise borrowing from a CGTMSE member lender', 'guarantee cover to collateral and/or third party guarantee free credit facilities ... Member Lending Institution [MLIs]: Banks/ RRBs/ select financial institutions', 'https://www.cgtmse.in/')],
    evidence: [{ url: 'https://www.cgtmse.in/', quote: 'Ceiling of Guarantee coverage increased to ₹10 crore.' }] },
  { org: 'MUDRA (Micro Units Development & Refinance Agency)', orgWebsite: 'https://www.mudra.org.in/', name: 'Pradhan Mantri MUDRA Yojana (PMMY) loans', category: 'debt',
    summary: 'Loans for non-corporate, non-farm small and micro enterprises in three products (Shishu, Kishore, Tarun). Apply at a bank, RRB, small finance bank, MFI or NBFC, or online at udyamimitra.in. MUDRA uses no agents.',
    amount_text: 'Loans up to Rs 10 lakh (per mudra.org.in)', amount_max: 1000000, url: 'https://www.mudra.org.in/', sectors: ['any'], stages: ['idea', 'pre_seed', 'seed'],
    rules: [{ key: 'entity_type', label: 'Non-corporate enterprise (not a company)', op: 'in', list: ['sole_proprietorship', 'partnership', 'llp', 'other'], conf: 'medium', wording: 'non-corporate, non-farm small and micro enterprises', url: 'https://www.mudra.org.in/' },
      m('Non-farm small or micro enterprise', 'non-corporate, non-farm small and micro enterprises', 'https://www.mudra.org.in/')],
    evidence: [{ url: 'https://www.mudra.org.in/', quote: 'Shishu, Kishore and Tarun ... loans up to 10 lakh to non-corporate, non-farm small/micro enterprises.' }] },
  { org: 'Stand-Up India (SIDBI)', orgWebsite: 'https://www.standupmitra.in/', name: 'Stand-Up India loans', category: 'debt',
    summary: 'Bank loans for a new (greenfield) enterprise in manufacturing, services or trading, led by an SC/ST or woman entrepreneur.', amount_text: 'Rs 10 lakh to Rs 1 crore (per standupmitra.in)', amount_max: 10000000,
    url: 'https://www.standupmitra.in/', sectors: ['any'], stages: ['idea', 'pre_seed', 'seed'], themes: ['gender_impact'],
    rules: [m('SC/ST or woman entrepreneur holds at least 51% and control', 'at least 51% of the shareholding and controlling stake should be held by either an SC/ST or woman entrepreneur', 'https://www.standupmitra.in/'),
      m('Greenfield (new) enterprise', 'for setting up a greenfield enterprise', 'https://www.standupmitra.in/')],
    evidence: [{ url: 'https://www.standupmitra.in/', quote: 'Facilitates bank loans between 10 lakh and 1 Crore ... for setting up a greenfield enterprise.' }] },

  // Agri incubators that run the RKVY grants and their own programmes (added 18 Dec 2026).
  { org: 'MANAGE Centre for Innovation and Agripreneurship (MANAGE-CIA)', orgWebsite: 'https://www.manage.gov.in/managecia/RKVYProg.aspx', name: 'MANAGE-CIA Startup Agribusiness Incubation Program (SAIP) — Cohort 16', category: 'grant',
    lead: 'open_call', status: 'open', deadline_at: '2026-12-20T18:29:00Z', deadline_basis: 'source_reported',
    summary: 'PM-RKVY seed-stage grant and incubation at MANAGE, Hyderabad, for agri startups that already have an MVP. PM-RKVY covers 85% of the project cost and the startup 15%, released 50% + 50% after milestones. The programme page says the last date was 30 November 2026; MANAGE-CIA Recent Updates lists the Cohort 16 call with a 20 December 2026 deadline. Confirm on the official page.',
    amount_text: 'Up to Rs 25 lakh (85% of project cost) (per manage.gov.in)', amount_max: 2500000, url: 'https://www.manage.gov.in/managecia/RKVYSAIP.aspx', sectors: ['agritech'], stages: ['pre_seed', 'seed'], themes: ['agriculture'],
    application_steps: 'Apply through the application form linked on the MANAGE-CIA SAIP page.',
    rules: [
      { key: 'sector', label: 'Agriculture or allied sector', op: 'in', list: ['agritech'], conf: 'high', wording: 'innovations in agriculture and allied sector', url: 'https://www.manage.gov.in/managecia/RKVYSAIP.aspx' },
      m('Indian startup as per the DPIIT definition, registered legal entity in India (not a subsidiary of a foreign company)', 'The applicant should be a registered legal entity in India. The applicant has to be an Indian start-up as per DPIIT notification. This support is not meant for Indian Subsidiaries of MNCs/foreign companies.', 'https://www.manage.gov.in/managecia/RKVYSAIP.aspx'),
      m('MVP ready', 'Startup should have a minimum viable product (MVP) ready', 'https://www.manage.gov.in/managecia/RKVYSAIP.aspx'),
      m('No earlier government grant-in-aid', 'Startup should not have received the grant-in-aid funding from any state / central government bodies.', 'https://www.manage.gov.in/managecia/RKVYSAIP.aspx'),
    ],
    evidence: [{ url: 'https://www.manage.gov.in/managecia/RKVYSAIP.aspx', quote: 'PM-RKVY covers 85% of project cost up to a maximum of Rs 25.00 lakhs; startup should have a minimum viable product (MVP) ready.' }, { url: 'https://www.manage.gov.in/managecia/RecentUpdates.aspx', quote: 'Call for MANAGE-CIA Cohort 16 (SAIP): applications from agripreneurs and startups. Deadline: 20th December, 2026.' }] },
  { org: 'MANAGE Centre for Innovation and Agripreneurship (MANAGE-CIA)', orgWebsite: 'https://www.manage.gov.in/managecia/RKVYProg.aspx', name: 'MANAGE-CIA Agripreneurship Orientation Program (AOP)', category: 'grant',
    summary: 'One-month mentoring and hands-on internship with agri startups at MANAGE, Hyderabad, with 30+ hours of training. After the programme, selected participants can get an idea/pre-seed grant under PM-RKVY based on final evaluation. Cohort dates are not stated on the page.',
    amount_text: 'Subsistence grant up to Rs 5 lakh (up to 90% of project cost) after the programme (per manage.gov.in)', amount_max: 500000, url: 'https://www.manage.gov.in/managecia/RKVYAOP.aspx', sectors: ['agritech'], stages: ['idea', 'pre_seed'], themes: ['agriculture'],
    rules: [
      { key: 'sector', label: 'Agriculture or allied sector', op: 'in', list: ['agritech'], conf: 'medium', wording: 'Agripreneurship Orientation Program (PM-RKVY)', url: 'https://www.manage.gov.in/managecia/RKVYAOP.aspx' },
      m('One innovative idea and an initial business plan', 'The applicant should propose one innovative idea based on technology, process, service, business platforms etc. ... an initial business plan/proposal for the idea', 'https://www.manage.gov.in/managecia/RKVYAOP.aspx'),
      m('Will pursue the venture full time', 'pursue their entrepreneurial aspirations full time', 'https://www.manage.gov.in/managecia/RKVYAOP.aspx'),
    ],
    evidence: [{ url: 'https://www.manage.gov.in/managecia/RKVYAOP.aspx', quote: 'subsistence grant of a maximum of Rs 5.00 Lakh (up to 90% of the Project cost)' }] },
  { org: 'MANAGE Centre for Innovation and Agripreneurship (MANAGE-CIA)', orgWebsite: 'https://www.manage.gov.in/managecia/RKVYProg.aspx', name: 'MANAGE-CIA Pre-Incubation Mentoring Program', category: 'accelerator',
    summary: '22-day capacity-building programme at MANAGE, Hyderabad (15 days of sessions, then a week of one-on-one support) to take an agri idea towards an MVP. Paid programme, not funding.',
    amount_text: 'No funding; fee Rs 5,000 (Indian applicants) (per manage.gov.in)', url: 'https://www.manage.gov.in/managecia/PreIncProg.aspx', sectors: ['agritech'], stages: ['idea', 'pre_seed'], themes: ['agriculture'],
    rules: [], evidence: [{ url: 'https://www.manage.gov.in/managecia/PreIncProg.aspx', quote: 'a 22 Day capacity building training program ... Fee: Rs 5000/- for Indian applicants' }] },
  { org: 'Pusa Krishi (ICAR-IARI incubator)', orgWebsite: 'https://pusakrishi.in/', name: 'Pusa Krishi Upja seed grant', category: 'grant', status: 'closed',
    summary: 'PM-RKVY seed-stage grant and incubation at ICAR-IARI, New Delhi, for agri startups at the MVP stage. The 2026 round ran 17 April to 17 May 2026 and is closed; Pusa Krishi also runs Arise, SHITIJ, BEEJ and Her Harvest (details not stated on the page read).',
    amount_text: 'Grant-in-aid up to Rs 25 lakh in 2 tranches (per pusakrishi.in)', amount_max: 2500000, url: 'https://pusakrishi.in/programs_categories/upja/', sectors: ['agritech'], stages: ['pre_seed', 'seed'], themes: ['agriculture'],
    rules: [
      { key: 'sector', label: 'Agriculture or allied sector', op: 'in', list: ['agritech'], conf: 'high', wording: 'Early-stage idea, innovation, or startup in agriculture and allied sectors', url: 'https://pusakrishi.in/programs_categories/upja/' },
      m('Indian citizen; innovation at MVP stage', 'Indian citizen ... Innovations at the MVP (Minimum Viable Product) stage', 'https://pusakrishi.in/programs_categories/upja/'),
      m('No earlier government grant', 'Not eligible if you have previously received grant funding from any State or Central Government scheme', 'https://pusakrishi.in/programs_categories/upja/'),
    ],
    evidence: [{ url: 'https://pusakrishi.in/programs_categories/upja/', quote: 'Grant-in-aid of up to Rs. 25,00,000; applications 17 April 2026 to 17 May 2026.' }] },
  { org: 'a-IDEA, ICAR-NAARM', orgWebsite: 'https://aidea.naarm.org.in/', name: 'a-IDEA (ICAR-NAARM) agri incubation', category: 'accelerator', lead: 'potential_investor',
    summary: 'Agri technology business incubator at ICAR-NAARM, Hyderabad: incubation, grants, acceleration and immersion programmes, and Startup India Seed Fund support (up to Rs 50 lakh) as an SISFS incubator. With SIDBI it also offers seed equity to incubated off-farm agri startups. Current calls are not stated on the home page.',
    amount_text: 'Startup India Seed Fund via a-IDEA up to Rs 50 lakh (per aidea.naarm.org.in)', amount_max: 5000000, url: 'https://aidea.naarm.org.in/', sectors: ['agritech'], stages: ['idea', 'pre_seed', 'seed'], themes: ['agriculture'],
    rules: [{ key: 'sector', label: 'Agri and food startups', op: 'in', list: ['agritech'], hard: false, conf: 'medium', wording: 'early-stage agriculture and entrepreneurship ventures', url: 'https://aidea.naarm.org.in/' }],
    evidence: [{ url: 'https://aidea.naarm.org.in/', quote: 'Startup India Seed Fund: up to INR 50 lakhs for prototyping, commercialisation, and market entry.' }, { url: 'https://icar.org.in/en/sidbi-collaborates-idea-icar-naarm-hyderabad-seed-equity-support-agri-startups-farm-sector', quote: 'SIDBI seed equity support for startups incubated at a-IDEA, with emphasis on off-farm sectors.' }] },
  { org: 'RKVY-RAFTAAR Agri-Business Incubator, College of Fisheries (CAU Imphal)', orgWebsite: 'https://cau.ac.in/r-abi/', name: 'R-ABI College of Fisheries (CAU) pre-seed and seed grants', category: 'grant',
    summary: 'RKVY agribusiness incubator at the College of Fisheries, Central Agricultural University (Lembucherra, Tripura): one-month orientation with stipend, idea/pre-seed grants, seed grants for incubatees with an MVP, and a student innovation programme. Forms for the 11th cohort are "available soon" (no date).',
    amount_text: 'Idea/pre-seed up to Rs 5 lakh; seed up to Rs 25 lakh; students up to Rs 4 lakh (per cau.ac.in)', amount_max: 2500000, url: 'https://cau.ac.in/r-abi/', sectors: ['agritech'], stages: ['idea', 'pre_seed', 'seed'], themes: ['agriculture'],
    rules: [{ key: 'sector', label: 'Agriculture, fisheries or allied sector', op: 'in', list: ['agritech'], conf: 'medium', wording: 'RKVY-RAFTAAR Agri-Business Incubator', url: 'https://cau.ac.in/r-abi/' }],
    evidence: [{ url: 'https://cau.ac.in/r-abi/', quote: 'Idea/Pre-Seed: up to Rs 5 lakhs; Seed Stage: up to Rs 25 lakhs for incubates with an MVP.' }] },

  // State startup schemes (added 18 Dec 2026). Only founders based in that state can apply.
  { org: 'Kerala Startup Mission (KSUM)', orgWebsite: 'https://startupmission.kerala.gov.in/', name: 'KSUM Innovation Grants (Kerala)', category: 'grant', geos: ['IN-KL'],
    summary: 'Kerala Startup Mission grants by stage: Idea Grant (up to Rs 3 lakh; Rs 2 lakh for student innovators), Productisation Grant (up to Rs 7 lakh; extra up to Rs 12 lakh for women/transgender-led startups), Market Acceleration Grant (up to Rs 10 lakh), Scale-up Grant (up to Rs 15 lakh) and an R&D Grant for hardware startups (up to Rs 30 lakh). Call dates are not stated on the page read.',
    amount_text: 'Rs 2 lakh to Rs 30 lakh depending on the grant (per KSUM innovation grant site)', amount_max: 3000000, url: 'https://sites.google.com/startupmission.in/innovationgrant/home', sectors: ['any'], stages: ['idea', 'pre_seed', 'seed', 'series_a'],
    rules: [m('Startup based in Kerala and registered with KSUM', 'Kerala Startup Mission innovation grants (state programme)', 'https://sites.google.com/startupmission.in/innovationgrant/home', true),
      m('R&D Grant only: hardware startup with a working prototype, member of an approved Kerala incubator', 'hardware startups with a significant R&D component ... a working prototype and membership in at least one approved incubator in the state', 'https://sites.google.com/startupmission.in/innovationgrant/home', false)],
    evidence: [{ url: 'https://sites.google.com/startupmission.in/innovationgrant/home', quote: 'Idea Grant up to Rs 3 lakhs; Productization Grant up to Rs 7 lakhs; Market Acceleration up to Rs 10 lakhs; Scale-up up to Rs 15 lakhs; R&D Grant up to INR 30 lakh.' }] },
  { org: 'Karnataka Innovation & Technology Society (Dept of IT, BT, Govt of Karnataka)', orgWebsite: 'https://k-tech.karnataka.gov.in/funding/', name: 'Karnataka ELEVATE startup grants', category: 'grant', geos: ['IN-KA'],
    summary: 'Karnataka government grant programme for tech startups selected through a state-wide hunt; tracks for 2026 include ELEVATE, ELEVATE NxT (deep tech) and ELEVATE Minorities (per the department pages). Per-startup amounts and current call dates could not be read from the official pages; confirm on the department site.',
    amount_text: 'Not confirmed from the official page read (state says the programme shares Rs 400 crore of government funds overall)', url: 'https://k-tech.karnataka.gov.in/elevate-100/', sectors: ['any'], stages: ['idea', 'pre_seed', 'seed'],
    rules: [m('Startup based in Karnataka', 'Karnataka initiative from the Department of Information Technology and Biotechnology', 'https://k-tech.karnataka.gov.in/elevate-100/')],
    evidence: [{ url: 'https://k-tech.karnataka.gov.in/elevate-100/', quote: 'top tech startups chosen through a rigorous hunt will share Rs.400 Cr in government funds' }] },
  { org: 'StartupTN (Tamil Nadu Startup and Innovation Mission)', orgWebsite: 'https://www.startuptn.in/', name: 'TANSEED (Tamil Nadu startup seed fund)', category: 'government_scheme', geos: ['IN-TN'],
    summary: 'Tamil Nadu government seed support for early-stage startups headquartered in the state, in recurring editions. In the 2023 edition it was given for a 3% equity stake. Amounts and terms of the current edition may differ; check startuptn.in.',
    amount_text: 'Up to Rs 10 lakh; up to Rs 15 lakh for green-tech, rural-impact and women-led startups (TN press release, Feb 2023)', amount_max: 1500000, url: 'https://www.startuptn.in/', sectors: ['any'], stages: ['idea', 'pre_seed', 'seed'],
    rules: [dpiit, m('Headquartered in Tamil Nadu and registered with StartupTN', 'The Startup should be headquartered in Tamil Nadu ... registered with StartupTN and DPIIT', 'https://kygcms.tn.gov.in/cms_migrated/document/press_release/pr260223_e_379.pdf'),
      m('Not a subsidiary, JV or split-off of an existing business', 'not for entities formed by splitting or reconstructing an existing business, or for subsidiaries, joint ventures, or associates of other companies ... Indian subsidiaries of MNCs and foreign companies', 'https://kygcms.tn.gov.in/cms_migrated/document/press_release/pr260223_e_379.pdf')],
    evidence: [{ url: 'https://kygcms.tn.gov.in/cms_migrated/document/press_release/pr260223_e_379.pdf', quote: 'up to Rs. 15 Lakh for Green Tech, Rural Impact, and Women-led Startups and up to Rs. 10 Lakh each for other Startups' }] },
  { org: 'Startup Odisha (MSME Department, Govt of Odisha)', orgWebsite: 'https://msme.odisha.gov.in/en/msmeservices/services-rendered-startup-odisha', name: 'Startup Odisha monthly sustenance allowance', category: 'government_scheme', geos: ['IN-OR'],
    summary: 'Odisha government pays recognised startups a monthly sustenance allowance for one year (per the Odisha policy summary on Startup India). Full conditions are in the state policy.',
    amount_text: 'Rs 20,000 per month for one year (per Startup India state policy page)', amount_max: 240000, url: 'https://msme.odisha.gov.in/en/msmeservices/services-rendered-startup-odisha', sectors: ['any'], stages: ['idea', 'pre_seed', 'seed'],
    rules: [m('Recognised by Startup Odisha', 'recognized Startup entity', 'https://www.startupindia.gov.in/content/sih/en/state-startup-policies/Odisha-state-policy.html')],
    evidence: [{ url: 'https://www.startupindia.gov.in/content/sih/en/state-startup-policies/Odisha-state-policy.html', quote: 'Startups will be given a monthly sustenance allowance of Rs. 20,000 by the State Government for a period of one year.' }] },
  { org: 'Maharashtra State Innovation Society (MSInS)', orgWebsite: 'https://www.msins.in/', name: 'Maharashtra startup patent and quality-testing support', category: 'government_scheme', geos: ['IN-MH'],
    summary: 'Maharashtra reimburses startups registered with the state for patent filing (80%, up to Rs 2 lakh Indian / Rs 10 lakh international) and quality testing at BIS-accredited labs (80%), plus State GST reimbursement for early-stage startups (turnover up to Rs 5 crore, up to Rs 4 lakh a year for 3 years). Apply to the nodal agency, MSInS.',
    amount_text: 'Patent: 80% up to Rs 2 lakh (India) / Rs 10 lakh (international); testing: 80% of cost (per Startup India state policy page)', amount_max: 1000000, url: 'https://www.startupindia.gov.in/content/sih/en/startup-scheme/state-startup-policies/Maharashtra-state-policy.html', sectors: ['any'], stages: ['pre_seed', 'seed', 'series_a'],
    rules: [m('Registered with Maharashtra (MSInS) as a startup', 'meet the eligibility criteria and register with the State. Apply to the Nodal Agency.', 'https://www.startupindia.gov.in/content/sih/en/startup-scheme/state-startup-policies/Maharashtra-state-policy.html')],
    evidence: [{ url: 'https://www.startupindia.gov.in/content/sih/en/startup-scheme/state-startup-policies/Maharashtra-state-policy.html', quote: '80% rebate on patent filing costs, up to INR 2 lakh for Indian patents and INR 10 lakh for international patents.' }] },
];

async function orgId(name: string, website: string) {
  const ex = await one<any>(`SELECT id FROM organizations WHERE name=$1 AND NOT is_demo`, [name]);
  if (ex) return ex.id as string;
  return (await one<any>(`INSERT INTO organizations (name, category, website, geographies, support_types, evidence_urls, verification, last_checked_at) VALUES ($1,'government',$2,'{IN}','{government_scheme}',$3,'verified',$4) RETURNING id`,
    [name, website, [PLAYBOOK], CHECKED])).id as string;
}

export async function applySchemesBatch() {
  let added = 0, updated = 0;
  for (const s of SCHEMES) {
    const org = await orgId(s.org, s.orgWebsite);
    const fields = { organization_id: org, lead_type: s.lead ?? (s.rolling ? 'rolling_confirmed' : 'availability_unknown'), category: s.category, geographies: s.geos ?? ['IN'], sectors: s.sectors, stages: s.stages, themes: s.themes ?? [],
      summary: s.summary, amount_max: s.amount_max ?? null, currency: 'INR', amount_text: s.amount_text, application_url: s.url, deadline_basis: s.deadline_basis ?? (s.rolling ? 'rolling' : 'unknown'), status: s.status ?? (s.rolling ? 'rolling' : 'unknown'), deadline_at: s.deadline_at ?? null, application_steps: s.application_steps ?? null,
      last_checked_at: CHECKED, freshness_days: 30, confidence: 'medium', verification: 'verified', review_state: 'published' };
    let id = (await one<any>(`SELECT id FROM opportunities WHERE name=$1 AND NOT is_demo AND owner_workspace_id IS NULL`, [s.name]))?.id as string | undefined;
    const cols = Object.keys(fields), vals = Object.values(fields);
    if (id) {
      await q(`UPDATE opportunities SET ${cols.map((c, i) => `${c}=$${i + 2}`).join(', ')} WHERE id=$1`, [id, ...vals]); updated++;
    } else {
      id = (await one<any>(`INSERT INTO opportunities (name, ${cols.join(',')}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(',')}) RETURNING id`, [s.name, ...vals])).id;
      await q(`INSERT INTO opportunity_versions (opportunity_id, version, snapshot) VALUES ($1,1,'{"seed":"schemes-batch-1"}')`, [id]);
      for (const e of s.evidence) await q(`INSERT INTO opportunity_sources (opportunity_id, url, observed_at, evidence_quote, verification) VALUES ($1,$2,$3,$4,'verified')`, [id, e.url, CHECKED, e.quote]);
      added++;
    }
    await q(`DELETE FROM opportunity_criteria WHERE opportunity_id=$1 AND curated_batch=$2`, [id, SCHEMES_BATCH]);
    for (const r of s.rules) {
      await q(`INSERT INTO opportunity_criteria (opportunity_id, key, label, operator, value_num, value_text, value_list, currency, hard, source_wording, evidence_url, confidence, curated_batch)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`, [id, r.key, r.label, r.op, r.num ?? null, r.text ?? null, r.list ?? null, r.currency ?? null, r.hard ?? true, r.wording, r.url ?? PLAYBOOK, r.conf ?? 'medium', SCHEMES_BATCH]);
    }
  }
  return { added, updated, total: SCHEMES.length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  applySchemesBatch().then((r) => { console.log(`schemes batch 1: ${r.added} added, ${r.updated} updated (${r.total} schemes)`); return pool.end(); })
    .catch((e) => { console.error(e.message); process.exit(1); });
}
