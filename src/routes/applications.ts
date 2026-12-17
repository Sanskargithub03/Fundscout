import { Router } from 'express';
import { q, one, tx } from '../db.js';
import { ah, flash, str, HttpError, uuidOk, P } from '../lib/http.js';
import { html } from '../lib/html.js';
import { page, csrfField, field, select, textarea, empty, deadlineLine, leadBadge, freshLine } from '../views/layout.js';
import { requireLogin, workspaceAccess, can } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { getVisibleOpportunity, snapshotOpportunity } from '../domain/repo.js';
import { LABELS, label } from '../domain/format.js';
import { signDownload } from '../lib/crypto.js';

export const appRouter = Router();
const W = (min: 'viewer' | 'fundraiser' | 'owner') => [requireLogin, workspaceAccess(min)];
const STATUSES = Object.keys(LABELS.app_status);

appRouter.get('/w/:ws/applications', ...W('viewer'), ah(async (req, res) => {
  const ws = req.ws!;
  const showArchived = req.query.archived === '1';
  const rows = await q<any>(`SELECT a.*, (SELECT count(*)::int FROM submission_snapshots s WHERE s.application_id=a.id) AS snaps FROM applications a WHERE workspace_id=$1 ${showArchived ? '' : `AND status <> 'archived'`} ORDER BY updated_at DESC`, [ws.id]);
  res.send(page(req, 'Track applications', html`<h1>Track applications</h1>
    <p>Record where you are with each application and keep the exact files you submitted. FundScout records what you tell it; it cannot confirm a funder received anything.</p>
    ${rows.length ? html`<table><thead><tr><th>Application</th><th>Status</th><th>Applied</th><th>Deadline</th><th>Submitted</th><th>Follow up</th><th>Snapshots</th></tr></thead><tbody>
      ${rows.map((a) => html`<tr><td><a href="/w/${ws.id}/applications/${a.id}">${a.title}</a></td><td>${label('app_status', a.status)}</td><td>${a.applied_year ?? '—'}</td><td>${a.deadline_at ? new Date(a.deadline_at).toISOString().slice(0, 10) : '—'}</td>
        <td>${a.submitted_at ? new Date(a.submitted_at).toISOString().slice(0, 10) : '—'}</td><td>${a.follow_up_at ?? '—'}</td><td>${a.snaps}</td></tr>`)}
    </tbody></table>` : empty('No applications yet', html`Open an opportunity and choose “Track an application” or “Already applied”, or add one below.`)}
    <p><a href="?archived=${showArchived ? '0' : '1'}">${showArchived ? 'Hide' : 'Show'} archived</a></p>
    ${can(ws, 'fundraiser') ? html`<form method="post" action="/w/${ws.id}/applications" class="card">${csrfField(req)}<h2 style="margin-top:0">Track something not in FundScout</h2>
      ${field('Name of the programme or investor', 'title', '', { required: true })}<button>Add</button></form>` : ''}`).toString());
}));

appRouter.post('/w/:ws/applications', ...W('fundraiser'), ah(async (req, res) => {
  const ws = req.ws!;
  let snapshot: any = { note: 'Added manually; no FundScout opportunity record.' }, title = str(req.body.title, 200), oppId: string | null = null, version: number | null = null, deadline = null;
  if (req.body.opportunity_id) {
    if (!uuidOk(req.body.opportunity_id)) throw new HttpError(400, 'Bad request');
    const o = await getVisibleOpportunity(ws.id, req.body.opportunity_id);
    if (!o) throw new HttpError(404, 'Opportunity not found');
    const existing = await one<any>(`SELECT id FROM applications WHERE workspace_id=$1 AND opportunity_id=$2 AND status <> 'archived'`, [ws.id, o.id]);
    if (existing) return res.redirect(`/w/${ws.id}/applications/${existing.id}`);
    snapshot = await snapshotOpportunity(o.id); title = o.name; oppId = o.id; version = o.version; deadline = o.deadline_at;
  }
  if (!title) { flash(req, 'error', 'Please enter a name.'); return res.redirect(`/w/${ws.id}/applications`); }
  const id = await tx(async (c) => {
    const a = await one<any>(`INSERT INTO applications (workspace_id, opportunity_id, opportunity_version, opportunity_snapshot, title, status, deadline_at, created_by) VALUES ($1,$2,$3,$4,$5,'interested',$6,$7) RETURNING id`,
      [ws.id, oppId, version, snapshot, title, deadline, req.user!.id], c);
    await q(`INSERT INTO application_status_history (application_id, from_status, to_status, changed_by) VALUES ($1,NULL,'interested',$2)`, [a.id, req.user!.id], c);
    await audit({ actor: req.user!.id, workspace: ws.id, action: 'application.create', objectType: 'application', objectId: a.id, ip: req.ip }, c);
    return a.id;
  });
  res.redirect(`/w/${ws.id}/applications/${id}`);
}));

