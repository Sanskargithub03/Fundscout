import { SECTION_KEYWORDS, findAmounts } from './extract/text.js';
import { money } from './format.js';

export type DeckRequirement = { id: string; label: string; keywords: string[]; explicit: boolean; source_url: string | null; quote: string | null };

export type GuidanceItem = {
  requirement: DeckRequirement;
  status: 'addressed' | 'possibly_thin' | 'missing';
  slides: number[];
  suggestion: string;
};

export type DeckGuidance = {
  explicit: GuidanceItem[];
  general: GuidanceItem[];
  inconsistencies: string[];
  missingInfo: string[];
  note: string;
};

// General good-practice checks. Always labelled "general suggestion", never presented as a funder requirement.
const GENERAL: DeckRequirement[] = [
  { id: 'g-problem', label: 'Problem', keywords: SECTION_KEYWORDS.problem, explicit: false, source_url: null, quote: null },
  { id: 'g-solution', label: 'Solution / product', keywords: SECTION_KEYWORDS.solution, explicit: false, source_url: null, quote: null },
  { id: 'g-traction', label: 'Traction', keywords: SECTION_KEYWORDS.traction, explicit: false, source_url: null, quote: null },
  { id: 'g-team', label: 'Team', keywords: SECTION_KEYWORDS.team, explicit: false, source_url: null, quote: null },
  { id: 'g-ask', label: 'Funding ask', keywords: SECTION_KEYWORDS.ask, explicit: false, source_url: null, quote: null },
];

function locate(pages: string[], keywords: string[]) {
  const lower = pages.map((p) => ' ' + p.toLowerCase() + ' ');
  const slides: number[] = [];
  let hits = 0;
  lower.forEach((p, i) => {
    const n = keywords.filter((k) => p.includes(k.toLowerCase())).length;
    if (n) { slides.push(i + 1); hits += n; }
  });
  return { slides, hits };
}

export function compareDeck(
  pages: string[],
  requirements: DeckRequirement[],
  profileFacts: Record<string, { value_num: number | null; currency: string | null; period: string | null }>,
): DeckGuidance {
  const evalReq = (r: DeckRequirement): GuidanceItem => {
    const { slides, hits } = locate(pages, r.keywords);
    if (!slides.length) return { requirement: r, status: 'missing', slides, suggestion: `Add a slide covering “${r.label}”.` };
    const totalWords = slides.reduce((a, s) => a + pages[s - 1].split(/\s+/).length, 0);
    if (hits < 2 && totalWords < 40) return { requirement: r, status: 'possibly_thin', slides, suggestion: `Slide ${slides.join(', ')} touches on “${r.label}” briefly; consider adding detail and evidence.` };
    return { requirement: r, status: 'addressed', slides, suggestion: `Covered on slide ${slides.join(', ')}. Check it answers the funder's wording.` };
  };

  const explicit = requirements.map(evalReq);
  const general = GENERAL.filter((g) => !requirements.some((r) => r.label.toLowerCase() === g.label.toLowerCase())).map(evalReq).filter((g) => g.status !== 'addressed');

  const inconsistencies: string[] = [];
  const rev = profileFacts['revenue_annual'];
  if (rev?.value_num != null) {
    const all = pages.join('\n');
    const lower = all.toLowerCase();
    for (const a of findAmounts(all)) {
      const ctx = lower.slice(Math.max(0, a.index - 60), a.index + 40);
      if (/(revenue|arr|turnover)/.test(ctx) && !/(projected|target)/.test(ctx) && a.currency === (rev.currency ?? '').toUpperCase() && Math.abs(a.value - rev.value_num) / rev.value_num > 0.1) {
        inconsistencies.push(`Deck mentions revenue of ${money(a.value, a.currency)} (“${a.raw}”) but your confirmed profile says ${money(rev.value_num, rev.currency)}${rev.period ? ` for ${rev.period}` : ''}. Check which is current and label the period.`);
        break;
      }
    }
  }

  const missingInfo = explicit.filter((e) => e.status === 'missing').map((e) => `Information needed from you for: ${e.requirement.label}. FundScout will not write these figures or claims for you.`);

  return {
    explicit, general, inconsistencies, missingInfo,
    note: requirements.length
      ? 'Explicit requirements come from the funder’s published guidance (linked). General suggestions are common practice, not funder requirements.'
      : 'This funder has no published deck requirements recorded, so only general suggestions are shown.',
  };
}
