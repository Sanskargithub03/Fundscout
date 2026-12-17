import { Router } from 'express';
import { q, one, tx } from '../db.js';
import { ah, flash, str, num, list, HttpError, uuidOk, P } from '../lib/http.js';
import { html, extLink } from '../lib/html.js';
import { page, csrfField, field, select, textarea, empty, opts, leadBadge, demoBadge, freshLine } from '../views/layout.js';
import { requireStaff } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { LABELS, label, amountRange } from '../domain/format.js';
import { FUNDING_TYPES } from '../domain/options.js';
import { runSource } from '../connectors/index.js';
import { checkUrl } from '../lib/safeFetch.js';
import { notify, snapshotOpportunity } from '../domain/repo.js';

export const adminRouter = Router();
const staff = requireStaff('curator', 'platform_admin');
const adminOnly = requireStaff('platform_admin');
const ORG_CATS: [string, string][] = [
  ['government', 'Government department / ministry / agency'], ['public_fund', 'Government-backed fund / DFI / public financial institution'], ['research_industry_body', 'Standards, research or industry body'],
  ['incubator_accelerator', 'Incubator / accelerator / startup mission'], ['vc', 'VC firm'], ['micro_vc', 'Micro-VC / small investment firm'], ['angel_network', 'Angel network / investor group'],
  ['bank_nbfc', 'Bank / NBFC / lender'], ['venture_debt', 'Venture debt fund'], ['family_office', 'Family office / group'], ['foundation', 'Foundation / philanthropy'], ['corporate', 'Corporate programme'], ['competition', 'Competition / prize organiser'], ['other', 'Other'],
];
const safeUrl = (v: unknown) => { const s = str(v, 2000); if (!s) return null; try { return checkUrl(s).toString(); } catch { return null; } };

adminRouter.get('/admin', staff, ah(async (req, res) => {
  const [src] = await q<any>(`SELECT count(*) FILTER (WHERE status='active')::int AS active, count(*) FILTER (WHERE status='error')::int AS error, count(*) FILTER (WHERE status='paused')::int AS paused, count(*) FILTER (WHERE status='draft')::int AS draft FROM sources`);
  const [rev] = await q<any>(`SELECT count(*)::int AS n FROM review_items WHERE state='open'`);
  const [opp] = await q<any>(`SELECT count(*) FILTER (WHERE review_state='published' AND owner_workspace_id IS NULL)::int AS published, count(*) FILTER (WHERE review_state='needs_review')::int AS needs_review,
    count(*) FILTER (WHERE status='stale')::int AS stale, count(*) FILTER (WHERE is_demo)::int AS demo FROM opportunities`);
  const [jobs] = await q<any>(`SELECT count(*) FILTER (WHERE status='dead')::int AS dead, count(*) FILTER (WHERE status='queued')::int AS queued FROM jobs`);
  res.send(page(req, 'Admin', html`<h1>Source curation and admin</h1>
    <p class="callout">Staff tools. Staff accounts have no access to startup workspaces, profiles or documents unless a workspace owner grants temporary, audited support access.</p>
    <div class="grid">
      <div class="card"><h3><a href="/admin/sources">Sources</a></h3><p>${src.active} active · ${src.error} failing · ${src.paused} paused · ${src.draft} draft</p></div>
      <div class="card"><h3><a href="/admin/review">Review queue</a></h3><p>${rev.n} open items (changes, low confidence, stale, errors, duplicates)</p></div>
      <div class="card"><h3><a href="/admin/opportunities">Opportunity records</a></h3><p>${opp.published} published · ${opp.needs_review} need review · ${opp.stale} stale · ${opp.demo} demo</p></div>
      <div class="card"><h3><a href="/admin/organizations">Organisations</a></h3><p>Funders and support organisations in the catalog.</p></div>
      <div class="card"><h3><a href="/admin/duplicates">Possible duplicates</a></h3></div>
      <div class="card"><h3><a href="/admin/imports">Imported source lists</a></h3><p>Research leads from your lists, with verification status.</p></div>
      <div class="card"><h3>Background jobs</h3><p>${jobs.queued} queued · ${jobs.dead} failed permanently</p></div>
      ${req.user!.platform_role === 'platform_admin' ? html`<div class="card"><h3><a href="/admin/audit">Audit log</a></h3></div><div class="card"><h3><a href="/admin/users">Staff roles</a></h3></div>` : ''}
    </div>`).toString());
}));

// ---- Sources --------------------------------------------------------------------------------------
adminRouter.get('/admin/sources', staff, ah(async (req, res) => {
  const rows = await q<any>(`SELECT s.*, o.name AS org_name, (SELECT count(*)::int FROM source_observations so WHERE so.source_id=s.id AND so.fetch_status IN ('ok','unchanged') AND so.observed_at > now() - interval '30 days') AS ok30,
    (SELECT count(*)::int FROM source_observations so WHERE so.source_id=s.id AND so.fetch_status NOT IN ('ok','unchanged') AND so.observed_at > now() - interval '30 days') AS err30
    FROM sources s LEFT JOIN organizations o ON o.id=s.organization_id ORDER BY s.status='error' DESC, s.name`);
  res.send(page(req, 'Sources', html`<p><a href="/admin">← Admin</a></p><h1>Sources</h1>
    <p>Sources are where FundScout looks for information. Automated connectors only read public pages and feeds, respect robots.txt, and send everything to review before publishing.</p>
    <p><a class="btn" href="/admin/sources/new">Add a source</a></p>
    ${rows.length ? html`<table><thead><tr><th>Source</th><th>Type</th><th>Status</th><th>Last success</th><th>30-day checks</th><th>Last error</th></tr></thead><tbody>
      ${rows.map((s) => html`<tr><td><a href="/admin/sources/${s.id}">${s.name}</a>${s.is_demo ? html` <span class="tag demo">DEMO</span>` : ''}<br><span class="muted">${s.org_name ?? ''}</span></td><td>${s.connector_type}</td><td>${s.status}${s.consecutive_failures ? ` (${s.consecutive_failures} fails)` : ''}</td>
        <td>${s.last_success_at ? new Date(s.last_success_at).toISOString().slice(0, 16).replace('T', ' ') : 'Never'}</td><td>${s.ok30} ok / ${s.err30} failed</td><td>${s.last_error ?? ''}</td></tr>`)}
    </tbody></table>` : empty('No sources yet', 'Add the first source. The initial Indian source list is still to be provided.')}`).toString());
}));

