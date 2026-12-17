import { q, one, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { snapshotOpportunity } from './repo.js';

/** Current calendar year in India (Asia/Kolkata), so a 31 Dec evening mark counts for that year. */
export const currentYear = (d = new Date()) => Number(new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', year: 'numeric' }).format(d));
/** Years a founder can pick: this year and the five before it. */
export const yearChoices = () => { const y = currentYear(); return [0, 1, 2, 3, 4, 5].map((i) => y - i); };

/** Latest applied year per opportunity for a workspace (ignores archived applications). */
export async function appliedYears(wsId: string, oppIds?: string[]): Promise<Map<string, number>> {
  const rows = await q<any>(`SELECT opportunity_id, max(applied_year)::int AS y FROM applications
    WHERE workspace_id=$1 AND opportunity_id IS NOT NULL AND applied_year IS NOT NULL AND status <> 'archived' ${oppIds ? 'AND opportunity_id = ANY($2)' : ''}
    GROUP BY 1`, oppIds ? [wsId, oppIds] : [wsId]);
  return new Map(rows.map((r) => [r.opportunity_id, r.y]));
}

const EARLY = ['researching', 'interested', 'preparing'];

/** Mark an opportunity as already applied in `year`. Reuses an open tracked application if there is one. */
export async function markApplied(wsId: string, userId: string, o: any, year: number, ip?: string) {
  return tx(async (c) => {
    const existing = await one<any>(`SELECT id, status FROM applications WHERE workspace_id=$1 AND opportunity_id=$2 AND status <> 'archived' ORDER BY created_at DESC LIMIT 1`, [wsId, o.id], c);
    if (existing) {
      const promote = EARLY.includes(existing.status);
      await q(`UPDATE applications SET applied_year=$2::int, status=CASE WHEN $3::boolean THEN 'submitted' ELSE status END,
        submitted_at = CASE WHEN $3::boolean AND $2::int = $4::int THEN coalesce(submitted_at, now()) ELSE submitted_at END, updated_at=now() WHERE id=$1`,
        [existing.id, year, promote, currentYear()], c);
      if (promote) await q(`INSERT INTO application_status_history (application_id, from_status, to_status, changed_by, note) VALUES ($1,$2,'submitted',$3,$4)`,
        [existing.id, existing.status, userId, `Marked as already applied (${year})`], c);
      await audit({ actor: userId, workspace: wsId, action: 'application.mark_applied', objectType: 'application', objectId: existing.id, ip }, c);
      return existing.id as string;
    }
    const snapshot = await snapshotOpportunity(o.id);
    const a = await one<any>(`INSERT INTO applications (workspace_id, opportunity_id, opportunity_version, opportunity_snapshot, title, status, deadline_at, submitted_at, applied_year, quick_marked, notes, created_by)
      VALUES ($1,$2,$3,$4,$5,'submitted',$6,$7,$8,true,$9,$10) RETURNING id`,
      [wsId, o.id, o.version, snapshot, o.name, o.deadline_at, year === currentYear() ? new Date() : null, year, `Marked as already applied in ${year}.`, userId], c);
    await q(`INSERT INTO application_status_history (application_id, from_status, to_status, changed_by, note) VALUES ($1,NULL,'submitted',$2,$3)`, [a.id, userId, `Marked as already applied (${year})`], c);
    await audit({ actor: userId, workspace: wsId, action: 'application.mark_applied', objectType: 'application', objectId: a.id, ip }, c);
    return a.id as string;
  });
}

/** Undo: delete rows the button created (if nothing else was added to them); clear the year on the rest. */
export async function undoApplied(wsId: string, userId: string, oppId: string, ip?: string) {
  await tx(async (c) => {
    const rows = await q<any>(`SELECT a.id, a.quick_marked, (SELECT count(*)::int FROM submission_snapshots s WHERE s.application_id=a.id) AS snaps,
      (SELECT count(*)::int FROM application_status_history h WHERE h.application_id=a.id) AS hist
      FROM applications a WHERE a.workspace_id=$1 AND a.opportunity_id=$2 AND a.applied_year IS NOT NULL`, [wsId, oppId], c);
    for (const r of rows) {
      if (r.quick_marked && r.snaps === 0 && r.hist <= 1) {
        await q(`DELETE FROM application_status_history WHERE application_id=$1`, [r.id], c);
        await q(`DELETE FROM applications WHERE id=$1`, [r.id], c);
      } else await q(`UPDATE applications SET applied_year=NULL, updated_at=now() WHERE id=$1`, [r.id], c);
      await audit({ actor: userId, workspace: wsId, action: 'application.unmark_applied', objectType: 'application', objectId: r.id, ip }, c);
    }
  });
}
