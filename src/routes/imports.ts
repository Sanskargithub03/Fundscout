import { Router } from 'express';
import { q, one, tx } from '../db.js';
import { ah, flash, str, HttpError, uuidOk, P } from '../lib/http.js';
import { html, extLink } from '../lib/html.js';
import { page, csrfField, field, select, textarea, empty } from '../views/layout.js';
import { requireStaff } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { checkUrl } from '../lib/safeFetch.js';

export const importsRouter = Router();
const staff = requireStaff('curator', 'platform_admin');
const STATUS: Record<string, string> = {
  unverified: 'Unverified (from your list)', verified: 'Verified on official site', needs_follow_up: 'Partly verified — follow up',
  not_found: 'Official site not found', excluded: 'Excluded',
};
const safeUrl = (v: unknown) => { const s = str(v, 2000); if (!s) return null; try { return checkUrl(s).toString(); } catch { return null; } };

importsRouter.get('/admin/imports', staff, ah(async (req, res) => {
  const st = str(req.query.status, 30), cat = str(req.query.category, 40);
  const params: unknown[] = []; const where: string[] = [];
  if (st) { params.push(st); where.push(`status=$${params.length}`); }
  if (cat) { params.push(cat); where.push(`mapped_category=$${params.length}`); }
  const rows = await q<any>(`SELECT * FROM catalog_imports ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY priority NULLS LAST, row_no`, params);
  const counts = await q<any>(`SELECT status, count(*)::int AS n FROM catalog_imports GROUP BY status`);
  const cats = await q<any>(`SELECT DISTINCT mapped_category FROM catalog_imports ORDER BY 1`);
  res.send(page(req, 'Imported source list', html`<p><a href="/admin">← Admin</a></p><h1>Imported source list</h1>
    <div class="callout warn">These rows come from a user-supplied list. Notes in the “From the list” column are unverified and are never shown to startups.
      A row becomes usable only after a curator records the official URL and what the official page says.</div>
    <p>${counts.map((c) => html`<span class="tag">${STATUS[c.status] ?? c.status}: ${c.n}</span>`)}</p>
    <form method="get" class="filters">${select('Status', 'status', st, [['', 'All'], ...Object.entries(STATUS)])}${select('Category', 'category', cat, [['', 'All'], ...cats.map((c) => [c.mapped_category, c.mapped_category] as [string, string])])}<button>Filter</button></form>
    ${rows.length ? html`<table><thead><tr><th>#</th><th>Name</th><th>From the list (unverified)</th><th>Status</th><th>Official source</th></tr></thead><tbody>
      ${rows.map((r) => html`<tr><td>${r.row_no}</td><td><a href="/admin/imports/${r.id}">${r.name}</a><br><span class="muted">${r.original_type ?? ''}</span></td>
        <td class="muted">${r.original_stage_focus ?? ''} · ${r.original_base ?? ''}<br>${r.original_notes ?? ''}</td>
        <td>${STATUS[r.status]}${r.verified_at ? html`<br><span class="muted">checked ${new Date(r.verified_at).toISOString().slice(0, 10)}</span>` : ''}</td>
        <td>${r.official_url ? extLink(r.official_url, 'official site') : '—'}${r.evidence_note ? html`<br><span class="help">${r.evidence_note}</span>` : ''}${r.discrepancy_note ? html`<br><span class="stale">Differs from list: ${r.discrepancy_note}</span>` : ''}</td></tr>`)}
    </tbody></table>` : empty('No rows', 'Import a list with scripts/import-sources.ts.')}`).toString());
}));

importsRouter.get('/admin/imports/:id', staff, ah(async (req, res) => {
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const r = await one<any>(`SELECT * FROM catalog_imports WHERE id=$1`, [P(req).id]);
  if (!r) throw new HttpError(404, 'Not found');
  res.send(page(req, r.name, html`<p><a href="/admin/imports">← Imported list</a></p><h1>${r.name}</h1>
    <h2>Original row (unverified)</h2><table><tbody>${Object.entries(r.original_row).map(([k, v]) => html`<tr><th scope="row">${k}</th><td>${v ?? ''}</td></tr>`)}</tbody></table>
    ${r.organization_id ? html`<p>Linked organisation: <a href="/admin/organizations/${r.organization_id}">open</a></p>` : ''}
    <form method="post" action="/admin/imports/${r.id}" class="card">${csrfField(req)}<h2 style="margin-top:0">Verification</h2>
      ${select('Status', 'status', r.status, Object.entries(STATUS))}
      ${field('Official website', 'official_url', r.official_url, { type: 'url' })}
      ${field('Evidence page (official)', 'evidence_url', r.evidence_url, { type: 'url' })}
      ${textarea('What the official page says', 'evidence_note', r.evidence_note)}
      ${textarea('Where your list differs from the official source', 'discrepancy_note', r.discrepancy_note)}
      ${!r.organization_id ? html`<label><input type="checkbox" name="create_org" value="1"> Create a catalog organisation and a draft manual source from this (only if verified)</label>` : ''}
      <p><button>Save</button></p></form>`).toString());
}));

importsRouter.post('/admin/imports/:id', staff, ah(async (req, res) => {
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const r = await one<any>(`SELECT * FROM catalog_imports WHERE id=$1`, [P(req).id]);
  if (!r) throw new HttpError(404, 'Not found');
  const b = req.body;
  const status = b.status in STATUS ? b.status : r.status;
  const official = safeUrl(b.official_url), evidence = safeUrl(b.evidence_url);
  if (status === 'verified' && (!official || !evidence)) throw new HttpError(400, 'A verified row needs both an official website and an official evidence page.');
  await tx(async (c) => {
    await q(`UPDATE catalog_imports SET status=$2, official_url=$3, evidence_url=$4, evidence_note=$5, discrepancy_note=$6,
      verified_at=CASE WHEN $2 IN ('verified','needs_follow_up','not_found') THEN now() ELSE verified_at END, verified_by=$7 WHERE id=$1`,
      [r.id, status, official, evidence, str(b.evidence_note, 2000), str(b.discrepancy_note, 2000), req.user!.display_name], c);
    if (b.create_org === '1' && status === 'verified' && !r.organization_id) {
      const o = await one<any>(`INSERT INTO organizations (name, category, website, description, evidence_urls, verification, last_checked_at) VALUES ($1,$2,$3,$4,$5,'verified',now()) RETURNING id`,
        [r.name, r.mapped_category, official, str(b.evidence_note, 2000), [evidence]], c);
      const s = await one<any>(`INSERT INTO sources (organization_id, name, url, connector_type, status, access_notes, created_by) VALUES ($1,$2,$3,'manual','draft',$4,$5) RETURNING id`,
        [o.id, `${r.name} — official page`, evidence, 'Created from imported list after verification. Review terms/robots before enabling automated checks.', req.user!.id], c);
      await q(`UPDATE catalog_imports SET organization_id=$2, source_id=$3 WHERE id=$1`, [r.id, o.id, s.id], c);
    }
    await audit({ actor: req.user!.id, action: 'import.verify', objectType: 'catalog_import', objectId: r.id, meta: { status }, ip: req.ip }, c);
  });
  flash(req, 'success', 'Saved.');
  res.redirect(`/admin/imports/${r.id}`);
}));
