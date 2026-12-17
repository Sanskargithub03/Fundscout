import { profileCompleteness } from '../domain/completeness.js';
import { appliedYears, currentYear } from '../domain/applied.js';
import { officialBtn } from './opportunities.js';
import { Router } from 'express';
import { q, one, tx } from '../db.js';
import { ah, flash, str, HttpError, uuidOk, P } from '../lib/http.js';
import { html } from '../lib/html.js';
import { page, csrfField, field, select, leadBadge, fitBadge, eligBadge, deadlineLine, demoBadge, empty } from '../views/layout.js';
import { requireLogin, workspaceAccess, can } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { workspacesFor, unreadCount, loadMatchProfile, VISIBLE, criteriaFor, toMatchOpp } from '../domain/repo.js';
import { computeMatch } from '../domain/matching.js';
import { label } from '../domain/format.js';
import { storage } from '../lib/storage.js';

export const wsRouter = Router();

wsRouter.get('/workspaces', requireLogin, ah(async (req, res) => {
  const list = await workspacesFor(req.user!.id);
  res.send(page(req, 'Workspaces', html`
    <h1>Your startup workspaces</h1>
    ${list.length ? html`<div class="grid">${list.map((w) => html`<div class="card"><h3><a href="/w/${w.id}">${w.name}</a></h3><p class="muted">Your role: ${w.role}</p></div>`)}</div>`
      : empty('No workspace yet', 'Create one for your startup to start finding funding.')}
    <h2>Create a workspace</h2>
    <form method="post" action="/workspaces" class="card">${csrfField(req)}
      ${field('Legal company name', 'legal_name', '', { required: true, help: 'As registered. You can add a trading name next.' })}
      ${field('Trading / brand name (optional)', 'trading_name', '')}
      <button>Create workspace</button>
    </form>`).toString());
}));

wsRouter.post('/workspaces', requireLogin, ah(async (req, res) => {
  const legal = str(req.body.legal_name, 200);
  if (!legal) { flash(req, 'error', 'Legal name is required.'); return res.redirect('/workspaces'); }
  const id = await tx(async (c) => {
    const w = await one<{ id: string }>(`INSERT INTO workspaces (legal_name, trading_name) VALUES ($1,$2) RETURNING id`, [legal, str(req.body.trading_name, 200)], c);
    await q(`INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1,$2,'owner')`, [w!.id, req.user!.id], c);
    await q(`INSERT INTO startup_profiles (workspace_id) VALUES ($1)`, [w!.id], c);
    await q(`INSERT INTO funding_preferences (workspace_id) VALUES ($1)`, [w!.id], c);
    await audit({ actor: req.user!.id, workspace: w!.id, action: 'workspace.create', objectType: 'workspace', objectId: w!.id, ip: req.ip }, c);
    return w!.id;
  });
  flash(req, 'success', 'Workspace created. A few quick questions and we will show the funding that fits you.');
  res.redirect(`/w/${id}/setup?step=1`);
}));

export function setupPrompt(base: string, comp: { pct: number; missing: { label: string }[]; nextStep: number | null }) {
  return html`<div class="setup-prompt"><div><strong>Your profile is ${comp.pct}% complete.</strong>
    <span class="muted">Add ${comp.missing.slice(0, 3).map((m) => m.label.toLowerCase()).join(', ')}${comp.missing.length > 3 ? ' and more' : ''} for better matches and eligibility checks.</span>
    <div class="meter" aria-hidden="true"><span style="width:${comp.pct}%"></span></div></div>
    <a class="btn" href="${base}/setup?step=${comp.nextStep ?? 1}">${comp.pct === 0 ? 'Start setup' : 'Continue setup'}</a></div>`;
}

