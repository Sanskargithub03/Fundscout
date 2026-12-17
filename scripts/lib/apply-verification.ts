/** Shared writer for verification batches of the imported source list. See scripts/verify-batch-*.ts. */
import { pool, q, one, tx } from '../../src/db.js';
import { migrate } from '../../src/migrate.js';

export const BATCH = 'user-list-2026-12-17';
export type Lead = { sectors: string[]; stages: string[]; category: string; summary: string; amount_text?: string; submission_route?: string; geographies?: string[]; is_international?: boolean };
export type Entry = {
  row: number; status: 'verified' | 'needs_follow_up';
  official: string; evidence: string; note: string; discrepancy?: string; // official/evidence are '' when no official page was found
  linkOrg?: string;       // existing organisation name to link instead of creating a new one
  lead?: Lead;
};

export async function applyBatch(E: Entry[], label: string, CHECKED: string, priority: number) {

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
          VALUES ($1,$2,$3,'manual','draft',168,30,$4,$5) RETURNING id`, [orgId, `${r.name} — official page`, e.evidence, `From the user list; verified manually on ${CHECKED.slice(0, 10)}. Review terms and robots.txt before enabling automated checks.`, CHECKED], c)).id;
        if (e.lead && !(await one(`SELECT 1 FROM opportunities WHERE organization_id=$1 AND owner_workspace_id IS NULL`, [orgId], c))) {
          const o = await one<any>(`INSERT INTO opportunities (organization_id, name, lead_type, category, summary, geographies, is_international, sectors, stages, amount_text, application_url, deadline_basis, status, last_checked_at, freshness_days, confidence, verification, review_state)
            VALUES ($1,$2,'potential_investor',$3,$4,$5,$6,$7,$8,$9,$10,'unknown','unknown',$11,30,'medium','verified','published') RETURNING id`,
            [orgId, r.name, e.lead.category, e.lead.summary, e.lead.geographies ?? ['IN'], e.lead.is_international ?? false, e.lead.sectors, e.lead.stages, e.lead.amount_text ?? 'Not publicly confirmed', e.lead.submission_route ?? e.official, CHECKED], c);
          await q(`INSERT INTO opportunity_sources (opportunity_id, source_id, url, observed_at, evidence_quote, verification) VALUES ($1,$2,$3,$4,$5,'verified')`, [o.id, srcId, e.evidence, CHECKED, e.note.slice(0, 500)], c);
          await q(`INSERT INTO opportunity_versions (opportunity_id, version, snapshot) VALUES ($1,1,$2)`, [o.id, JSON.stringify({ seed: label })], c);
          leads++;
        }
      }
      await q(`UPDATE catalog_imports SET status=$2, official_url=$3, evidence_url=$4, evidence_note=$5, discrepancy_note=$6, verified_at=$7, verified_by=$10,
        priority=$11, organization_id=$8, source_id=$9 WHERE id=$1`, [r.id, e.status, e.official || null, e.evidence || null, e.note, e.discrepancy ?? null, CHECKED, orgId ?? null, srcId ?? null, `research session (${label})`, priority], c);
    });
    e.status === 'verified' ? verified++ : followUp++;
  }
  console.log(`${label}: ${verified} verified, ${followUp} need follow-up, ${leads} investor/programme leads published.`);
  await pool.end();
}
