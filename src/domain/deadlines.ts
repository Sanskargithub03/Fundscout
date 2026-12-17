export type DeadlineBasis = 'confirmed' | 'source_reported' | 'inferred' | 'rolling' | 'unknown';

export type DeadlineView = {
  dateText: string;       // exact date/time with timezone, or explanation
  relative: string | null; // only when the basis supports it
  basisLabel: string;
  daysLeft: number | null;
  passed: boolean;
};

const BASIS_LABEL: Record<DeadlineBasis, string> = {
  confirmed: 'Confirmed deadline',
  source_reported: 'Deadline as reported by source',
  inferred: 'Inferred deadline — verify with the funder',
  rolling: 'Rolling — no fixed deadline',
  unknown: 'Deadline unknown',
};

export function deadlineView(deadlineAt: Date | string | null, tz: string | null, basis: DeadlineBasis, now = new Date()): DeadlineView {
  const basisLabel = BASIS_LABEL[basis] ?? BASIS_LABEL.unknown;
  if (basis === 'rolling') return { dateText: 'No fixed deadline (rolling)', relative: null, basisLabel, daysLeft: null, passed: false };
  if (!deadlineAt || basis === 'unknown') return { dateText: 'Deadline not publicly confirmed', relative: null, basisLabel: BASIS_LABEL.unknown, daysLeft: null, passed: false };
  const d = new Date(deadlineAt);
  const zone = tz || 'Asia/Kolkata';
  let dateText: string;
  try {
    dateText = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: zone, timeZoneName: 'short' }).format(d);
  } catch {
    dateText = d.toISOString();
  }
  if (!tz) dateText += ' (timezone not stated by source; shown in IST)';
  const ms = d.getTime() - now.getTime();
  const passed = ms < 0;
  const daysLeft = Math.floor(ms / 86_400_000);
  let relative: string | null = null;
  if (basis === 'confirmed' || basis === 'source_reported') {
    if (passed) relative = 'Deadline has passed';
    else if (ms < 86_400_000) relative = `Deadline in ${Math.max(1, Math.round(ms / 3_600_000))} hours`;
    else relative = `Deadline in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`;
  }
  return { dateText, relative, basisLabel, daysLeft: basis === 'inferred' ? null : daysLeft, passed };
}

export function freshness(lastChecked: Date | string | null, freshnessDays: number, now = new Date()) {
  if (!lastChecked) return { text: 'Never checked', stale: true };
  const d = new Date(lastChecked);
  const days = Math.floor((now.getTime() - d.getTime()) / 86_400_000);
  const when = days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
  const date = d.toISOString().slice(0, 10);
  return { text: `Last checked ${when} (${date})`, stale: days > freshnessDays };
}