// Dashboard
wsRouter.get('/w/:ws', requireLogin, workspaceAccess('viewer'), ah(async (req, res) => {
  const ws = req.ws!;
  const base = `/w/${ws.id}`;
  const profile = await loadMatchProfile(ws.id);
  const opps = await q<any>(`SELECT o.*, org.name AS org_name, org.website AS org_website, org.submission_route FROM opportunities o LEFT JOIN organizations org ON org.id=o.organization_id
     LEFT JOIN saved_items s ON s.workspace_id=$1 AND s.opportunity_id=o.id
     WHERE ${VISIBLE} AND o.lead_type <> 'historical' AND coalesce(s.state,'') <> 'dismissed' AND o.status NOT IN ('closed')
       AND ($2 = 'india_plus_international' OR o.is_international = false)
       AND NOT EXISTS (SELECT 1 FROM applications ap WHERE ap.workspace_id=$1 AND ap.opportunity_id=o.id AND ap.applied_year=$3 AND ap.status <> 'archived')`, [ws.id, profile.prefs.geo_scope, currentYear()]);
  const applied = await appliedYears(ws.id);
  const crit = await criteriaFor(opps.map((o) => o.id));
  const scored = opps.map((o) => ({ o, m: computeMatch(profile, toMatchOpp(o, crit[o.id] ?? [])) })).sort((a, b) => b.m.rankingScore - a.m.rankingScore).slice(0, 5);
  const deadlines = await q<any>(`SELECT o.id, o.name, o.deadline_at, o.deadline_timezone, o.deadline_basis FROM saved_items s JOIN opportunities o ON o.id=s.opportunity_id
     WHERE s.workspace_id=$1 AND s.state='saved' AND o.deadline_at > now() AND o.deadline_basis IN ('confirmed','source_reported') ORDER BY o.deadline_at LIMIT 5`, [ws.id]);
  const apps = await q<any>(`SELECT id, title, status, updated_at, follow_up_at FROM applications WHERE workspace_id=$1 AND status <> 'archived' ORDER BY updated_at DESC LIMIT 5`, [ws.id]);
  const comp = await profileCompleteness(ws.id);
  res.send(page(req, 'Dashboard', html`
    <h1>${ws.name}</h1>
    <div class="row"><a class="btn" href="${base}/opportunities">Find funding</a><a class="btn secondary" href="${base}/intake">Check a link or poster</a><a class="btn secondary" href="${base}/applications">Track applications</a><a class="btn secondary" href="${base}/profile">Manage profile</a></div>
    ${comp.pct < 100 ? setupPrompt(base, comp) : ''}
    <h2>Most relevant right now</h2>
    ${scored.length ? scored.map(({ o, m }) => html`<div class="card"><h3><a href="${base}/opportunities/${o.id}">${o.name}</a> ${demoBadge(o.is_demo)}</h3>
        <div class="meta">${leadBadge(o.lead_type)} ${fitBadge(m.fit)} ${eligBadge(m.eligibility)} <span>${o.org_name ?? ''}</span>${applied.get(o.id) ? html` <span class="tag applied-tag">You applied in ${applied.get(o.id)}</span>` : ''}</div>
        <div class="meta">${deadlineLine(o)}</div>
        <div class="row">${officialBtn(o)}<a class="btn secondary small" href="${base}/opportunities/${o.id}">Details</a></div></div>`)
      : empty('No opportunities yet', 'The catalog is empty or filtered out by your geography setting.')}
    <h2>Upcoming deadlines (saved)</h2>
    ${deadlines.length ? html`<ul>${deadlines.map((d) => html`<li><a href="${base}/opportunities/${d.id}">${d.name}</a> — ${deadlineLine(d)}</li>`)}</ul>` : html`<p class="muted">Save opportunities to see their deadlines here.</p>`}
    <h2>Applications</h2>
    ${apps.length ? html`<ul>${apps.map((a) => html`<li><a href="${base}/applications/${a.id}">${a.title}</a> — ${label('app_status', a.status)}${a.follow_up_at ? ` · follow up ${a.follow_up_at}` : ''}</li>`)}</ul>` : html`<p class="muted">No applications tracked yet.</p>`}
  `, { unread: await unreadCount(ws.id, req.user!.id) }).toString());
}));

