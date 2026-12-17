// Rule-based extraction helpers. Every proposal carries the exact excerpt it came from; nothing is inferred beyond the text.
export type Proposal = { field: string; label: string; value: string; excerpt: string; page: number | null; confidence: 'high' | 'medium' | 'low' };

export const SECTOR_KEYWORDS: Record<string, string[]> = {
  agritech: ['agritech', 'agri-tech', 'agriculture', 'farmer', 'farmers', 'crop', 'agronomy', 'fpo', 'kisan'],
  fintech: ['fintech', 'payments', 'lending', 'credit score', 'neobank', 'insurtech'],
  healthtech: ['healthtech', 'health care', 'healthcare', 'diagnostic', 'clinic', 'patients', 'medtech'],
  edtech: ['edtech', 'learning', 'students', 'teachers', 'school'],
  climate: ['climate', 'carbon', 'emissions', 'renewable', 'solar', 'net zero'],
  mobility: ['ev ', 'electric vehicle', 'mobility', 'logistics'],
  saas: ['saas', 'subscription software', 'b2b software'],
  deeptech: ['deep tech', 'deeptech', 'robotics', 'semiconductor', 'quantum'],
};
export const THEME_KEYWORDS: Record<string, string[]> = {
  agriculture: ['agriculture', 'farmer', 'farming', 'crop'],
  climate: ['climate', 'carbon', 'resilien', 'emission'],
  rural_livelihoods: ['rural', 'livelihood', 'village', 'smallholder'],
  gender_impact: ['women', 'gender', 'female'],
  financial_inclusion: ['financial inclusion', 'unbanked', 'underbanked'],
};
export const SECTION_KEYWORDS: Record<string, string[]> = {
  problem: ['problem', 'pain point', 'challenge'],
  solution: ['solution', 'our product', 'how it works'],
  market: ['market size', 'tam', 'sam', 'som', 'market opportunity', 'market'],
  business_model: ['business model', 'revenue model', 'pricing', 'monetiz', 'monetis'],
  traction: ['traction', 'customers', 'users', 'pilots', 'revenue', 'growth', 'mou'],
  team: ['team', 'founder', 'co-founder', 'advisor'],
  competition: ['competition', 'competitor', 'competitive landscape'],
  financials: ['financials', 'projections', 'p&l', 'burn', 'runway', 'unit economics'],
  ask: ['the ask', 'raising', 'funding ask', 'investment ask', 'we are raising'],
  use_of_funds: ['use of funds', 'fund utilization', 'fund utilisation', 'allocation of funds'],
  impact: ['impact', 'sdg', 'beneficiar', 'lives'],
  technology: ['technology', 'ai ', 'machine learning', 'model', 'ip ', 'patent'],
};

export function detectSections(text: string): string[] {
  const t = ' ' + text.toLowerCase() + ' ';
  return Object.entries(SECTION_KEYWORDS).filter(([, kws]) => kws.some((k) => t.includes(k))).map(([s]) => s);
}

function excerptAround(text: string, idx: number, len: number) {
  const s = Math.max(0, idx - 60), e = Math.min(text.length, idx + len + 80);
  return (s > 0 ? '…' : '') + text.slice(s, e).replace(/\s+/g, ' ').trim() + (e < text.length ? '…' : '');
}

const AMOUNT_RE = /(₹|rs\.?|inr|\$|usd|us\$)\s?([\d,.]+)\s?(crore|cr|lakh|lac|l|million|mn|m|k|thousand)?\b/gi;