async function sourceForm(req: any, s: any) {
  const orgs = await q<any>(`SELECT id, name FROM organizations ORDER BY name`);
  return html`<form method="post" action="/admin/sources${s.id ? `/${s.id}` : ''}" class="card">${csrfField(req)}
    ${field('Name', 'name', s.name, { required: true })}
    ${field('URL', 'url', s.url, { type: 'url', required: true, help: 'Official page, feed or API endpoint. Public only.' })}
    ${select('Organisation', 'organization_id', s.organization_id, [['', 'None'], ...orgs.map((o) => [o.id, o.name] as [string, string])])}
    ${select('Connector', 'connector_type', s.connector_type ?? 'manual', [['manual', 'Manual — curators check by hand'], ['http_page', 'Web page monitor (detects changes)'], ['rss', 'RSS / Atom feed']])}
    ${field('Check every N hours', 'cadence_hours', s.cadence_hours ?? 24, { type: 'number' })}
    ${field('Mark records stale after N days without a check', 'freshness_days', s.freshness_days ?? 14, { type: 'number' })}
    ${field('Start marker (optional)', 'start_marker', s.config?.start_marker, { help: 'Only monitor text after this phrase, to ignore unrelated page changes.' })}
    ${field('End marker (optional)', 'end_marker', s.config?.end_marker)}
    ${textarea('Access and policy notes', 'access_notes', s.access_notes, 'Terms of use, robots.txt status, rate limits, official API availability, who approved this method.')}
    ${select('Status', 'status', s.status ?? 'draft', [['draft', 'Draft'], ['active', 'Active'], ['paused', 'Paused']])}
    <button>Save source</button></form>`;
}

adminRouter.get('/admin/sources/new', staff, ah(async (req, res) => {
  res.send(page(req, 'Add source', html`<p><a href="/admin/sources">← Sources</a></p><h1>Add a source</h1>${await sourceForm(req, {})}`).toString());
}));

