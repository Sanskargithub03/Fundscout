export const STAGES = { idea: 'Idea', pre_seed: 'Pre-seed', seed: 'Seed', series_a: 'Series A', series_b: 'Series B', later: 'Later stage', other: 'Other' };
export const FUNDING_TYPES = { grant: 'Grant', government_scheme: 'Government scheme', equity: 'Equity', debt: 'Debt / loan', accelerator: 'Accelerator / incubator', prize: 'Prize / competition', other: 'Other' };
export const ENTITY_TYPES = { private_limited: 'Private limited company', llp: 'LLP', partnership: 'Partnership firm', sole_proprietorship: 'Sole proprietorship', section_8: 'Section 8 / non-profit company', foreign_company: 'Company registered outside India', not_incorporated: 'Not yet incorporated', other: 'Other' };
export const SECTORS = { agritech: 'Agritech', fintech: 'Fintech', healthtech: 'Healthtech', edtech: 'Edtech', climate: 'Climate / cleantech', mobility: 'Mobility / logistics', saas: 'B2B SaaS', deeptech: 'Deep tech', consumer: 'Consumer', other: 'Other' };
export const THEMES = { agriculture: 'Agriculture', climate: 'Climate', rural_livelihoods: 'Rural livelihoods', gender_impact: 'Gender impact', financial_inclusion: 'Financial inclusion', health: 'Health', education: 'Education' };
export const BUSINESS_MODELS = { b2b: 'B2B', b2c: 'B2C', b2b2c: 'B2B2C', b2g: 'B2G (government customers)', marketplace: 'Marketplace', other: 'Other' };
export const FACT_KEYS: Record<string, { label: string; numeric: boolean; money: boolean; help: string }> = {
  revenue_annual: { label: 'Annual revenue', numeric: true, money: true, help: 'Enter the full amount (e.g. 4000000 for ₹40 lakh) and the period it covers, such as FY2025-26.' },
  customers: { label: 'Customers / users', numeric: false, money: false, help: 'For example “1,200 farmers across 3 districts”.' },
  team_size: { label: 'Team size (full-time)', numeric: true, money: false, help: 'Number of full-time people.' },
  prior_funding: { label: 'Prior funding raised', numeric: true, money: true, help: 'Total raised to date, in one currency.' },
  pilots: { label: 'Pilots', numeric: false, money: false, help: 'Ongoing or completed pilots.' },
  partnerships: { label: 'Partnerships', numeric: false, money: false, help: 'Formal partnerships or MoUs.' },
  geography_served: { label: 'Geography served', numeric: false, money: false, help: 'Where your customers are.' },
  dpiit_recognised: { label: 'DPIIT startup recognition', numeric: false, money: false, help: 'Answer yes or no. Many Indian government schemes require this.' },
  women_led: { label: 'Women-led (optional, sensitive)', numeric: false, money: false, help: 'Optional. Only add if an opportunity you care about has a rule about this. Visible only to your workspace.' },
};