// Notifications
wsRouter.get('/w/:ws/notifications', requireLogin, workspaceAccess('viewer'), ah(async (req, res) => {
  const ws = req.ws!;
  const rows = await q<any>(`SELECT * FROM notifications WHERE workspace_id=$1 AND user_id=$2 ORDER BY created_at DESC LIMIT 100`, [ws.id, req.user!.id]);
  const prefs = await one<any>(`SELECT * FROM notification_prefs WHERE user_id=$1 AND workspace_id=$2`, [req.user!.id, ws.id]);
  const p = prefs?.in_app ?? { high_fit: true, deadline: true, saved_change: true, follow_up: true, extraction: true };
  await q(`UPDATE notifications SET read_at=now() WHERE workspace_id=$1 AND user_id=$2 AND read_at IS NULL`, [ws.id, req.user!.id]);
  const names: Record<string, string> = { high_fit: 'New high-fit opportunities', deadline: 'Deadline reminders (saved items)', saved_change: 'Changes to saved opportunities', follow_up: 'Application follow-ups', extraction: 'Extraction finished' };
  res.send(page(req, 'Notifications', html`<h1>Notifications</h1>
    ${rows.length ? html`<ul>${rows.map((n) => html`<li>${n.read_at ? '' : html`<strong>New:</strong> `}${n.link && n.link.startsWith('/') ? html`<a href="${n.link}">${n.title}</a>` : n.title} <span class="muted">${new Date(n.created_at).toISOString().slice(0, 16).replace('T', ' ')} UTC</span></li>`)}</ul>` : empty('Nothing yet', 'You will see deadline reminders and changes here.')}
    <h2>What to notify me about</h2>
    <form method="post" action="/w/${ws.id}/notifications/prefs" class="card">${csrfField(req)}
      ${Object.entries(names).map(([k, l]) => html`<label style="display:block"><input type="checkbox" name="ev" value="${k}" ${p[k] ? html`checked` : ''}> ${l}</label>`)}
      <label style="display:block;margin-top:8px"><input type="checkbox" name="email" value="1" ${prefs?.email_enabled ? html`checked` : ''}> Also send email (requires an email provider to be configured by the operator)</label>
      <button>Save</button></form>`, { unread: 0 }).toString());
}));

wsRouter.post('/w/:ws/notifications/prefs', requireLogin, workspaceAccess('viewer'), ah(async (req, res) => {
  const ev = ([] as string[]).concat(req.body.ev ?? []);
  const in_app = Object.fromEntries(['high_fit', 'deadline', 'saved_change', 'follow_up', 'extraction'].map((k) => [k, ev.includes(k)]));
  await q(`INSERT INTO notification_prefs (user_id, workspace_id, in_app, email_enabled) VALUES ($1,$2,$3,$4)
    ON CONFLICT (user_id, workspace_id) DO UPDATE SET in_app=$3, email_enabled=$4`, [req.user!.id, req.ws!.id, in_app, req.body.email === '1']);
  flash(req, 'success', 'Notification settings saved.');
  res.redirect(`/w/${req.ws!.id}/notifications`);
}));

// Members & settings (owner)
wsRouter.get('/w/:ws/settings', requireLogin, workspaceAccess('owner'), ah(async (req, res) => {
  const ws = req.ws!;
  const members = await q<any>(`SELECT u.id, u.email, u.display_name, m.role, m.status FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=$1 ORDER BY m.created_at`, [ws.id]);
  const grants = await q<any>(`SELECT g.*, u.email FROM support_access_grants g JOIN users u ON u.id=g.admin_user_id WHERE g.workspace_id=$1 ORDER BY g.created_at DESC LIMIT 20`, [ws.id]);
  const roleOpts: [string, string][] = [['viewer', 'Read-only teammate / advisor'], ['fundraiser', 'Fundraising teammate'], ['owner', 'Owner / admin']];
  res.send(page(req, 'Workspace settings', html`<h1>Workspace settings</h1>
    <h2>Members</h2>
    <table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th></th></tr></thead><tbody>
    ${members.map((m) => html`<tr><td>${m.display_name}</td><td>${m.email}</td><td>${m.role}</td><td>${m.status}</td><td>
      ${m.id !== req.user!.id && m.status === 'active' ? html`<form method="post" action="/w/${ws.id}/members/${m.id}/remove" class="inline">${csrfField(req)}<button class="secondary">Remove</button></form>` : ''}</td></tr>`)}
    </tbody></table>
    <form method="post" action="/w/${ws.id}/members" class="card">${csrfField(req)}
      <p>Add someone who already has a FundScout account. (FundScout does not send invitation emails in this version.)</p>
      ${field('Their account email', 'email', '', { type: 'email', required: true })}${select('Role', 'role', 'fundraiser', roleOpts)}<button>Add member</button></form>
    <h2>Your data</h2>
    <div class="card"><p><a class="btn secondary" href="/w/${ws.id}/export">Download a full export (JSON)</a></p>
      <p class="help">The export includes your profile, facts, preferences, applications, submission snapshots and document metadata with checksums. Files themselves can be downloaded from Documents.</p></div>
    <h2>Support access</h2>
    <div class="card"><p>FundScout staff cannot see your workspace by default. If you need help, you can grant one platform administrator read-only access for a limited time. Every page they open is recorded in the audit log.</p>
      <form method="post" action="/w/${ws.id}/support-grants">${csrfField(req)}${field('Administrator email', 'email', '', { type: 'email', required: true })}${field('Reason', 'reason', '', { required: true })}
      ${select('Duration', 'hours', '24', [['4', '4 hours'], ['24', '24 hours'], ['72', '3 days']])}<button>Grant temporary access</button></form>
      ${grants.length ? html`<table><thead><tr><th>Admin</th><th>Reason</th><th>Expires</th><th></th></tr></thead><tbody>${grants.map((g) => html`<tr><td>${g.email}</td><td>${g.reason}</td><td>${new Date(g.expires_at).toISOString().slice(0, 16)} UTC${g.revoked_at ? ' (revoked)' : ''}</td><td>${!g.revoked_at && new Date(g.expires_at) > new Date() ? html`<form method="post" action="/w/${ws.id}/support-grants/${g.id}/revoke">${csrfField(req)}<button class="secondary">Revoke</button></form>` : ''}</td></tr>`)}</tbody></table>` : ''}</div>
    <h2>Delete workspace</h2>
    <form method="post" action="/w/${ws.id}/delete" class="card">${csrfField(req)}
      <p>This permanently deletes the profile, facts, documents (including encrypted files), applications and snapshots. Audit records are kept without content. Database backups roll off within the backup retention window configured by the operator (documented in the privacy page).</p>
      ${field('Type the legal name to confirm', 'confirm', '', { required: true })}<button class="danger">Delete workspace permanently</button></form>`).toString());
}));