async function saveSource(req: any, id?: string) {
  const b = req.body;
  const url = safeUrl(b.url);
  if (!str(b.name, 300) || !url) throw new HttpError(400, 'Name and a valid public http(s) URL are required.');
  const vals = [str(b.name, 300), url, uuidOk(b.organization_id ?? '') ? b.organization_id : null, ['manual', 'http_page', 'rss'].includes(b.connector_type) ? b.connector_type : 'manual',
    Math.max(1, num(b.cadence_hours) ?? 24), Math.max(1, num(b.freshness_days) ?? 14), str(b.access_notes, 5000), ['draft', 'active', 'paused'].includes(b.status) ? b.status : 'draft',
    { start_marker: str(b.start_marker, 200), end_marker: str(b.end_marker, 200) }];
  if (id) {
    await q(`UPDATE sources SET name=$2, url=$3, organization_id=$4, connector_type=$5, cadence_hours=$6, freshness_days=$7, access_notes=$8, status=$9, config=$10, consecutive_failures=CASE WHEN $9='active' THEN 0 ELSE consecutive_failures END WHERE id=$1`, [id, ...vals]);
    return id;
  }
  return (await one<any>(`INSERT INTO sources (name, url, organization_id, connector_type, cadence_hours, freshness_days, access_notes, status, config, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, [...vals, req.user.id])).id;
}

adminRouter.post('/admin/sources', staff, ah(async (req, res) => {
  const id = await saveSource(req);
  await audit({ actor: req.user!.id, action: 'source.create', objectType: 'source', objectId: id, ip: req.ip });
  res.redirect(`/admin/sources/${id}`);
}));

adminRouter.get('/admin/sources/:id', staff, ah(async (req, res) => {
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const s = await one<any>(`SELECT * FROM sources WHERE id=$1`, [P(req).id]);
  if (!s) throw new HttpError(404, 'Not found');
  const obs = await q<any>(`SELECT * FROM source_observations WHERE source_id=$1 ORDER BY observed_at DESC LIMIT 30`, [s.id]);
  const linked = await q<any>(`SELECT o.id, o.name FROM opportunity_sources os JOIN opportunities o ON o.id=os.opportunity_id WHERE os.source_id=$1`, [s.id]);
  res.send(page(req, s.name, html`<p><a href="/admin/sources">← Sources</a></p><h1>${s.name} ${demoBadge(s.is_demo)}</h1>
    <p>${extLink(s.url)} · ${s.connector_type} · status <strong>${s.status}</strong></p>
    ${s.last_error ? html`<div class="callout warn">Last error: ${s.last_error}</div>` : ''}
    <div class="row"><form method="post" action="/admin/sources/${s.id}/run">${csrfField(req)}<button>Check now</button></form>
      <form method="post" action="/admin/sources/${s.id}/status">${csrfField(req)}<input type="hidden" name="status" value="${s.status === 'paused' ? 'active' : 'paused'}"><button class="secondary">${s.status === 'paused' ? 'Resume' : 'Pause'}</button></form></div>
    <h2>Linked opportunity records</h2>${linked.length ? html`<ul>${linked.map((o) => html`<li><a href="/admin/opportunities/${o.id}">${o.name}</a></li>`)}</ul>` : html`<p class="muted">None.</p>`}
    <h2>Recent checks</h2>${obs.length ? html`<table><thead><tr><th>When (UTC)</th><th>Result</th><th>HTTP</th><th>Changed</th><th>Detail</th></tr></thead><tbody>${obs.map((o) => html`<tr><td>${new Date(o.observed_at).toISOString().slice(0, 16).replace('T', ' ')}</td><td>${o.fetch_status}</td><td>${o.http_status ?? ''}</td><td>${o.changed ? 'Yes' : ''}</td><td>${o.error ?? (o.content_hash ? o.content_hash.slice(0, 12) : '')}</td></tr>`)}</tbody></table>` : html`<p class="muted">Never checked.</p>`}
    <h2>Configure</h2>${await sourceForm(req, s)}`).toString());
}));

adminRouter.post('/admin/sources/:id', staff, ah(async (req, res) => {
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  await saveSource(req, P(req).id);
  await audit({ actor: req.user!.id, action: 'source.update', objectType: 'source', objectId: P(req).id, ip: req.ip });
  flash(req, 'success', 'Source saved.');
  res.redirect(`/admin/sources/${P(req).id}`);
}));

adminRouter.post('/admin/sources/:id/status', staff, ah(async (req, res) => {
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const st = req.body.status === 'active' ? 'active' : 'paused';
  await q(`UPDATE sources SET status=$2, consecutive_failures=0 WHERE id=$1`, [P(req).id, st]);
  await audit({ actor: req.user!.id, action: `source.${st}`, objectType: 'source', objectId: P(req).id, ip: req.ip });
  res.redirect(`/admin/sources/${P(req).id}`);
}));

adminRouter.post('/admin/sources/:id/run', staff, ah(async (req, res) => {
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const r = await runSource(P(req).id);
  await audit({ actor: req.user!.id, action: 'source.run', objectType: 'source', objectId: P(req).id, meta: { result: r.fetchStatus }, ip: req.ip });
  flash(req, r.fetchStatus === 'error' || r.fetchStatus === 'blocked' ? 'error' : 'info', `Check result: ${r.fetchStatus}. ${r.message}`);
  res.redirect(`/admin/sources/${P(req).id}`);
}));

// ---- Review queue ------------------------------------------------------------------------------------
adminRouter.get('/admin/review', staff, ah(async (req, res) => {
  const rows = await q<any>(`SELECT r.*, o.name AS opp_name, s.name AS src_name FROM review_items r LEFT JOIN opportunities o ON o.id=r.opportunity_id LEFT JOIN sources s ON s.id=r.source_id WHERE r.state='open' ORDER BY r.created_at DESC LIMIT 200`);
  const nr = await q<any>(`SELECT id, name, confidence FROM opportunities WHERE review_state='needs_review' AND owner_workspace_id IS NULL ORDER BY updated_at DESC LIMIT 100`);
  res.send(page(req, 'Review queue', html`<p><a href="/admin">← Admin</a></p><h1>Review queue</h1>
    <h2>Records waiting for approval (${nr.length})</h2>${nr.length ? html`<ul>${nr.map((o) => html`<li><a href="/admin/opportunities/${o.id}">${o.name}</a> — confidence ${o.confidence}</li>`)}</ul>` : html`<p class="muted">None.</p>`}
    <h2>Items (${rows.length})</h2>
    ${rows.length ? rows.map((r) => html`<div class="card"><h3>${r.kind.replace(/_/g, ' ')}${r.opp_name ? html`: <a href="/admin/opportunities/${r.opportunity_id}">${r.opp_name}</a>` : ''}${r.src_name ? html` — source <a href="/admin/sources/${r.source_id}">${r.src_name}</a>` : ''}</h3>
      ${r.details.note ? html`<p>${r.details.note}</p>` : ''}${r.details.error ? html`<p>Error: ${r.details.error}</p>` : ''}
      ${r.details.url ? html`<p>${extLink(r.details.url)}${r.details.title ? ` — ${r.details.title}` : ''}</p>` : ''}
      ${r.details.changes ? html`<ul>${Object.entries(r.details.changes).map(([k, v]: any) => html`<li>${k}: ${JSON.stringify(v.from)} → ${JSON.stringify(v.to)}</li>`)}</ul>` : ''}
      ${r.details.proposals?.length ? html`<details><summary>Suggested fields (${r.details.proposals.length})</summary><ul>${r.details.proposals.map((p: any) => html`<li>${p.label}: ${p.value} <span class="muted">“${p.excerpt}”</span></li>`)}</ul></details>` : ''}
      <div class="row">${r.source_id && ['new_extraction', 'source_changed'].includes(r.kind) ? html`<a class="btn secondary" href="/admin/opportunities/new?from_review=${r.id}">Create record from this</a>` : ''}
        <form method="post" action="/admin/review/${r.id}">${csrfField(req)}<input type="hidden" name="state" value="resolved"><button>Mark resolved</button></form>
        <form method="post" action="/admin/review/${r.id}">${csrfField(req)}<input type="hidden" name="state" value="dismissed"><button class="secondary">Dismiss</button></form></div></div>`)
      : empty('Queue is clear', 'Nothing needs review right now.')}`).toString());
}));

adminRouter.post('/admin/review/:id', staff, ah(async (req, res) => {
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const st = req.body.state === 'dismissed' ? 'dismissed' : 'resolved';
  await q(`UPDATE review_items SET state=$2, resolved_by=$3, resolved_at=now() WHERE id=$1`, [P(req).id, st, req.user!.id]);
  await audit({ actor: req.user!.id, action: `review.${st}`, objectType: 'review_item', objectId: P(req).id, ip: req.ip });
  res.redirect('/admin/review');
}));

// ---- Organisations ------------------------------------------------------------------------------------
adminRouter.get('/admin/organizations', staff, ah(async (req, res) => {
  const rows = await q<any>(`SELECT * FROM organizations WHERE id NOT IN (SELECT organization_id FROM opportunities WHERE owner_workspace_id IS NOT NULL AND organization_id IS NOT NULL) ORDER BY name`);
  res.send(page(req, 'Organisations', html`<p><a href="/admin">← Admin</a></p><h1>Organisations</h1>
    <p class="help">An organisation that supports startups is not the same as an opportunity that is open now. Record organisations here and create opportunity records only for actionable calls or confirmed rolling routes.</p>
    <table><thead><tr><th>Name</th><th>Category</th><th>Rolling pitches</th><th>Verification</th><th>Last checked</th></tr></thead><tbody>
    ${rows.map((o) => html`<tr><td><a href="/admin/organizations/${o.id}">${o.name}</a> ${demoBadge(o.is_demo)}</td><td>${o.category}</td><td>${o.accepts_rolling_pitches}</td><td>${o.verification}</td><td>${o.last_checked_at ? new Date(o.last_checked_at).toISOString().slice(0, 10) : 'Never'}</td></tr>`)}
    </tbody></table>
    <h2>Add organisation</h2>${orgForm(req, {})}`).toString());
}));

function orgForm(req: any, o: any) {
  return html`<form method="post" action="/admin/organizations${o.id ? `/${o.id}` : ''}" class="card">${csrfField(req)}
    ${field('Name', 'name', o.name, { required: true })}${select('Category', 'category', o.category, ORG_CATS)}
    ${field('Official website', 'website', o.website, { type: 'url' })}${textarea('Description (only what sources say)', 'description', o.description)}
    ${field('Geographies', 'geographies', (o.geographies ?? []).join(', '))}${field('Sectors', 'sectors', (o.sectors ?? []).join(', '))}
    ${field('Support types', 'support_types', (o.support_types ?? []).join(', '))}${field('Stages', 'stages', (o.stages ?? []).join(', '))}
    ${select('Accepts pitches on a rolling basis?', 'accepts_rolling_pitches', o.accepts_rolling_pitches ?? 'unknown', [['unknown', 'Unknown'], ['confirmed', 'Confirmed by the organisation (cite evidence)'], ['not_stated', 'Not stated']])}
    ${field('Official submission/contact route URL', 'submission_route', o.submission_route, { type: 'url' })}
    ${textarea('Evidence URLs (one per line)', 'evidence_urls', (o.evidence_urls ?? []).join('\n'))}
    ${select('Verification', 'verification', o.verification ?? 'unconfirmed', Object.entries(LABELS.verification))}
    <label><input type="checkbox" name="checked_now" value="1"> I checked the evidence today (updates last-checked date)</label>
    <p><button>Save organisation</button></p></form>`;
}

async function saveOrg(req: any, id?: string) {
  const b = req.body;
  if (!str(b.name, 300)) throw new HttpError(400, 'Name is required.');
  const ev = String(b.evidence_urls ?? '').split(/\s+/).map((u) => safeUrl(u)).filter(Boolean);
  const rolling = ['confirmed', 'not_stated', 'unknown'].includes(b.accepts_rolling_pitches) ? b.accepts_rolling_pitches : 'unknown';
  if (rolling === 'confirmed' && !ev.length) throw new HttpError(400, 'Rolling pitches can only be marked confirmed with an evidence URL.');
  const vals = [str(b.name, 300), ORG_CATS.some(([k]) => k === b.category) ? b.category : 'other', safeUrl(b.website), str(b.description), list(b.geographies).map((g) => g.toUpperCase()), list(b.sectors), list(b.support_types), list(b.stages),
    rolling, safeUrl(b.submission_route), ev, b.verification in LABELS.verification ? b.verification : 'unconfirmed', b.checked_now === '1'];
  if (id) { await q(`UPDATE organizations SET name=$2, category=$3, website=$4, description=$5, geographies=$6, sectors=$7, support_types=$8, stages=$9, accepts_rolling_pitches=$10, submission_route=$11, evidence_urls=$12, verification=$13, last_checked_at=CASE WHEN $14 THEN now() ELSE last_checked_at END WHERE id=$1`, [id, ...vals]); return id; }
  return (await one<any>(`INSERT INTO organizations (name, category, website, description, geographies, sectors, support_types, stages, accepts_rolling_pitches, submission_route, evidence_urls, verification, last_checked_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,CASE WHEN $13 THEN now() END) RETURNING id`, vals)).id;
}

adminRouter.post('/admin/organizations', staff, ah(async (req, res) => {
  const id = await saveOrg(req);
  await audit({ actor: req.user!.id, action: 'organization.create', objectType: 'organization', objectId: id, ip: req.ip });
  res.redirect(`/admin/organizations/${id}`);
}));
adminRouter.get('/admin/organizations/:id', staff, ah(async (req, res) => {
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const o = await one<any>(`SELECT * FROM organizations WHERE id=$1`, [P(req).id]);
  if (!o) throw new HttpError(404, 'Not found');
  const opps = await q<any>(`SELECT id, name, lead_type FROM opportunities WHERE organization_id=$1 AND owner_workspace_id IS NULL`, [o.id]);
  res.send(page(req, o.name, html`<p><a href="/admin/organizations">← Organisations</a></p><h1>${o.name} ${demoBadge(o.is_demo)}</h1>
    <h2>Records</h2>${opps.length ? html`<ul>${opps.map((x) => html`<li><a href="/admin/opportunities/${x.id}">${x.name}</a> ${leadBadge(x.lead_type)}</li>`)}</ul>` : html`<p class="muted">None.</p>`}
    <p><a class="btn secondary" href="/admin/opportunities/new?org=${o.id}">Add a record for this organisation</a></p>${orgForm(req, o)}`).toString());
}));
adminRouter.post('/admin/organizations/:id', staff, ah(async (req, res) => {
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  await saveOrg(req, P(req).id);
  await audit({ actor: req.user!.id, action: 'organization.update', objectType: 'organization', objectId: P(req).id, ip: req.ip });
  flash(req, 'success', 'Saved.');
  res.redirect(`/admin/organizations/${P(req).id}`);
}));

// ---- Opportunity records ------------------------------------------------------------------------------------
adminRouter.get('/admin/opportunities', staff, ah(async (req, res) => {
  const st = str(req.query.state, 20);
  const rows = await q<any>(`SELECT o.*, org.name AS org_name FROM opportunities o LEFT JOIN organizations org ON org.id=o.organization_id WHERE o.owner_workspace_id IS NULL ${st ? `AND (o.review_state=$1 OR o.status=$1)` : ''} ORDER BY o.updated_at DESC LIMIT 300`, st ? [st] : []);
  res.send(page(req, 'Opportunity records', html`<p><a href="/admin">← Admin</a></p><h1>Opportunity records</h1>
    <p class="row"><a class="btn" href="/admin/opportunities/new">Add record</a> Filter: <a href="?">All</a> <a href="?state=needs_review">Needs review</a> <a href="?state=published">Published</a> <a href="?state=stale">Stale</a></p>
    <table><thead><tr><th>Name</th><th>Type</th><th>Review</th><th>Status</th><th>Verification</th><th>Last checked</th></tr></thead><tbody>
    ${rows.map((o) => html`<tr><td><a href="/admin/opportunities/${o.id}">${o.name}</a> ${demoBadge(o.is_demo)}<br><span class="muted">${o.org_name ?? ''}</span></td><td>${leadBadge(o.lead_type)}</td><td>${o.review_state}</td><td>${o.status}</td><td>${o.verification}</td><td>${freshLine(o.last_checked_at, o.freshness_days ?? 14)}</td></tr>`)}
    </tbody></table>`).toString());
}));

const OPP_FIELDS = ['name', 'organization_id', 'lead_type', 'category', 'summary', 'instrument', 'geographies', 'is_international', 'sectors', 'stages', 'entity_types', 'themes', 'amount_min', 'amount_max', 'currency', 'amount_text', 'terms_text',
  'application_url', 'application_steps', 'required_documents', 'deck_requirements', 'open_date', 'deadline_at', 'deadline_timezone', 'deadline_basis', 'status', 'historical_startup', 'historical_description', 'historical_date', 'freshness_days', 'confidence', 'verification'];
const CRITICAL = ['deadline_at', 'deadline_basis', 'amount_min', 'amount_max', 'status', 'lead_type'];

async function oppForm(req: any, o: any, crit: any[], sources: any[]) {
  const orgs = await q<any>(`SELECT id, name FROM organizations ORDER BY name`);
  const dl = o.deadline_at ? new Date(new Date(o.deadline_at).getTime() + 5.5 * 3600_000).toISOString().slice(0, 16) : '';
  const critRows = [...crit, {}, {}];
  const reqRows = [...(o.deck_requirements ?? []), {}, {}];
  return html`<form method="post" action="/admin/opportunities${o.id ? `/${o.id}` : ''}" class="card">${csrfField(req)}
    <div class="callout warn">Record only what the source states. Leave unknown fields empty. Do not estimate amounts, stages, deadlines or terms. Past funding does not make something open.</div>
    ${field('Name', 'name', o.name, { required: true })}
    ${select('Organisation', 'organization_id', o.organization_id, [['', 'None'], ...orgs.map((x) => [x.id, x.name] as [string, string])])}
    ${select('Lead type', 'lead_type', o.lead_type ?? 'availability_unknown', Object.entries(LABELS.lead_type), 'Only use “Rolling applications confirmed” when the organisation explicitly says so, with evidence.')}
    ${select('Funding type', 'category', o.category ?? 'other', Object.entries(FUNDING_TYPES))}
    ${textarea('Summary', 'summary', o.summary)}${field('Instrument', 'instrument', o.instrument)}
    ${field('Geographies (codes, comma-separated)', 'geographies', (o.geographies ?? []).join(', '), { help: 'IN, IN-KA, GLOBAL, US, ...' })}
    <label><input type="checkbox" name="is_international" value="1" ${o.is_international ? html`checked` : ''}> International programme (outside India) that Indian startups may access</label>
    ${field('Sectors', 'sectors', (o.sectors ?? []).join(', '), { help: 'Use the same codes as profiles: agritech, fintech, ... or "any" when the source says all sectors.' })}
    ${field('Stages', 'stages', (o.stages ?? []).join(', '), { help: 'idea, pre_seed, seed, series_a, series_b, later' })}
    ${field('Entity types', 'entity_types', (o.entity_types ?? []).join(', '))}${field('Themes', 'themes', (o.themes ?? []).join(', '))}
    ${field('Amount min', 'amount_min', o.amount_min, { type: 'number' })}${field('Amount max', 'amount_max', o.amount_max, { type: 'number' })}${field('Currency', 'currency', o.currency)}
    ${field('Amount wording from source', 'amount_text', o.amount_text)}${textarea('Disclosed terms / match funding / conditions', 'terms_text', o.terms_text)}
    ${field('Application URL', 'application_url', o.application_url, { type: 'url' })}${textarea('Application steps', 'application_steps', o.application_steps)}
    ${textarea('Required documents (one per line)', 'required_documents', (o.required_documents ?? []).join('\n'))}
    ${field('Open date', 'open_date', o.open_date, { type: 'date' })}
    ${field('Deadline (IST unless timezone set)', 'deadline_at', dl, { type: 'datetime-local' })}${field('Deadline timezone (IANA)', 'deadline_timezone', o.deadline_timezone ?? 'Asia/Kolkata')}
    ${select('Deadline basis', 'deadline_basis', o.deadline_basis ?? 'unknown', [['confirmed', 'Confirmed'], ['source_reported', 'Source-reported'], ['inferred', 'Inferred'], ['rolling', 'Rolling'], ['unknown', 'Unknown']])}
    ${select('Status', 'status', o.status ?? 'unknown', Object.entries(LABELS.status))}
    <fieldset class="field"><legend>Historical lead details (only for historical leads)</legend>${field('Funded startup', 'historical_startup', o.historical_startup)}${textarea('Brief description', 'historical_description', o.historical_description)}${field('Approximate date', 'historical_date', o.historical_date)}</fieldset>
    ${field('Freshness window (days)', 'freshness_days', o.freshness_days, { type: 'number' })}
    ${select('Confidence', 'confidence', o.confidence ?? 'medium', [['high', 'High'], ['medium', 'Medium'], ['low', 'Low']])}
    ${select('Verification', 'verification', o.verification ?? 'unconfirmed', Object.entries(LABELS.verification))}
    <h3>Eligibility criteria</h3><p class="help">One rule per row. Keys: revenue_annual, team_size, company_age_years, country_of_incorporation, entity_type, stage, sector, dpiit_recognised, women_led, or custom (manual). Leave a row empty to delete it.</p>
    <table><thead><tr><th>Key</th><th>Label</th><th>Operator</th><th>Number</th><th>Text / list</th><th>Currency</th><th>Hard?</th><th>Confidence</th><th>Source wording</th><th>Evidence URL</th></tr></thead><tbody>
    ${critRows.map((c: any, i: number) => html`<tr>
      <td><input name="c_key_${i}" value="${c.key ?? ''}" aria-label="Key"></td><td><input name="c_label_${i}" value="${c.label ?? ''}" aria-label="Label"></td>
      <td><select name="c_op_${i}" aria-label="Operator">${['gte', 'lte', 'eq', 'in', 'exists', 'manual'].map((op) => html`<option ${c.operator === op ? html`selected` : ''}>${op}</option>`)}</select></td>
      <td><input name="c_num_${i}" value="${c.value_num ?? ''}" aria-label="Number"></td><td><input name="c_text_${i}" value="${c.value_list?.join(', ') ?? c.value_text ?? ''}" aria-label="Text"></td><td><input name="c_cur_${i}" value="${c.currency ?? ''}" size="4" aria-label="Currency"></td>
      <td><input type="checkbox" name="c_hard_${i}" value="1" ${c.hard !== false ? html`checked` : ''} aria-label="Hard requirement"></td>
      <td><select name="c_conf_${i}" aria-label="Confidence">${['high', 'medium', 'low'].map((x) => html`<option ${(c.confidence ?? 'medium') === x ? html`selected` : ''}>${x}</option>`)}</select></td>
      <td><input name="c_word_${i}" value="${c.source_wording ?? ''}" aria-label="Source wording"></td><td><input name="c_ev_${i}" value="${c.evidence_url ?? ''}" aria-label="Evidence URL"></td></tr>`)}
    </tbody></table>
    <h3>Published pitch deck / application requirements</h3><p class="help">Only requirements the funder publishes. Keywords are used to find matching slides.</p>
    <table><thead><tr><th>Requirement</th><th>Keywords (comma)</th><th>Quote from source</th><th>Source URL</th></tr></thead><tbody>
    ${reqRows.map((r: any, i: number) => html`<tr><td><input name="r_label_${i}" value="${r.label ?? ''}" aria-label="Requirement"></td><td><input name="r_kw_${i}" value="${(r.keywords ?? []).join(', ')}" aria-label="Keywords"></td><td><input name="r_quote_${i}" value="${r.quote ?? ''}" aria-label="Quote"></td><td><input name="r_src_${i}" value="${r.source_url ?? ''}" aria-label="Source URL"></td></tr>`)}
    </tbody></table>
    <h3>Evidence</h3>${sources.length ? html`<ul>${sources.map((s) => html`<li>${extLink(s.url)} — ${s.verification}${s.evidence_quote ? ` — “${s.evidence_quote}”` : ''}</li>`)}</ul>` : ''}
    ${field('Add evidence URL', 'ev_url', '', { type: 'url' })}${field('Quote supporting the record', 'ev_quote', '')}${select('Evidence verification', 'ev_ver', 'verified', Object.entries(LABELS.verification))}
    <label><input type="checkbox" name="checked_now" value="1" checked> I checked the source today (updates last-checked)</label>
    ${select('Review state', 'review_state', o.review_state ?? 'needs_review', [['needs_review', 'Needs review'], ['published', 'Published (visible to startups)'], ['draft', 'Draft'], ['rejected', 'Rejected']])}
    <p><button>Save record</button></p></form>`;
}

adminRouter.get('/admin/opportunities/new', staff, ah(async (req, res) => {
  const o: any = { organization_id: uuidOk(String(req.query.org ?? '')) ? req.query.org : null };
  if (uuidOk(String(req.query.from_review ?? ''))) {
    const r = await one<any>(`SELECT * FROM review_items WHERE id=$1`, [req.query.from_review]);
    const p = (f: string) => r?.details?.proposals?.find((x: any) => x.field === f)?.value;
    o.name = p('name') ?? r?.details?.title; o.application_url = r?.details?.url;
    const s = r?.source_id ? await one<any>(`SELECT organization_id FROM sources WHERE id=$1`, [r.source_id]) : null;
    o.organization_id = s?.organization_id ?? null; o.from_source = r?.source_id;
  }
  res.send(page(req, 'Add record', html`<p><a href="/admin/opportunities">← Records</a></p><h1>Add opportunity record</h1>${await oppForm(req, o, [], [])}`).toString());
}));

function readOpp(b: any) {
  const d = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const dt = typeof b.deadline_at === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(b.deadline_at) ? new Date(`${b.deadline_at}:00+05:30`).toISOString() : null;
  const reqs: any[] = [];
  for (let i = 0; i < 40; i++) { const l = str(b[`r_label_${i}`], 200); if (l) reqs.push({ id: `r${i}`, label: l, keywords: list(b[`r_kw_${i}`]).map((k) => k.toLowerCase()), explicit: true, source_url: safeUrl(b[`r_src_${i}`]), quote: str(b[`r_quote_${i}`], 500) }); }
  return {
    name: str(b.name, 300), organization_id: uuidOk(b.organization_id ?? '') ? b.organization_id : null, lead_type: b.lead_type in LABELS.lead_type ? b.lead_type : 'availability_unknown',
    category: b.category in FUNDING_TYPES ? b.category : 'other', summary: str(b.summary), instrument: str(b.instrument, 200), geographies: list(b.geographies).map((g) => g.toUpperCase()),
    is_international: b.is_international === '1', sectors: list(b.sectors).map((s) => s.toLowerCase()), stages: list(b.stages).map((s) => s.toLowerCase()), entity_types: list(b.entity_types), themes: list(b.themes).map((s) => s.toLowerCase()),
    amount_min: num(b.amount_min), amount_max: num(b.amount_max), currency: str(b.currency, 5)?.toUpperCase() ?? null, amount_text: str(b.amount_text, 500), terms_text: str(b.terms_text),
    application_url: safeUrl(b.application_url), application_steps: str(b.application_steps), required_documents: String(b.required_documents ?? '').split('\n').map((s) => s.trim()).filter(Boolean),
    deck_requirements: JSON.stringify(reqs), open_date: d(b.open_date), deadline_at: dt, deadline_timezone: dt ? str(b.deadline_timezone, 60) ?? 'Asia/Kolkata' : null,
    deadline_basis: ['confirmed', 'source_reported', 'inferred', 'rolling', 'unknown'].includes(b.deadline_basis) ? b.deadline_basis : 'unknown', status: b.status in LABELS.status ? b.status : 'unknown',
    historical_startup: str(b.historical_startup, 300), historical_description: str(b.historical_description), historical_date: str(b.historical_date, 100), freshness_days: num(b.freshness_days),
    confidence: ['high', 'medium', 'low'].includes(b.confidence) ? b.confidence : 'medium', verification: b.verification in LABELS.verification ? b.verification : 'unconfirmed',
  };
}

async function saveCriteria(c: any, oppId: string, b: any) {
  await q(`DELETE FROM opportunity_criteria WHERE opportunity_id=$1`, [oppId], c);
  for (let i = 0; i < 40; i++) {
    const key = str(b[`c_key_${i}`], 60), labelV = str(b[`c_label_${i}`], 200);
    if (!key || !labelV) continue;
    const op = ['gte', 'lte', 'eq', 'in', 'exists', 'manual'].includes(b[`c_op_${i}`]) ? b[`c_op_${i}`] : 'manual';
    const text = str(b[`c_text_${i}`], 1000);
    await q(`INSERT INTO opportunity_criteria (opportunity_id, key, label, operator, value_num, value_text, value_list, currency, hard, source_wording, evidence_url, confidence) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [oppId, key, labelV, op, num(b[`c_num_${i}`]), op === 'in' ? null : text, op === 'in' ? list(text) : null, str(b[`c_cur_${i}`], 5)?.toUpperCase() ?? null, b[`c_hard_${i}`] === '1',
       str(b[`c_word_${i}`], 2000), safeUrl(b[`c_ev_${i}`]), ['high', 'medium', 'low'].includes(b[`c_conf_${i}`]) ? b[`c_conf_${i}`] : 'medium'], c);
  }
}

