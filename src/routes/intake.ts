import { Router } from 'express';
import { q, one, tx } from '../db.js';
import { ah, flash, str, num, list, HttpError, uuidOk, P } from '../lib/http.js';
import { html, extLink } from '../lib/html.js';
import { page, csrfField, field, select, textarea, empty, opts } from '../views/layout.js';
import { requireLogin, workspaceAccess, can, csrf } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { safeFetch, FetchBlockedError, robotsAllows, checkUrl } from '../lib/safeFetch.js';
import { htmlToText, proposeOpportunity, Proposal } from '../domain/extract/text.js';
import { decodeQr, ocrImage } from '../domain/extract/files.js';
import { aiPropose } from '../domain/extract/ai.js';
import { upload, storeUpload } from '../lib/docs.js';
import { ALLOWED } from '../lib/uploads.js';
import { storage } from '../lib/storage.js';
import { FUNDING_TYPES } from '../domain/options.js';
import { notify } from '../domain/repo.js';

export const intakeRouter = Router();
const W = (min: 'viewer' | 'fundraiser' | 'owner') => [requireLogin, workspaceAccess(min)];

async function processUrl(url: string): Promise<{ status: 'extracted' | 'failed'; error: string | null; finalUrl: string | null; extracted: any }> {
  try {
    checkUrl(url);
    if (!(await robotsAllows(url))) return { status: 'failed', error: 'This site asks automated tools not to read this page (robots.txt). Please open it yourself and enter the details manually.', finalUrl: null, extracted: {} };
    const r = await safeFetch(url);
    if (r.status === 401 || r.status === 403) return { status: 'failed', error: 'This page needs a login or blocks automated access. FundScout does not bypass logins. Please enter details manually.', finalUrl: r.finalUrl, extracted: {} };
    if (r.status >= 400) return { status: 'failed', error: `The site returned an error (HTTP ${r.status}). Check the link or enter details manually.`, finalUrl: r.finalUrl, extracted: {} };
    const { title, text, links } = htmlToText(r.body.toString('utf8'));
    if (/<form[\s>]/i.test(r.body.toString('utf8')) && /docs\.google\.com\/forms|forms\.gle/.test(r.finalUrl)) { /* public form: parsed as text only, never submitted */ }
    let proposals: Proposal[] = proposeOpportunity(text, title);
    try { const ai = await aiPropose('opportunity', [text]); if (ai) proposals = ai; } catch { /* fall back to rules */ }
    const applyLinks = links.filter((l) => /apply|application|register|form/i.test(l)).slice(0, 5).map((l) => { try { return new URL(l, r.finalUrl).toString(); } catch { return null; } }).filter(Boolean);
    return { status: 'extracted', error: text.length < 50 ? 'Very little readable text was found (the page may rely on JavaScript or images).' : null, finalUrl: r.finalUrl, extracted: { title, proposals, applyLinks, textSample: text.slice(0, 1500) } };
  } catch (e) {
    const msg = e instanceof FetchBlockedError ? e.message : 'We could not reach this page. It may be offline or slow.';
    return { status: 'failed', error: msg, finalUrl: null, extracted: {} };
  }
}

intakeRouter.get('/w/:ws/intake', ...W('viewer'), ah(async (req, res) => {
  const ws = req.ws!;
  const items = await q<any>(`SELECT id, kind, submitted_url, status, created_at, extracted->>'title' AS title FROM intake_items WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 30`, [ws.id]);
  const edit = can(ws, 'fundraiser');
  res.send(page(req, 'Check a link or poster', html`<h1>Check a link or poster</h1>
    <p>Paste a public web link, or upload a poster or screenshot. FundScout suggests the key details; you check and confirm them before they are used. It never fills in or submits forms.</p>
    ${edit ? html`<div class="grid">
      <form method="post" action="/w/${ws.id}/intake/url" class="card">${csrfField(req)}<h2 style="margin-top:0">Paste a link</h2>
        ${field('Public web address', 'url', '', { type: 'url', required: true, placeholder: 'https://', help: 'Only pages that are publicly accessible without a login can be read.' })}<button>Check link</button></form>
      <form method="post" action="/w/${ws.id}/intake/image" enctype="multipart/form-data" class="card"><input type="hidden" name="_csrf" value="${req.csrfToken}"><h2 style="margin-top:0">Upload a poster or screenshot</h2>
        <div class="field"><label for="img">Image (PNG or JPG)</label><input id="img" type="file" name="file" accept="image/png,image/jpeg" required></div>
        <label><input type="checkbox" name="consent" value="1" required> I agree to FundScout reading this image to suggest details. It stays private to this workspace.</label>
        <p><button>Upload and read</button></p></form>
      <form method="post" action="/w/${ws.id}/intake/manual" class="card">${csrfField(req)}<h2 style="margin-top:0">Enter details yourself</h2><p>Skip extraction and type the details.</p><button class="secondary">Start manual entry</button></form>
    </div>` : ''}
    <h2>Recent checks</h2>
    ${items.length ? html`<ul>${items.map((i) => html`<li><a href="/w/${ws.id}/intake/${i.id}">${i.title || i.submitted_url || (i.kind === 'image' ? 'Uploaded image' : 'Manual entry')}</a> — ${i.status} <span class="muted">${new Date(i.created_at).toISOString().slice(0, 10)}</span></li>`)}</ul>` : empty('Nothing checked yet', 'Paste a link or upload a poster above.')}`).toString());
}));