wsRouter.post('/w/:ws/members', requireLogin, workspaceAccess('owner'), ah(async (req, res) => {
  const role = ['owner', 'fundraiser', 'viewer'].includes(req.body.role) ? req.body.role : 'viewer';
  const u = await one<any>(`SELECT id FROM users WHERE email=$1 AND status='active'`, [str(req.body.email, 200)?.toLowerCase()]);
  if (!u) { flash(req, 'error', 'No active account with that email. Ask them to create an account first.'); return res.redirect(`/w/${req.ws!.id}/settings`); }
  await q(`INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1,$2,$3) ON CONFLICT (workspace_id,user_id) DO UPDATE SET role=$3, status='active'`, [req.ws!.id, u.id, role]);
  await audit({ actor: req.user!.id, workspace: req.ws!.id, action: 'member.add', objectType: 'user', objectId: u.id, meta: { role }, ip: req.ip });
  flash(req, 'success', 'Member added.');
  res.redirect(`/w/${req.ws!.id}/settings`);
}));

wsRouter.post('/w/:ws/members/:uid/remove', requireLogin, workspaceAccess('owner'), ah(async (req, res) => {
  if (!uuidOk(P(req).uid) || P(req).uid === req.user!.id) throw new HttpError(400, 'You cannot remove yourself.');
  await q(`UPDATE memberships SET status='removed' WHERE workspace_id=$1 AND user_id=$2`, [req.ws!.id, P(req).uid]);
  await audit({ actor: req.user!.id, workspace: req.ws!.id, action: 'member.remove', objectType: 'user', objectId: P(req).uid, ip: req.ip });
  res.redirect(`/w/${req.ws!.id}/settings`);
}));

wsRouter.post('/w/:ws/support-grants', requireLogin, workspaceAccess('owner'), ah(async (req, res) => {
  const admin = await one<any>(`SELECT id FROM users WHERE email=$1 AND platform_role='platform_admin' AND status='active'`, [str(req.body.email, 200)?.toLowerCase()]);
  const reason = str(req.body.reason, 500);
  if (!admin || !reason) { flash(req, 'error', 'That email is not a FundScout platform administrator, or the reason is missing.'); return res.redirect(`/w/${req.ws!.id}/settings`); }
  const hours = [4, 24, 72].includes(Number(req.body.hours)) ? Number(req.body.hours) : 24;
  const g = await one<any>(`INSERT INTO support_access_grants (workspace_id, admin_user_id, granted_by, reason, expires_at) VALUES ($1,$2,$3,$4, now() + ($5 || ' hours')::interval) RETURNING id`, [req.ws!.id, admin.id, req.user!.id, reason, String(hours)]);
  await audit({ actor: req.user!.id, workspace: req.ws!.id, action: 'support_access.grant', objectType: 'grant', objectId: g.id, meta: { hours }, ip: req.ip });
  flash(req, 'success', `Read-only support access granted for ${hours} hours.`);
  res.redirect(`/w/${req.ws!.id}/settings`);
}));