adminRouter.post('/admin/opportunities', staff, ah(async (req, res) => {
  const v = readOpp(req.body);
  if (!v.name) throw new HttpError(400, 'Name is required.');
  if (v.lead_type === 'rolling_confirmed' && !safeUrl(req.body.ev_url)) throw new HttpError(400, 'Rolling applications can only be marked confirmed with an evidence URL.');
  const id = await tx(async (c) => {
    const cols = Object.keys(v);
    const o = await one<any>(`INSERT INTO opportunities (${cols.join(',')}, review_state, last_checked_at) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')}, $${cols.length + 1}, CASE WHEN $${cols.length + 2} THEN now() END) RETURNING id`,
      [...Object.values(v), ['needs_review', 'published', 'draft', 'rejected'].includes(req.body.review_state) ? req.body.review_state : 'needs_review', req.body.checked_now === '1'], c);
    await saveCriteria(c, o.id, req.body);
    const ev = safeUrl(req.body.ev_url);
    if (ev) await q(`INSERT INTO opportunity_sources (opportunity_id, url, evidence_quote, verification) VALUES ($1,$2,$3,$4)`, [o.id, ev, str(req.body.ev_quote, 1000), req.body.ev_ver in LABELS.verification ? req.body.ev_ver : 'unconfirmed'], c);
    await q(`INSERT INTO opportunity_versions (opportunity_id, version, snapshot, created_by) VALUES ($1,1,$2,$3)`, [o.id, await snapshotOpportunity(o.id, c), req.user!.id], c);
    await audit({ actor: req.user!.id, action: 'opportunity.create', objectType: 'opportunity', objectId: o.id, ip: req.ip }, c);
    return o.id;
  });
  res.redirect(`/admin/opportunities/${id}`);
}));