intakeRouter.post('/w/:ws/intake/url', ...W('fundraiser'), ah(async (req, res) => {
  const ws = req.ws!;
  const url = str(req.body.url, 2000);
  if (!url) { flash(req, 'error', 'Enter a link.'); return res.redirect(`/w/${ws.id}/intake`); }
  const r = await processUrl(url);
  const it = await one<any>(`INSERT INTO intake_items (workspace_id, kind, submitted_url, status, error, final_url, extracted, created_by) VALUES ($1,'url',$2,$3,$4,$5,$6,$7) RETURNING id`,
    [ws.id, url, r.status, r.error, r.finalUrl, r.extracted, req.user!.id]);
  await audit({ actor: req.user!.id, workspace: ws.id, action: 'intake.url', objectType: 'intake', objectId: it.id, meta: { status: r.status }, ip: req.ip });
  res.redirect(`/w/${ws.id}/intake/${it.id}`);
}));

intakeRouter.post('/w/:ws/intake/image', ...W('fundraiser'), upload.single('file'), csrf, ah(async (req, res) => {
  const ws = req.ws!;
  if (req.body.consent !== '1') { flash(req, 'error', 'Please confirm consent.'); return res.redirect(`/w/${ws.id}/intake`); }
  const v = await storeUpload(req, req.file, ALLOWED.image, { title: 'Poster / screenshot', kind: 'screenshot' }, null);
  let status: 'extracted' | 'failed' = 'extracted', error: string | null = null, extracted: any = {}, qr: string[] = [];
  if (v.scan_status === 'quarantined') { status = 'failed'; error = 'The image failed the safety check.'; }
  else {
    const buf = req.file!.buffer;
    qr = decodeQr(buf, v.kind);
    const text = await ocrImage(buf);
    if (text) extracted = { proposals: proposeOpportunity(text), textSample: text.slice(0, 1500) };
    else { error = 'Text reading (OCR) is not available on this server, so please type the key details. Any QR code found is shown below.'; extracted = { proposals: [] }; }
  }
  const it = await one<any>(`INSERT INTO intake_items (workspace_id, kind, document_version_id, status, error, extracted, qr_codes, created_by) VALUES ($1,'image',$2,$3,$4,$5,$6,$7) RETURNING id`,
    [ws.id, v.id, status, error, extracted, JSON.stringify(qr), req.user!.id]);
  await audit({ actor: req.user!.id, workspace: ws.id, action: 'intake.image', objectType: 'intake', objectId: it.id, meta: { qr: qr.length }, ip: req.ip });
  await notify(ws.id, 'extraction', 'Poster reading finished', `/w/${ws.id}/intake/${it.id}`, `intake:${it.id}`);
  res.redirect(`/w/${ws.id}/intake/${it.id}`);
}));

intakeRouter.post('/w/:ws/intake/manual', ...W('fundraiser'), ah(async (req, res) => {
  const it = await one<any>(`INSERT INTO intake_items (workspace_id, kind, status, extracted, created_by) VALUES ($1,'url','failed','{"proposals":[]}',$2) RETURNING id`, [req.ws!.id, req.user!.id]);
  res.redirect(`/w/${req.ws!.id}/intake/${it.id}`);
}));

