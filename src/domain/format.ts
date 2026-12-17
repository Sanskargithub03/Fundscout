/** Format money without conversion. INR uses lakh/crore. Unknown stays "Unknown". */
export function money(amount: number | null | undefined, currency?: string | null): string {
  if (amount === null || amount === undefined || Number.isNaN(amount)) return 'Unknown';
  const cur = (currency || '').toUpperCase();
  if (cur === 'INR') {
    if (amount >= 1e7) return `₹${trim(amount / 1e7)} crore`;
    if (amount >= 1e5) return `₹${trim(amount / 1e5)} lakh`;
    return `₹${amount.toLocaleString('en-IN')}`;
  }
  const sym: Record<string, string> = { USD: '$', EUR: '€', GBP: '£' };
  return `${sym[cur] ?? (cur ? cur + ' ' : '')}${amount.toLocaleString('en-US')}`;
}
const trim = (n: number) => (Math.round(n * 100) / 100).toString();

export function amountRange(min: number | null, max: number | null, currency: string | null, text?: string | null) {
  if (min == null && max == null) return text || 'Not publicly confirmed';
  if (min != null && max != null && min !== max) return `${money(min, currency)} – ${money(max, currency)}`;
  if (max != null) return min == null ? `Up to ${money(max, currency)}` : money(max, currency);
  return `From ${money(min, currency)}`;
}

export const LABELS = {
  lead_type: {
    open_call: 'Open call',
    rolling_confirmed: 'Rolling applications confirmed',
    potential_investor: 'Potential investor lead',
    availability_unknown: 'Availability unknown',
    historical: 'Historical funding lead — not an open opportunity',
  } as Record<string, string>,
  lead_help: {
    open_call: 'A specific application window is publicly open.',
    rolling_confirmed: 'The organisation explicitly says it accepts applications or pitches at any time.',
    potential_investor: 'Public or past evidence suggests relevance, but it has not confirmed it is taking pitches now.',
    availability_unknown: 'No reliable public evidence confirms whether this is currently available.',
    historical: 'Past funding activity that may show relevance. It does not mean anything is open now.',
  } as Record<string, string>,
  category: {
    grant: 'Grant', government_scheme: 'Government scheme', equity: 'Equity investment', debt: 'Loan / debt',
    accelerator: 'Accelerator / incubator', prize: 'Prize / competition', other: 'Other support',
  } as Record<string, string>,
  status: {
    upcoming: 'Upcoming', open: 'Open', rolling: 'Rolling', closed: 'Closed', paused: 'Paused',
    announced: 'Announced', unknown: 'Status unknown', stale: 'Needs re-check',
  } as Record<string, string>,
  verification: {
    verified: 'Verified from official source', secondary: 'Reported by a secondary source',
    unconfirmed: 'Unconfirmed', unavailable: 'Information unavailable',
  } as Record<string, string>,
  app_status: {
    researching: 'Researching', interested: 'Interested', preparing: 'Preparing', submitted: 'Submitted',
    in_review: 'In review', next_stage: 'Interview / next stage', awarded: 'Awarded', rejected: 'Rejected',
    withdrawn: 'Withdrawn', archived: 'Archived',
  } as Record<string, string>,
  stage: {
    idea: 'Idea', pre_seed: 'Pre-seed', seed: 'Seed', series_a: 'Series A', series_b: 'Series B', later: 'Later stage', other: 'Other',
  } as Record<string, string>,
  funding_type: {
    grant: 'Grant', government_scheme: 'Government scheme', equity: 'Equity', debt: 'Debt / loan',
    accelerator: 'Accelerator', prize: 'Prize', other: 'Other',
  } as Record<string, string>,
  pipeline: {
    to_research: 'To research', researching: 'Researching', ready_to_pitch: 'Ready to pitch', pitched: 'Pitched (by you)',
    in_conversation: 'In conversation', passed: 'Passed',
  } as Record<string, string>,
};

export const label = (group: keyof typeof LABELS, v: string | null | undefined) => (v ? LABELS[group][v] ?? v : 'Unknown');