adminRouter.get('/admin/opportunities/:id', staff, ah(async (req, res) => {
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const o = await one<any>(`SELECT * FROM opportunities WHERE id=$1 AND owner_workspace_id IS NULL`, [P(req).id]);
  if (!o) throw new HttpError(404, 'Not found');
  const crit = await q<any>(`SELECT * FROM opportunity_criteria WHERE opportunity_id=$1`, [o.id]);
  const sources = await q<any>(`SELECT * FROM opportunity_sources WHERE opportunity_id=$1`, [o.id]);
  const vers = await q<any>(`SELECT v.version, v.changed_fields, v.created_at, u.display_name FROM opportunity_versions v LEFT JOIN users u ON u.id=v.created_by WHERE opportunity_id=$1 ORDER BY version DESC`, [o.id]);
  res.send(page(req, o.name, html`<p><a href="/admin/opportunities">← Records</a></p><h1>${o.name} ${demoBadge(o.is_demo)}</h1>
    <p>${leadBadge(o.lead_type)} Review: <strong>${o.review_state}</strong> · ${amountRange(o.amount_min, o.amount_max, o.currency, o.amount_text)}</p>
    <details><summary>Version history (${vers.length})</summary><ul>${vers.map((v) => html`<li>v${v.version} ${new Date(v.created_at).toISOString().slice(0, 16)} by ${v.display_name ?? 'system'}: ${v.changed_fields.join(', ') || 'created'}</li>`)}</ul></details>
    ${await oppForm(req, o, crit, sources)}
    <form method="post" action="/admin/opportunities/${o.id}/duplicate" class="card">${csrfField(req)}<h3 style="margin-top:0">Mark as duplicate</h3>${field('ID of the record to keep', 'keep', '')}<button class="secondary">Mark duplicate (provenance is moved)</button></form>`).toString());
}));