intakeRouter.get('/w/:ws/intake/:id', ...W('viewer'), ah(async (req, res) => {
  const ws = req.ws!;
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const it = await one<any>(`SELECT * FROM intake_items WHERE id=$1 AND workspace_id=$2`, [P(req).id, ws.id]);
  if (!it) throw new HttpError(404, 'Not found');
  const props: Proposal[] = it.extracted?.proposals ?? [];
  const pv = (f: string) => props.find((p) => p.field === f);
  const amt = pv('amount_max')?.value.split('|');
  const edit = can(ws, 'fundraiser') && !['confirmed', 'discarded'].includes(it.status);
  res.send(page(req, 'Review details', html`<p><a href="/w/${ws.id}/intake">← Check a link or poster</a></p><h1>Review and confirm</h1>
    ${it.submitted_url ? html`<p>Link checked: ${extLink(it.submitted_url)}${it.final_url && it.final_url !== it.submitted_url ? html` (ended at ${extLink(it.final_url)})` : ''}</p>` : ''}
    ${it.error ? html`<div class="callout warn" role="alert">${it.error}</div>` : ''}
    ${it.qr_codes?.length ? html`<div class="callout"><strong>QR code found.</strong> It points to: <code>${it.qr_codes[0]}</code>. FundScout has not opened it.
      ${edit ? html`<form method="post" action="/w/${ws.id}/intake/url" class="inline">${csrfField(req)}<input type="hidden" name="url" value="${it.qr_codes[0]}"><button class="secondary">Check this link too</button></form>` : ''}
      <p class="help">Only open QR links you trust. Scam posters often use QR codes.</p></div>` : ''}
    ${props.length ? html`<h2>What we found</h2><table><thead><tr><th>Field</th><th>Value</th><th>Evidence</th><th>Confidence</th></tr></thead><tbody>
      ${props.map((p) => html`<tr><td>${p.label}</td><td>${p.value.includes('|') ? p.value.replace('|', ' ') : p.value.slice(0, 300)}</td><td>${p.excerpt ? html`“${p.excerpt}”` : html`<span class="muted">guess from wording</span>`}</td><td>${p.confidence}</td></tr>`)}</tbody></table>` : ''}
    ${it.extracted?.applyLinks?.length ? html`<p>Possible application links on the page: ${it.extracted.applyLinks.map((l: string) => html`<br>${extLink(l)}`)}</p>` : ''}
    ${it.status === 'confirmed' ? html`<p class="callout">Confirmed. <a href="/w/${ws.id}/opportunities/${it.confirmed?.opportunity_id}">Open the saved opportunity</a>.</p>` : ''}
    ${edit ? html`<form method="post" action="/w/${ws.id}/intake/${it.id}/confirm" class="card">${csrfField(req)}<h2 style="margin-top:0">Confirm details</h2>
      <p class="help">Leave anything you cannot confirm empty. Empty fields stay “Unknown”.</p>
      ${field('Name', 'name', pv('name')?.value, { required: true })}
      ${field('Funder / organisation', 'funder', pv('funder')?.value)}
      ${select('Funding type', 'category', pv('category')?.value ?? 'other', Object.entries(FUNDING_TYPES))}
      ${textarea('Short summary', 'summary', '')}
      ${field('Deadline date', 'deadline', pv('deadline')?.value, { type: 'date' })}
      ${select('Where does this deadline come from?', 'deadline_basis', pv('deadline') ? 'source_reported' : 'unknown', [['source_reported', 'Stated on the page / poster'], ['confirmed', 'Confirmed with the funder'], ['inferred', 'My guess'], ['rolling', 'Rolling — no deadline'], ['unknown', 'Unknown']])}
      ${field('Maximum amount', 'amount_max', amt?.[0], { type: 'number' })}${select('Currency', 'currency', amt?.[1] ?? 'INR', [['INR', 'INR'], ['USD', 'USD'], ['EUR', 'EUR'], ['GBP', 'GBP']])}
      ${field('Application link', 'application_url', it.extracted?.applyLinks?.[0] ?? it.final_url ?? it.submitted_url, { type: 'url' })}
      ${textarea('Eligibility wording (copy from source)', 'eligibility', pv('eligibility_text')?.value)}
      ${field('Sectors (comma-separated)', 'sectors', props.filter((p) => p.field === 'sectors').map((p) => p.value).join(', '))}
      ${field('Geographies (comma-separated codes)', 'geographies', 'IN', { help: 'e.g. IN, IN-MH, GLOBAL' })}
      <button>Save to my workspace</button> <button name="discard" value="1" class="secondary">Discard</button></form>` : ''}`).toString());
}));

