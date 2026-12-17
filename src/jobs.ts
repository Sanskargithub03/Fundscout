import { q, one, pool } from './db.js';
import { currentYear } from './domain/applied.js';
import { runSource } from './connectors/index.js';
import { notify, loadMatchProfile, criteriaFor, toMatchOpp } from './domain/repo.js';
import { computeMatch, SCORING_VERSION } from './domain/matching.js';

export async function enqueue(type: string, payload: object = {}, opts: { key?: string; runAt?: Date } = {}) {
  await q(`INSERT INTO jobs (type, payload, idempotency_key, run_at) VALUES ($1,$2,$3,coalesce($4, now())) ON CONFLICT (idempotency_key) DO NOTHING`, [type, payload, opts.key ?? null, opts.runAt ?? null]);
}

const handlers: Record<string, (p: any) => Promise<void>> = {
  async source_check(p) { await runSource(p.sourceId); },

  /** Mark records stale when not checked within their freshness window; close past-deadline calls. */
  async freshness_sweep() {
    const stale = await q<any>(`UPDATE opportunities o SET status='stale', updated_at=now() FROM (
        SELECT o2.id FROM opportunities o2 LEFT JOIN opportunity_sources os ON os.opportunity_id=o2.id LEFT JOIN sources s ON s.id=os.source_id
        WHERE o2.owner_workspace_id IS NULL AND o2.review_state='published' AND o2.status IN ('open','upcoming','rolling','unknown','announced') AND o2.lead_type <> 'historical'
        GROUP BY o2.id, o2.last_checked_at, o2.freshness_days
        HAVING o2.last_checked_at IS NULL OR o2.last_checked_at < now() - make_interval(days => coalesce(o2.freshness_days, min(s.freshness_days), 14))) x
      WHERE o.id=x.id AND o.is_demo = false RETURNING o.id`);
    for (const r of stale) await q(`INSERT INTO review_items (kind, opportunity_id, details) VALUES ('stale',$1,'{"note":"Not checked within its freshness window."}') ON CONFLICT DO NOTHING`, [r.id]);
    await q(`UPDATE opportunities SET status='closed', updated_at=now() WHERE status IN ('open','upcoming') AND deadline_basis IN ('confirmed','source_reported') AND deadline_at < now()`);
  },

  /** Recheck sources for saved opportunities with deadlines in the next 3 days (at most once per 24h). */
  async near_deadline_recheck() {
    const rows = await q<any>(`SELECT DISTINCT s.id FROM opportunities o JOIN opportunity_sources os ON os.opportunity_id=o.id JOIN sources s ON s.id=os.source_id
      WHERE o.deadline_at BETWEEN now() AND now() + interval '3 days' AND s.status='active' AND s.connector_type <> 'manual' AND (s.last_run_at IS NULL OR s.last_run_at < now() - interval '24 hours')`);
    for (const r of rows) await enqueue('source_check', { sourceId: r.id }, { key: `recheck:${r.id}:${new Date().toISOString().slice(0, 10)}` });
  },

  async deadline_reminders() {
    const rows = await q<any>(`SELECT s.workspace_id, o.id, o.name, o.deadline_at FROM saved_items s JOIN opportunities o ON o.id=s.opportunity_id
      WHERE s.state='saved' AND o.deadline_basis IN ('confirmed','source_reported') AND o.deadline_at BETWEEN now() AND now() + interval '7 days'`);
    for (const r of rows) {
      const days = Math.max(0, Math.floor((new Date(r.deadline_at).getTime() - Date.now()) / 86_400_000));
      const bucket = days <= 1 ? '1d' : days <= 3 ? '3d' : '7d';
      await notify(r.workspace_id, 'deadline', `Deadline in ${days} day${days === 1 ? '' : 's'}: ${r.name}`, `/w/${r.workspace_id}/opportunities/${r.id}`, `deadline:${r.id}:${bucket}`);
    }
  },

  async follow_up_reminders() {
    const rows = await q<any>(`SELECT workspace_id, id, title, follow_up_at FROM applications WHERE follow_up_at <= current_date AND status NOT IN ('awarded','rejected','withdrawn','archived')`);
    for (const r of rows) await notify(r.workspace_id, 'follow_up', `Follow up today: ${r.title}`, `/w/${r.workspace_id}/applications/${r.id}`, `followup:${r.id}:${r.follow_up_at}`);
  },

  async saved_change_alerts() {
    const rows = await q<any>(`SELECT s.workspace_id, o.id, o.name, o.version FROM saved_items s JOIN opportunities o ON o.id=s.opportunity_id WHERE s.state='saved' AND s.seen_version IS NOT NULL AND o.version > s.seen_version`);
    for (const r of rows) await notify(r.workspace_id, 'saved_change', `Updated: ${r.name} has changed since you last looked`, `/w/${r.workspace_id}/opportunities/${r.id}`, `change:${r.id}:${r.version}`);
  },

  /** Recompute matches per workspace and notify about new high-fit (4+) opportunities that are not blocked. */
  async refresh_matches() {
    const wss = await q<any>(`SELECT id FROM workspaces WHERE deletion_requested_at IS NULL`);
    for (const w of wss) {
      const profile = await loadMatchProfile(w.id);
      const opps = await q<any>(`SELECT o.* FROM opportunities o WHERE ((o.review_state='published' AND o.owner_workspace_id IS NULL) OR o.owner_workspace_id=$1) AND o.duplicate_of IS NULL
        AND o.lead_type <> 'historical' AND o.status NOT IN ('closed','stale') AND ($2 = 'india_plus_international' OR o.is_international=false)
        AND NOT EXISTS (SELECT 1 FROM applications ap WHERE ap.workspace_id=$1 AND ap.opportunity_id=o.id AND ap.applied_year=$3 AND ap.status <> 'archived')`, [w.id, profile.prefs.geo_scope, currentYear()]);
      const crit = await criteriaFor(opps.map((o) => o.id));
      for (const o of opps) {
        const m = computeMatch(profile, toMatchOpp(o, crit[o.id] ?? []));
        const prev = await one<any>(`SELECT fit_score FROM matches WHERE workspace_id=$1 AND opportunity_id=$2`, [w.id, o.id]);
        await q(`INSERT INTO matches (workspace_id, opportunity_id, opportunity_version, fit_score, ranking_score, eligibility, factors, scoring_version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
          ON CONFLICT (workspace_id, opportunity_id) DO UPDATE SET opportunity_version=$3, fit_score=$4, ranking_score=$5, eligibility=$6, factors=$7, scoring_version=$8, computed_at=now()`,
          [w.id, o.id, o.version, m.fit, m.rankingScore, m.eligibility, JSON.stringify(m.factors), SCORING_VERSION]);
        if (!prev && m.fit >= 4 && m.eligibility !== 'Not eligible' && !o.owner_workspace_id) {
          await notify(w.id, 'high_fit', `New high-fit match (${m.fit}/5): ${o.name}`, `/w/${w.id}/opportunities/${o.id}`, `highfit:${o.id}`);
        }
      }
    }
  },
};