adminRouter.post('/admin/opportunities/:id', staff, ah(async (req, res) => {
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const before = await one<any>(`SELECT * FROM opportunities WHERE id=$1 AND owner_workspace_id IS NULL`, [P(req).id]);
  if (!before) throw new HttpError(404, 'Not found');
  const v: any = readOpp(req.body);
  if (!v.name) throw new HttpError(400, 'Name is required.');
  const norm = (x: any) => (x instanceof Date ? x.toISOString() : typeof x === 'object' && x !== null ? JSON.stringify(x) : x ?? null);
  const changed = OPP_FIELDS.filter((f) => f !== 'deck_requirements' ? JSON.stringify(norm(before[f])) !== JSON.stringify(norm(f === 'deadline_at' && v[f] ? new Date(v[f]) : v[f])) : JSON.stringify(before[f]) !== v[f]);
  const critical = changed.filter((f) => CRITICAL.includes(f));
  await tx(async (c) => {
    const cols = Object.keys(v);
    const reviewState = ['needs_review', 'published', 'draft', 'rejected'].includes(req.body.review_state) ? req.body.review_state : before.review_state;
    await q(`UPDATE opportunities SET ${cols.map((k, i) => `${k}=$${i + 2}`).join(', ')}, review_state=$${cols.length + 2}, last_checked_at=CASE WHEN $${cols.length + 3} THEN now() ELSE last_checked_at END,
      version=version + CASE WHEN $${cols.length + 4} THEN 1 ELSE 0 END, updated_at=now() WHERE id=$1`, [before.id, ...Object.values(v), reviewState, req.body.checked_now === '1', changed.length > 0], c);
    await saveCriteria(c, before.id, req.body);
    const ev = safeUrl(req.body.ev_url);
    if (ev) await q(`INSERT INTO opportunity_sources (opportunity_id, url, evidence_quote, verification) VALUES ($1,$2,$3,$4)`, [before.id, ev, str(req.body.ev_quote, 1000), req.body.ev_ver in LABELS.verification ? req.body.ev_ver : 'unconfirmed'], c);
    if (changed.length) {
      await q(`INSERT INTO opportunity_versions (opportunity_id, version, snapshot, changed_fields, created_by) VALUES ($1,$2,$3,$4,$5)`, [before.id, before.version + 1, await snapshotOpportunity(before.id, c), changed, req.user!.id], c);
      if (critical.length && before.review_state === 'published') {
        const changes = Object.fromEntries(critical.map((f) => [f, { from: before[f], to: v[f] }]));
        await q(`INSERT INTO review_items (kind, opportunity_id, details, state, resolved_by, resolved_at) VALUES ('critical_change',$1,$2,'resolved',$3,now())`, [before.id, { changes, note: 'Critical change made by curator (logged).' }, req.user!.id], c);
        const ws = await q<any>(`SELECT workspace_id FROM saved_items WHERE opportunity_id=$1 AND state='saved'`, [before.id], c);
        for (const w of ws) await notify(w.workspace_id, 'saved_change', `Changed (${critical.join(', ').replace(/_/g, ' ')}): ${v.name}`, `/w/${w.workspace_id}/opportunities/${before.id}`, `crit:${before.id}:${before.version + 1}`, c);
      }
    }
    await audit({ actor: req.user!.id, action: 'opportunity.update', objectType: 'opportunity', objectId: before.id, meta: { changed, review_state: reviewState }, ip: req.ip }, c);
  });
  flash(req, 'success', changed.length ? `Saved. Changed: ${changed.join(', ')}.` : 'Saved (no field changes).');
  res.redirect(`/admin/opportunities/${before.id}`);
}));

