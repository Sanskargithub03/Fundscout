import { q, one, Q, pool } from '../db.js';
import type { MatchProfile, Fact, Criterion, MatchOpportunity } from './matching.js';

export async function getProfile(wsId: string, c: Q = pool) {
  return one<any>(`SELECT * FROM startup_profiles WHERE workspace_id=$1`, [wsId], c);
}
export async function getPrefs(wsId: string, c: Q = pool) {
  return one<any>(`SELECT * FROM funding_preferences WHERE workspace_id=$1`, [wsId], c);
}
export async function currentFacts(wsId: string, c: Q = pool) {
  const rows = await q<any>(`SELECT * FROM profile_facts WHERE workspace_id=$1 AND superseded_at IS NULL ORDER BY key`, [wsId], c);
  const facts: Record<string, Fact & { id: string; origin: string; source_excerpt: string | null; created_at: string }> = {};
  for (const r of rows) facts[r.key] = r;
  return facts;
}

export async function loadMatchProfile(wsId: string): Promise<MatchProfile> {
  const [p, prefs, facts] = await Promise.all([getProfile(wsId), getPrefs(wsId), currentFacts(wsId)]);
  return {
    sector: p?.sector ?? null, sub_sector: p?.sub_sector ?? null, business_model: p?.business_model ?? null, stage: p?.stage ?? null,
    entity_type: p?.entity_type ?? null, country_of_incorporation: p?.country_of_incorporation ?? null,
    operating_geographies: p?.operating_geographies ?? [], incorporation_date: p?.incorporation_date ?? null,
    themes: p?.themes ?? [], technology_focus: p?.technology_focus ?? [], facts,
    prefs: {
      funding_types: prefs?.funding_types ?? [], stages: prefs?.stages ?? [], target_amount: prefs?.target_amount ?? null,
      currency: prefs?.currency ?? 'INR', geo_scope: prefs?.geo_scope ?? 'india_only', intl_priority: prefs?.intl_priority ?? 'india_first',
      weights: prefs?.weights ?? null, blocker_policy: prefs?.blocker_policy ?? 'flag_and_rank_lower',
    },
  };
}

/** Opportunities a workspace may see: published public catalog records + its own private captures. */
export const VISIBLE = `(o.review_state='published' AND o.owner_workspace_id IS NULL OR o.owner_workspace_id = $1) AND o.duplicate_of IS NULL`;

export async function criteriaFor(ids: string[]): Promise<Record<string, Criterion[]>> {
  if (!ids.length) return {};
  const rows = await q<any>(`SELECT * FROM opportunity_criteria WHERE opportunity_id = ANY($1) ORDER BY hard DESC, label`, [ids]);
  const out: Record<string, Criterion[]> = {};
  for (const r of rows) (out[r.opportunity_id] ??= []).push(r);
  return out;
}

export function toMatchOpp(o: any, criteria: Criterion[]): MatchOpportunity {
  return {
    lead_type: o.lead_type, category: o.category, sectors: o.sectors, stages: o.stages, entity_types: o.entity_types, themes: o.themes,
    geographies: o.geographies, is_international: o.is_international, amount_min: o.amount_min, amount_max: o.amount_max, currency: o.currency,
    deadline_at: o.deadline_at, deadline_basis: o.deadline_basis, status: o.status, criteria,
  };
}

export async function getVisibleOpportunity(wsId: string, oppId: string) {
  return one<any>(`SELECT o.*, org.name AS org_name, org.website AS org_website, org.category AS org_category, org.accepts_rolling_pitches, org.submission_route,
      org.evidence_urls AS org_evidence, org.last_checked_at AS org_checked, coalesce(o.freshness_days, 14) AS fresh_days
    FROM opportunities o LEFT JOIN organizations org ON org.id=o.organization_id WHERE o.id=$2 AND ${VISIBLE}`, [wsId, oppId]);
}

export async function snapshotOpportunity(oppId: string, c: Q = pool) {
  const o = await one<any>(`SELECT o.*, org.name AS org_name FROM opportunities o LEFT JOIN organizations org ON org.id=o.organization_id WHERE o.id=$1`, [oppId], c);
  if (!o) return null;
  delete o.search;
  const criteria = await q(`SELECT key,label,operator,value_num,value_text,value_list,currency,hard,source_wording,evidence_url,confidence FROM opportunity_criteria WHERE opportunity_id=$1`, [oppId], c);
  const sources = await q(`SELECT url, observed_at, evidence_quote, verification FROM opportunity_sources WHERE opportunity_id=$1`, [oppId], c);
  return { ...o, criteria, sources, snapshot_taken_at: new Date().toISOString() };
}

export async function workspacesFor(userId: string) {
  return q<{ id: string; name: string; role: string }>(`SELECT w.id, coalesce(w.trading_name, w.legal_name) AS name, m.role FROM memberships m JOIN workspaces w ON w.id=m.workspace_id
    WHERE m.user_id=$1 AND m.status='active' AND w.deletion_requested_at IS NULL ORDER BY name`, [userId]);
}

export async function unreadCount(wsId: string, userId: string) {
  const r = await one<{ n: number }>(`SELECT count(*)::int AS n FROM notifications WHERE workspace_id=$1 AND user_id=$2 AND read_at IS NULL`, [wsId, userId]);
  return r?.n ?? 0;
}

export async function notify(wsId: string, event: string, title: string, link: string | null, dedupeKey: string, c: Q = pool) {
  // In-app notification to every active member who has opted into this event type.
  await q(`INSERT INTO notifications (workspace_id, user_id, event, title, link, dedupe_key)
    SELECT m.workspace_id, m.user_id, $2, $3, $4, $5 || ':' || m.user_id FROM memberships m
    LEFT JOIN notification_prefs np ON np.user_id=m.user_id AND np.workspace_id=m.workspace_id
    WHERE m.workspace_id=$1 AND m.status='active' AND coalesce((np.in_app->>$2)::boolean, true)
    ON CONFLICT (user_id, dedupe_key) DO NOTHING`, [wsId, event, title, link, dedupeKey], c);
}