/** Claim and run one due job. Returns false when the queue is empty. */
export async function runOne(): Promise<boolean> {
  const c = await pool.connect();
  let job: any;
  try {
    await c.query('BEGIN');
    job = (await c.query(`SELECT * FROM jobs WHERE status='queued' AND run_at <= now() ORDER BY run_at LIMIT 1 FOR UPDATE SKIP LOCKED`)).rows[0];
    if (!job) { await c.query('COMMIT'); return false; }
    await c.query(`UPDATE jobs SET status='running', locked_at=now(), attempts=attempts+1 WHERE id=$1`, [job.id]);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  try {
    const h = handlers[job.type];
    if (!h) throw new Error(`No handler for ${job.type}`);
    await h(job.payload);
    await q(`UPDATE jobs SET status='done', finished_at=now(), last_error=NULL WHERE id=$1`, [job.id]);
  } catch (e) {
    const attempts = job.attempts + 1;
    const dead = attempts >= job.max_attempts;
    await q(`UPDATE jobs SET status=$2, last_error=$3, run_at=now() + make_interval(secs => $4) WHERE id=$1`, [job.id, dead ? 'dead' : 'queued', String((e as Error).message).slice(0, 500), Math.min(3600, 30 * 2 ** attempts)]);
  }
  return true;
}

/** Scheduler: enqueue due source checks and periodic maintenance jobs. Idempotency keys make repeated ticks safe. */
export async function schedule() {
  const due = await q<any>(`SELECT id, cadence_hours FROM sources WHERE status='active' AND connector_type <> 'manual' AND (last_run_at IS NULL OR last_run_at < now() - make_interval(hours => cadence_hours))`);
  const hourBucket = new Date().toISOString().slice(0, 13);
  for (const s of due) await enqueue('source_check', { sourceId: s.id }, { key: `src:${s.id}:${hourBucket}` });
  for (const t of ['freshness_sweep', 'near_deadline_recheck', 'deadline_reminders', 'follow_up_reminders', 'saved_change_alerts', 'refresh_matches']) {
    await enqueue(t, {}, { key: `${t}:${hourBucket}` });
  }
}