adminRouter.post('/admin/opportunities/:id/duplicate', staff, ah(async (req, res) => {
  const keep = String(req.body.keep ?? '').trim();
  if (!uuidOk(P(req).id) || !uuidOk(keep) || keep === P(req).id) throw new HttpError(400, 'Enter a different, valid record ID.');
  await tx(async (c) => {
    await q(`UPDATE opportunity_sources SET opportunity_id=$2 WHERE opportunity_id=$1`, [P(req).id, keep], c); // keep all provenance on the surviving record
    await q(`UPDATE opportunities SET duplicate_of=$2, updated_at=now() WHERE id=$1`, [P(req).id, keep], c);
    await q(`UPDATE review_items SET state='resolved', resolved_by=$2, resolved_at=now() WHERE opportunity_id=$1 AND kind='duplicate' AND state='open'`, [P(req).id, req.user!.id], c);
    await audit({ actor: req.user!.id, action: 'opportunity.mark_duplicate', objectType: 'opportunity', objectId: P(req).id, meta: { keep }, ip: req.ip }, c);
  });
  flash(req, 'success', 'Marked as duplicate; evidence moved to the kept record.');
  res.redirect(`/admin/opportunities/${keep}`);
}));

adminRouter.get('/admin/duplicates', staff, ah(async (req, res) => {
  const rows = await q<any>(`SELECT a.id AS a_id, a.name AS a_name, b.id AS b_id, b.name AS b_name FROM opportunities a JOIN opportunities b ON a.id < b.id
    AND a.owner_workspace_id IS NULL AND b.owner_workspace_id IS NULL AND a.duplicate_of IS NULL AND b.duplicate_of IS NULL
    AND (lower(regexp_replace(a.name,'[^a-zA-Z0-9]','','g')) = lower(regexp_replace(b.name,'[^a-zA-Z0-9]','','g')) OR (a.application_url IS NOT NULL AND a.application_url = b.application_url)) LIMIT 100`);
  res.send(page(req, 'Possible duplicates', html`<p><a href="/admin">← Admin</a></p><h1>Possible duplicates</h1>
    ${rows.length ? html`<ul>${rows.map((r) => html`<li><a href="/admin/opportunities/${r.a_id}">${r.a_name}</a> ↔ <a href="/admin/opportunities/${r.b_id}">${r.b_name}</a> <code>${r.b_id}</code></li>`)}</ul>` : empty('No likely duplicates', 'Records with the same name or application link appear here.')}`).toString());
}));