export function parseAmount(m: RegExpExecArray): { value: number; currency: string } | null {
  const cur = /₹|rs|inr/i.test(m[1]) ? 'INR' : 'USD';
  const n = Number(m[2].replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  const unit = (m[3] || '').toLowerCase();
  const mult = unit.startsWith('cr') ? 1e7 : ['lakh', 'lac', 'l'].includes(unit) ? 1e5 : ['million', 'mn', 'm'].includes(unit) ? 1e6 : ['k', 'thousand'].includes(unit) ? 1e3 : 1;
  return { value: n * mult, currency: cur };
}

export function findAmounts(text: string) {
  const out: { value: number; currency: string; index: number; raw: string }[] = [];
  const re = new RegExp(AMOUNT_RE.source, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) { const a = parseAmount(m); if (a) out.push({ ...a, index: m.index, raw: m[0] }); }
  return out;
}

/** Propose profile fields from deck pages. Proposals are suggestions for the user to confirm, never auto-applied. */
export function proposeFromDeck(pages: string[]): Proposal[] {
  const props: Proposal[] = [];
  const all = pages.join('\n');
  const lower = all.toLowerCase();

  // Sector & themes: keyword hits with the first excerpt as evidence
  for (const [sector, kws] of Object.entries(SECTOR_KEYWORDS)) {
    const hits = kws.filter((k) => lower.includes(k));
    if (hits.length >= 2) {
      const i = lower.indexOf(hits[0]);
      props.push({ field: 'sector', label: 'Sector', value: sector, excerpt: excerptAround(all, i, hits[0].length), page: pageOf(pages, i), confidence: hits.length >= 3 ? 'medium' : 'low' });
    }
  }
  for (const [theme, kws] of Object.entries(THEME_KEYWORDS)) {
    const k = kws.find((x) => lower.includes(x));
    if (k) { const i = lower.indexOf(k); props.push({ field: 'themes', label: 'Theme', value: theme, excerpt: excerptAround(all, i, k.length), page: pageOf(pages, i), confidence: 'low' }); }
  }
  // Stage
  const stageRe = /\b(pre-seed|pre seed|seed|series a|series b)\b/i;
  const sm = stageRe.exec(all);
  if (sm) props.push({ field: 'stage', label: 'Stage', value: sm[1].toLowerCase().replace(/[\s-]/g, '_').replace('pre_seed', 'pre_seed'), excerpt: excerptAround(all, sm.index, sm[0].length), page: pageOf(pages, sm.index), confidence: 'low' });

  // Raise amount near "raising"/"ask"
  for (const a of findAmounts(all)) {
    const ctx = lower.slice(Math.max(0, a.index - 80), a.index + 40);
    if (/(raising|raise|the ask|funding ask|seeking)/.test(ctx)) {
      props.push({ field: 'target_amount', label: 'Target raise amount', value: `${a.value}|${a.currency}`, excerpt: excerptAround(all, a.index, a.raw.length), page: pageOf(pages, a.index), confidence: 'medium' });
      break;
    }
  }
  // Revenue near revenue/ARR
  for (const a of findAmounts(all)) {
    const ctx = lower.slice(Math.max(0, a.index - 60), a.index + 40);
    if (/(revenue|arr|turnover|sales)/.test(ctx) && !/(projected|projection|target|by 20)/.test(ctx)) {
      props.push({ field: 'revenue_annual', label: 'Revenue (check period!)', value: `${a.value}|${a.currency}`, excerpt: excerptAround(all, a.index, a.raw.length), page: pageOf(pages, a.index), confidence: 'low' });
      break;
    }
  }
  // Customers / users counts
  const custRe = /([\d,]+\+?)\s*(farmers|customers|users|clients|smallholders|fpos)/i;
  const cm = custRe.exec(all);
  if (cm) props.push({ field: 'customers', label: 'Customers / users', value: `${cm[1]} ${cm[2]}`, excerpt: excerptAround(all, cm.index, cm[0].length), page: pageOf(pages, cm.index), confidence: 'medium' });
  // Team size
  const tm = /team of\s+(\d+)/i.exec(all);
  if (tm) props.push({ field: 'team_size', label: 'Team size', value: tm[1], excerpt: excerptAround(all, tm.index, tm[0].length), page: pageOf(pages, tm.index), confidence: 'medium' });
  // Description: first substantial sentence of page 1
  const first = (pages[0] ?? '').replace(/\s+/g, ' ').trim();
  if (first.length > 20) props.push({ field: 'description', label: 'Company description', value: first.slice(0, 400), excerpt: first.slice(0, 200), page: 1, confidence: 'low' });
  // Use of funds page
  const ufIdx = lower.search(/use of funds|fund utili[sz]ation/);
  if (ufIdx >= 0) props.push({ field: 'use_of_funds', label: 'Use of funds', value: all.slice(ufIdx, ufIdx + 300).replace(/\s+/g, ' ').trim(), excerpt: excerptAround(all, ufIdx, 12), page: pageOf(pages, ufIdx), confidence: 'medium' });
  return props;
}

function pageOf(pages: string[], idx: number): number {
  let acc = 0;
  for (let i = 0; i < pages.length; i++) { acc += pages[i].length + 1; if (idx < acc) return i + 1; }
  return pages.length;
}

// --- Opportunity extraction from public page text (link/poster intake) ----------------------------------
const MONTHS = 'jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december';
const DATE_RE = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s-](${MONTHS})[a-z]*[,\\s-]+(20\\d\\d)\\b|\\b(${MONTHS})[a-z]*\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(20\\d\\d)\\b|\\b(20\\d\\d)-(\\d\\d)-(\\d\\d)\\b`, 'gi');

export function proposeOpportunity(text: string, title?: string): Proposal[] {
  const props: Proposal[] = [];
  const clean = text.replace(/\s+/g, ' ');
  const lower = clean.toLowerCase();
  if (title) props.push({ field: 'name', label: 'Name', value: title.slice(0, 200), excerpt: title.slice(0, 200), page: null, confidence: 'medium' });
  // Deadline: date close to deadline words
  let m: RegExpExecArray | null;
  const re = new RegExp(DATE_RE.source, 'gi');
  while ((m = re.exec(clean))) {
    const ctx = lower.slice(Math.max(0, m.index - 80), m.index);
    const iso = toIso(m);
    if (!iso) continue;
    if (/(deadline|last date|apply by|closes|closing date|due)/.test(ctx)) {
      props.push({ field: 'deadline', label: 'Deadline (as written)', value: iso, excerpt: excerptAround(clean, m.index, m[0].length), page: null, confidence: 'medium' });
      break;
    }
  }
  for (const a of findAmounts(clean)) {
    const ctx = lower.slice(Math.max(0, a.index - 80), a.index + 40);
    if (/(grant|up to|upto|funding|award|prize|investment|support of|ticket)/.test(ctx)) {
      props.push({ field: 'amount_max', label: 'Amount mentioned', value: `${a.value}|${a.currency}`, excerpt: excerptAround(clean, a.index, a.raw.length), page: null, confidence: 'low' });
      break;
    }
  }
  const eligIdx = lower.search(/eligibility|who can apply|eligible/);
  if (eligIdx >= 0) props.push({ field: 'eligibility_text', label: 'Eligibility wording', value: clean.slice(eligIdx, eligIdx + 500), excerpt: excerptAround(clean, eligIdx, 11), page: null, confidence: 'medium' });
  const kind = /\bgrant\b/.test(lower) ? 'grant' : /accelerat|incubat|cohort/.test(lower) ? 'accelerator' : /\bprize|challenge|competition\b/.test(lower) ? 'prize' : /\bloan|debt\b/.test(lower) ? 'debt' : /\bequity|invest/.test(lower) ? 'equity' : null;
  if (kind) props.push({ field: 'category', label: 'Funding type (guess from wording)', value: kind, excerpt: '', page: null, confidence: 'low' });
  for (const [sector, kws] of Object.entries(SECTOR_KEYWORDS)) {
    const k = kws.find((x) => lower.includes(x));
    if (k) props.push({ field: 'sectors', label: 'Sector mentioned', value: sector, excerpt: excerptAround(clean, lower.indexOf(k), k.length), page: null, confidence: 'low' });
  }
  return props;
}

function toIso(m: RegExpExecArray): string | null {
  const mon = (s: string) => ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(s.slice(0, 3).toLowerCase()) + 1;
  let y: number, mo: number, d: number;
  if (m[1]) { d = +m[1]; mo = mon(m[2]); y = +m[3]; }
  else if (m[4]) { mo = mon(m[4]); d = +m[5]; y = +m[6]; }
  else { y = +m[7]; mo = +m[8]; d = +m[9]; }
  if (!mo || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function htmlToText(html: string): { title: string; text: string; links: string[] } {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').replace(/\s+/g, ' ').trim();
  const links = [...html.matchAll(/<a\s[^>]*href=["']([^"'#]+)["']/gi)].map((x) => x[1]).slice(0, 200);
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ').trim();
  return { title: decode(title), text, links };
}
const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');

/** Remove emails and phone numbers before any external AI processing. */
export function redactPII(s: string) {
  return s.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]').replace(/(\+?\d[\d\s-]{8,}\d)/g, '[phone]');
}