wsRouter.post('/w/:ws/support-grants/:gid/revoke', requireLogin, workspaceAccess('owner'), ah(async (req, res) => {
  if (!uuidOk(P(req).gid)) throw new HttpError(404, 'Not found');
  await q(`UPDATE support_access_grants SET revoked_at=now() WHERE id=$1 AND workspace_id=$2`, [P(req).gid, req.ws!.id]);
  await audit({ actor: req.user!.id, workspace: req.ws!.id, action: 'support_access.revoke', objectType: 'grant', objectId: P(req).gid, ip: req.ip });
  res.redirect(`/w/${req.ws!.id}/settings`);
}));

wsRouter.get('/w/:ws/export', requireLogin, workspaceAccess('owner'), ah(async (req, res) => {
  const id = req.ws!.id;
  const data = {
    exported_at: new Date().toISOString(),
    workspace: await one(`SELECT id, legal_name, trading_name, created_at FROM workspaces WHERE id=$1`, [id]),
    profile: await one(`SELECT * FROM startup_profiles WHERE workspace_id=$1`, [id]),
    preferences: await one(`SELECT * FROM funding_preferences WHERE workspace_id=$1`, [id]),
    facts_history: await q(`SELECT * FROM profile_facts WHERE workspace_id=$1 ORDER BY key, created_at`, [id]),
    documents: await q(`SELECT d.id, d.title, d.kind, d.is_master_deck, d.created_at, v.version, v.filename, v.sha256, v.size_bytes, v.created_at AS version_created_at FROM documents d JOIN document_versions v ON v.document_id=d.id WHERE d.workspace_id=$1 ORDER BY d.created_at, v.version`, [id]),
    deck_extractions: await q(`SELECT id, document_version_id, status, method, consent_at, proposals, reviewed_at FROM deck_extractions WHERE workspace_id=$1`, [id]),
    saved: await q(`SELECT * FROM saved_items WHERE workspace_id=$1`, [id]),
    applications: await q(`SELECT * FROM applications WHERE workspace_id=$1`, [id]),
    status_history: await q(`SELECT h.* FROM application_status_history h JOIN applications a ON a.id=h.application_id WHERE a.workspace_id=$1`, [id]),
    submission_snapshots: await q(`SELECT * FROM submission_snapshots WHERE workspace_id=$1`, [id]),
    intake: await q(`SELECT id, kind, submitted_url, status, extracted, qr_codes, confirmed, created_at FROM intake_items WHERE workspace_id=$1`, [id]),
    private_opportunities: await q(`SELECT * FROM opportunities WHERE owner_workspace_id=$1`, [id]),
  };
  for (const o of data.private_opportunities as any[]) delete o.search;
  await audit({ actor: req.user!.id, workspace: id, action: 'workspace.export', ip: req.ip });
  res.setHeader('Content-Disposition', `attachment; filename="fundscout-export-${id}.json"`);
  res.setHeader('Cache-Control', 'no-store');
  res.json(data);
}));

wsRouter.post('/w/:ws/delete', requireLogin, workspaceAccess('owner'), ah(async (req, res) => {
  const id = req.ws!.id;
  const w = await one<any>(`SELECT legal_name FROM workspaces WHERE id=$1`, [id]);
  if (str(req.body.confirm, 300) !== w.legal_name) { flash(req, 'error', 'The name did not match. Nothing was deleted.'); return res.redirect(`/w/${id}/settings`); }
  await audit({ actor: req.user!.id, workspace: id, action: 'workspace.delete', ip: req.ip });
  await q(`DELETE FROM workspaces WHERE id=$1`, [id]);
  await storage.deletePrefix(`ws/${id}`);
  flash(req, 'success', 'Workspace and its files were deleted.');
  res.redirect('/workspaces');
}));