intakeRouter.post('/w/:ws/intake/:id/confirm', ...W('fundraiser'), ah(async (req, res) => {
  const ws = req.ws!; const b = req.body;
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const it = await one<any>(`SELECT * FROM intake_items WHERE id=$1 AND workspace_id=$2 AND status NOT IN ('confirmed','discarded')`, [P(req).id, ws.id]);
  if (!it) throw new HttpError(404, 'Not found');
  if (b.discard) { await q(`UPDATE intake_items SET status='discarded' WHERE id=$1`, [it.id]); flash(req, 'info', 'Discarded.'); return res.redirect(`/w/${ws.id}/intake`); }
  const name = str(b.name, 300);
  if (!name) { flash(req, 'error', 'Name is required.'); return res.redirect(`/w/${ws.id}/intake/${it.id}`); }
  const basis = ['source_reported', 'confirmed', 'inferred', 'rolling', 'unknown'].includes(b.deadline_basis) ? b.deadline_basis : 'unknown';
  const deadline = /^\d{4}-\d{2}-\d{2}$/.test(b.deadline ?? '') && basis !== 'rolling' ? `${b.deadline}T23:59:00+05:30` : null;
  const appUrl = (() => { try { return b.application_url ? checkUrl(b.application_url).toString() : null; } catch { return null; } })();
  const geos = list(b.geographies).map((g) => g.toUpperCase());
  const oppId = await tx(async (c) => {
    let orgId: string | null = null;
    const funder = str(b.funder, 300);
    if (funder) orgId = (await one<any>(`INSERT INTO organizations (name, category, verification) VALUES ($1,'other','unconfirmed') RETURNING id`, [funder], c)).id;
    const o = await one<any>(`INSERT INTO opportunities (organization_id, owner_workspace_id, name, lead_type, category, summary, geographies, is_international, sectors, amount_max, currency, application_url,
        deadline_at, deadline_timezone, deadline_basis, status, last_checked_at, confidence, verification, review_state)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16, now(),'low','unconfirmed','published') RETURNING id, version`,
      [orgId, ws.id, name, basis === 'rolling' ? 'rolling_confirmed' : deadline ? 'open_call' : 'availability_unknown', b.category in FUNDING_TYPES ? b.category : 'other', str(b.summary),
       geos, geos.length > 0 && !geos.some((g) => /^IN(-|$)/.test(g)), list(b.sectors).map((s) => s.toLowerCase()), num(b.amount_max), num(b.amount_max) ? b.currency : null, appUrl,
       deadline, deadline ? 'Asia/Kolkata' : null, basis, basis === 'rolling' ? 'rolling' : deadline ? (new Date(deadline) > new Date() ? 'open' : 'closed') : 'unknown'], c);
    if (str(b.eligibility)) await q(`INSERT INTO opportunity_criteria (opportunity_id, key, label, operator, source_wording, hard, confidence, evidence_url) VALUES ($1,'custom','Eligibility wording (needs your check)','manual',$2,true,'low',$3)`, [o.id, str(b.eligibility, 3000), it.final_url ?? it.submitted_url], c);
    if (it.submitted_url || it.final_url) await q(`INSERT INTO opportunity_sources (opportunity_id, url, verification, evidence_quote) VALUES ($1,$2,'unconfirmed',$3)`, [o.id, it.final_url ?? it.submitted_url, 'Captured by your team via link check'], c);
    await q(`INSERT INTO opportunity_versions (opportunity_id, version, snapshot, created_by) VALUES ($1,1,$2,$3)`, [o.id, { name, source: 'intake' }, req.user!.id], c);
    await q(`INSERT INTO saved_items (workspace_id, opportunity_id, state) VALUES ($1,$2,'saved') ON CONFLICT DO NOTHING`, [ws.id, o.id], c);
    await q(`UPDATE intake_items SET status='confirmed', confirmed=$2 WHERE id=$1`, [it.id, { opportunity_id: o.id }], c);
    await audit({ actor: req.user!.id, workspace: ws.id, action: 'intake.confirm', objectType: 'opportunity', objectId: o.id, ip: req.ip }, c);
    return o.id;
  });
  flash(req, 'success', 'Saved to your workspace (private to your team).');
  res.redirect(`/w/${ws.id}/opportunities/${oppId}`);
}));