appRouter.get('/w/:ws/applications/:id', ...W('viewer'), ah(async (req, res) => {
  const ws = req.ws!;
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const a = await one<any>(`SELECT * FROM applications WHERE id=$1 AND workspace_id=$2`, [P(req).id, ws.id]);
  if (!a) throw new HttpError(404, 'Application not found.');
  const hist = await q<any>(`SELECT h.*, u.display_name FROM application_status_history h LEFT JOIN users u ON u.id=h.changed_by WHERE application_id=$1 ORDER BY changed_at DESC`, [a.id]);
  const snaps = await q<any>(`SELECT s.*, u.display_name FROM submission_snapshots s JOIN users u ON u.id=s.recorded_by WHERE application_id=$1 ORDER BY created_at DESC`, [a.id]);
  const versions = await q<any>(`SELECT v.id, v.version, v.filename, v.sha256, v.created_at, d.title, d.id AS doc_id FROM document_versions v JOIN documents d ON d.id=v.document_id
    WHERE v.workspace_id=$1 AND v.scan_status <> 'quarantined' AND d.kind <> 'screenshot' ORDER BY d.title, v.version DESC`, [ws.id]);
  const s = a.opportunity_snapshot;
  const edit = can(ws, 'fundraiser');
  const answers: { q: string; a: string }[] = a.answers ?? [];
  res.send(page(req, a.title, html`<p><a href="/w/${ws.id}/applications">← Applications</a></p>
    <h1>${a.title}</h1>
    <p><strong>Status:</strong> ${label('app_status', a.status)}${a.applied_year ? html` · <span class="tag applied-tag">Applied in ${a.applied_year}</span>` : ''}${a.opportunity_id ? html` · <a href="/w/${ws.id}/opportunities/${a.opportunity_id}">Current opportunity record</a>` : ''}</p>
    ${s?.snapshot_taken_at ? html`<details><summary>Opportunity details as saved when you started (version ${a.opportunity_version}, ${s.snapshot_taken_at.slice(0, 10)})</summary>
      <p>${leadBadge(s.lead_type)} ${s.is_demo ? html`<span class="tag demo">DEMO DATA — not real</span>` : ''}</p>
      <p>Funder: ${s.org_name ?? 'Not recorded'} · Deadline: ${deadlineLine(s)} · ${freshLine(s.last_checked_at, 14)}</p>
      <p>${s.summary ?? ''}</p></details>` : ''}
    ${edit ? html`<form method="post" action="/w/${ws.id}/applications/${a.id}" class="card">${csrfField(req)}<h2 style="margin-top:0">Update</h2>
      ${select('Status', 'status', a.status, STATUSES.map((k) => [k, LABELS.app_status[k]] as [string, string]))}
      ${field('Note about this change (optional)', 'status_note', '')}
      ${field('Deadline', 'deadline', a.deadline_at ? new Date(a.deadline_at).toISOString().slice(0, 10) : '', { type: 'date' })}
      ${field('Follow-up date', 'follow_up_at', a.follow_up_at, { type: 'date', help: 'You will get a reminder on this day.' })}
      ${textarea('Notes', 'notes', a.notes)}
      <h3>Your answers</h3><p class="help">Keep a copy of what you wrote in application forms. FundScout does not write answers for you.</p>
      ${[...answers, { q: '', a: '' }].map((x, i) => html`<div class="card">${field(`Question ${i + 1}`, `q_${i}`, x.q)}${textarea('Your answer', `a_${i}`, x.a)}</div>`)}
      <button>Save</button></form>` : html`<p>${a.notes ?? ''}</p>`}

    <section class="card"><h2 style="margin-top:0">Submission records</h2>
      <p class="help">Each record is permanent and cannot be edited. It lists the exact file versions (with checksums) you say you submitted.</p>
      ${snaps.length ? snaps.map((sn) => html`<div class="card"><p><strong>Submitted ${new Date(sn.submitted_at).toISOString().slice(0, 16).replace('T', ' ')} UTC</strong> · recorded by ${sn.display_name} on ${new Date(sn.created_at).toISOString().slice(0, 10)}</p>
          <table><thead><tr><th>Document</th><th>Version</th><th>File</th><th>SHA-256</th><th>Uploaded</th></tr></thead><tbody>
          ${sn.items.map((it: any) => html`<tr><td>${it.document_title}</td><td>v${it.version}</td><td><a href="/w/${ws.id}/documents/${it.document_id}/versions/${it.document_version_id}/download?t=${signDownload(req.user!.id, it.document_version_id)}">${it.filename}</a></td><td><code>${it.sha256}</code></td><td>${it.uploaded_at?.slice(0, 10)}</td></tr>`)}
          </tbody></table>
          <p>Confirmation: ${sn.user_confirmation}</p>${sn.receipt_evidence ? html`<p>Receipt evidence: ${sn.receipt_evidence}</p>` : html`<p class="muted">No receipt evidence recorded.</p>`}</div>`)
        : html`<p class="muted">No submission recorded yet.</p>`}
      ${edit ? html`<form method="post" action="/w/${ws.id}/applications/${a.id}/submission">${csrfField(req)}<h3>Record a submission</h3>
        ${versions.length ? html`<fieldset class="field"><legend>Which exact files did you submit?</legend>${versions.map((v) => html`<label style="display:block"><input type="checkbox" name="versions" value="${v.id}"> ${v.title} — v${v.version} (${v.filename}, uploaded ${new Date(v.created_at).toISOString().slice(0, 10)})</label>`)}</fieldset>`
          : html`<p>Upload your files in <a href="/w/${ws.id}/documents">Documents</a> first.</p>`}
        ${field('When did you submit?', 'submitted_at', new Date().toISOString().slice(0, 16), { type: 'datetime-local', required: true, help: 'Your local time (IST assumed).' })}
        ${field('Receipt evidence (optional)', 'receipt', '', { help: 'e.g. confirmation email subject or application reference number' })}
        <label><input type="checkbox" name="confirm" value="1" required> I confirm these are the files our team submitted.</label>
        <p><button>Save permanent submission record</button></p></form>` : ''}
    </section>
    <section><h2>Status history</h2><ul>${hist.map((h) => html`<li>${new Date(h.changed_at).toISOString().slice(0, 16).replace('T', ' ')} UTC — ${h.from_status ? `${label('app_status', h.from_status)} → ` : ''}${label('app_status', h.to_status)} by ${h.display_name ?? '—'}${h.note ? `: ${h.note}` : ''}</li>`)}</ul></section>
  `).toString());
}));