// ---- Platform admin only ------------------------------------------------------------------------------------
adminRouter.get('/admin/audit', adminOnly, ah(async (req, res) => {
  const rows = await q<any>(`SELECT a.*, u.email FROM audit_events a LEFT JOIN users u ON u.id=a.actor_user_id ORDER BY a.id DESC LIMIT 300`);
  await audit({ actor: req.user!.id, action: 'audit.view', ip: req.ip });
  res.send(page(req, 'Audit log', html`<p><a href="/admin">← Admin</a></p><h1>Audit log</h1><p class="help">Append-only. Entries contain identifiers, never document contents or financial values.</p>
    <table><thead><tr><th>When (UTC)</th><th>Actor</th><th>Action</th><th>Workspace</th><th>Object</th><th>Meta</th></tr></thead><tbody>
    ${rows.map((r) => html`<tr><td>${new Date(r.created_at).toISOString().slice(0, 19).replace('T', ' ')}</td><td>${r.email ?? '—'}</td><td>${r.action}</td><td><code>${r.workspace_id?.slice(0, 8) ?? ''}</code></td><td>${r.object_type ?? ''} <code>${r.object_id?.slice(0, 12) ?? ''}</code></td><td><code>${JSON.stringify(r.metadata)}</code></td></tr>`)}
    </tbody></table>`).toString());
}));

adminRouter.get('/admin/users', adminOnly, ah(async (req, res) => {
  const staffRows = await q<any>(`SELECT id, email, display_name, platform_role, mfa_enabled FROM users WHERE platform_role <> 'user' ORDER BY email`);
  res.send(page(req, 'Staff roles', html`<p><a href="/admin">← Admin</a></p><h1>Staff roles</h1>
    <table><thead><tr><th>User</th><th>Role</th><th>MFA</th></tr></thead><tbody>${staffRows.map((u) => html`<tr><td>${u.display_name} (${u.email})</td><td>${u.platform_role}</td><td>${u.mfa_enabled ? 'On' : 'Off'}</td></tr>`)}</tbody></table>
    <form method="post" action="/admin/users" class="card">${csrfField(req)}${field('Account email', 'email', '', { type: 'email', required: true })}
      ${select('Role', 'role', 'curator', [['user', 'Regular user (remove staff role)'], ['curator', 'Source curator'], ['platform_admin', 'Platform administrator']])}<button>Set role</button></form>`).toString());
}));

adminRouter.post('/admin/users', adminOnly, ah(async (req, res) => {
  const role = ['user', 'curator', 'platform_admin'].includes(req.body.role) ? req.body.role : 'user';
  const u = await one<any>(`UPDATE users SET platform_role=$2 WHERE email=$1 RETURNING id`, [str(req.body.email, 200)?.toLowerCase(), role]);
  if (!u) { flash(req, 'error', 'No such account.'); return res.redirect('/admin/users'); }
  await audit({ actor: req.user!.id, action: 'user.role_set', objectType: 'user', objectId: u.id, meta: { role }, ip: req.ip });
  flash(req, 'success', 'Role updated. They must set up two-step verification before using staff tools.');
  res.redirect('/admin/users');
}));