appRouter.post('/w/:ws/applications/:id', ...W('fundraiser'), ah(async (req, res) => {
  const ws = req.ws!;
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const a = await one<any>(`SELECT * FROM applications WHERE id=$1 AND workspace_id=$2`, [P(req).id, ws.id]);
  if (!a) throw new HttpError(404, 'Not found');
  const status = STATUSES.includes(req.body.status) ? req.body.status : a.status;
  const answers: { q: string; a: string }[] = [];
  for (let i = 0; i < 50; i++) { const qq = str(req.body[`q_${i}`], 1000), aa = str(req.body[`a_${i}`], 20000); if (qq || aa) answers.push({ q: qq ?? '', a: aa ?? '' }); }
  const date = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  await tx(async (c) => {
    await q(`UPDATE applications SET status=$3, deadline_at=$4, follow_up_at=$5, notes=$6, answers=$7, updated_at=now() WHERE id=$1 AND workspace_id=$2`,
      [a.id, ws.id, status, date(req.body.deadline) ? `${req.body.deadline}T23:59:00+05:30` : a.deadline_at, date(req.body.follow_up_at), str(req.body.notes, 20000), JSON.stringify(answers)], c);
    if (status !== a.status) await q(`INSERT INTO application_status_history (application_id, from_status, to_status, note, changed_by) VALUES ($1,$2,$3,$4,$5)`, [a.id, a.status, status, str(req.body.status_note, 500), req.user!.id], c);
    await audit({ actor: req.user!.id, workspace: ws.id, action: 'application.update', objectType: 'application', objectId: a.id, meta: { status }, ip: req.ip }, c);
  });
  flash(req, 'success', 'Saved.');
  res.redirect(`/w/${ws.id}/applications/${a.id}`);
}));

appRouter.post('/w/:ws/applications/:id/submission', ...W('fundraiser'), ah(async (req, res) => {
  const ws = req.ws!;
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const a = await one<any>(`SELECT * FROM applications WHERE id=$1 AND workspace_id=$2`, [P(req).id, ws.id]);
  if (!a) throw new HttpError(404, 'Not found');
  if (req.body.confirm !== '1') { flash(req, 'error', 'Please confirm the files are the ones you submitted.'); return res.redirect(`/w/${ws.id}/applications/${a.id}`); }
  const ids = ([] as string[]).concat(req.body.versions ?? []).filter(uuidOk);
  if (!ids.length) { flash(req, 'error', 'Choose at least one file version.'); return res.redirect(`/w/${ws.id}/applications/${a.id}`); }
  const vs = await q<any>(`SELECT v.id, v.version, v.filename, v.sha256, v.size_bytes, v.created_at, d.title, d.id AS doc_id, u.display_name FROM document_versions v JOIN documents d ON d.id=v.document_id LEFT JOIN users u ON u.id=v.uploaded_by
    WHERE v.id = ANY($1) AND v.workspace_id=$2 AND v.scan_status <> 'quarantined'`, [ids, ws.id]);
  if (vs.length !== ids.length) throw new HttpError(400, 'One or more files are not available.');
  const raw = String(req.body.submitted_at ?? '');
  const submittedAt = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw) ? new Date(`${raw}:00+05:30`) : new Date();
  await tx(async (c) => {
    const items = vs.map((v) => ({ document_version_id: v.id, document_id: v.doc_id, document_title: v.title, filename: v.filename, version: v.version, sha256: v.sha256, size_bytes: v.size_bytes, uploaded_at: new Date(v.created_at).toISOString(), uploaded_by: v.display_name }));
    const snap = await one<any>(`INSERT INTO submission_snapshots (application_id, workspace_id, submitted_at, recorded_by, items, answers, opportunity_snapshot, user_confirmation, receipt_evidence)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [a.id, ws.id, submittedAt, req.user!.id, JSON.stringify(items), JSON.stringify(a.answers ?? []), a.opportunity_snapshot,
      `${req.user!.display_name} confirmed these were the submitted files`, str(req.body.receipt, 1000)], c);
    if (!['submitted', 'in_review', 'next_stage', 'awarded', 'rejected'].includes(a.status)) {
      await q(`UPDATE applications SET status='submitted', submitted_at=$2, updated_at=now() WHERE id=$1`, [a.id, submittedAt], c);
      await q(`INSERT INTO application_status_history (application_id, from_status, to_status, note, changed_by) VALUES ($1,$2,'submitted','Submission recorded',$3)`, [a.id, a.status, req.user!.id], c);
    }
    await audit({ actor: req.user!.id, workspace: ws.id, action: 'application.submission_recorded', objectType: 'submission_snapshot', objectId: snap.id, meta: { files: items.length }, ip: req.ip }, c);
  });
  flash(req, 'success', 'Submission recorded permanently with file checksums.');
  res.redirect(`/w/${ws.id}/applications/${a.id}`);
}));

// Investor pipeline: saved rolling / potential / unknown / historical leads, separate from time-limited calls.
appRouter.get('/w/:ws/pipeline', ...W('viewer'), ah(async (req, res) => {
  const ws = req.ws!;
  const rows = await q<any>(`SELECT s.*, o.name, o.lead_type, o.is_demo, org.name AS org_name, o.last_checked_at, coalesce(o.freshness_days,14) AS fresh_days FROM saved_items s JOIN opportunities o ON o.id=s.opportunity_id LEFT JOIN organizations org ON org.id=o.organization_id
    WHERE s.workspace_id=$1 AND s.state='saved' AND o.lead_type IN ('rolling_confirmed','potential_investor','availability_unknown','historical') ORDER BY s.updated_at DESC`, [ws.id]);
  const stages = Object.entries(LABELS.pipeline);
  res.send(page(req, 'Investor pipeline', html`<h1>Investor pipeline</h1>
    <p>Saved investors and rolling programmes, tracked separately from time-limited calls. FundScout does not write or send outreach; “Pitched” means your team did it.</p>
    ${rows.length ? stages.map(([k, l]) => {
      const items = rows.filter((r) => (r.pipeline_stage ?? 'to_research') === k);
      return html`<h2>${l} (${items.length})</h2>${items.map((r) => html`<div class="card"><h3><a href="/w/${ws.id}/opportunities/${r.opportunity_id}">${r.name}</a> ${r.is_demo ? html`<span class="tag demo">DEMO DATA — not real</span>` : ''}</h3>
        <div class="meta">${leadBadge(r.lead_type)} ${r.org_name ?? ''} · ${freshLine(r.last_checked_at, r.fresh_days)}</div>
        ${can(ws, 'fundraiser') ? html`<form method="post" action="/w/${ws.id}/pipeline/${r.opportunity_id}" class="row">${csrfField(req)}
          ${select('Stage', 'stage', r.pipeline_stage ?? 'to_research', stages as [string, string][])}${field('Notes', 'notes', r.notes)}<button>Update</button></form>` : html`<p>${r.notes ?? ''}</p>`}</div>`)}`;
    }) : empty('Nothing in your pipeline', html`Save leads from the <a href="/w/${ws.id}/opportunities?tab=investors">Investors &amp; rolling</a> tab.`)}`).toString());
}));

appRouter.post('/w/:ws/pipeline/:oid', ...W('fundraiser'), ah(async (req, res) => {
  if (!uuidOk(P(req).oid)) throw new HttpError(404, 'Not found');
  const stage = req.body.stage in LABELS.pipeline ? req.body.stage : 'to_research';
  await q(`UPDATE saved_items SET pipeline_stage=$3, notes=$4, updated_at=now() WHERE workspace_id=$1 AND opportunity_id=$2`, [req.ws!.id, P(req).oid, stage, str(req.body.notes, 2000)]);
  res.redirect(`/w/${req.ws!.id}/pipeline`);
}));
