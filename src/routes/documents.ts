import { Router } from 'express';
import { q, one } from '../db.js';
import { ah, flash, str, HttpError, uuidOk, P } from '../lib/http.js';
import { html } from '../lib/html.js';
import { page, csrfField, field, select, empty } from '../views/layout.js';
import { requireLogin, workspaceAccess, can, csrf } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { upload, storeUpload, pagesOf } from '../lib/docs.js';
import { ALLOWED } from '../lib/uploads.js';
import { storage } from '../lib/storage.js';
import { signDownload, verifyDownload } from '../lib/crypto.js';

export const docRouter = Router();
const W = (min: 'viewer' | 'fundraiser' | 'owner') => [requireLogin, workspaceAccess(min)];
const KINDS: [string, string][] = [['pitch_deck', 'Pitch deck'], ['financials', 'Financials'], ['business_plan', 'Business plan'], ['certificate', 'Certificate / registration'], ['other', 'Other']];
const kb = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`);

docRouter.get('/w/:ws/documents', ...W('viewer'), ah(async (req, res) => {
  const ws = req.ws!;
  const docs = await q<any>(`SELECT d.*, (SELECT max(version) FROM document_versions v WHERE v.document_id=d.id) AS versions, o.name AS opp_name
    FROM documents d LEFT JOIN opportunities o ON o.id=d.opportunity_id WHERE d.workspace_id=$1 AND d.kind <> 'screenshot' ORDER BY d.is_master_deck DESC, d.created_at DESC`, [ws.id]);
  res.send(page(req, 'Documents', html`<h1>Documents</h1>
    <p>Files are encrypted at rest and visible only to members of this workspace. Each upload becomes a new version; old versions are kept so you can prove exactly what you sent.</p>
    ${docs.length ? html`<table><thead><tr><th>Title</th><th>Type</th><th>Versions</th><th>For opportunity</th></tr></thead><tbody>
      ${docs.map((d) => html`<tr><td><a href="/w/${ws.id}/documents/${d.id}">${d.title}</a>${d.is_master_deck ? html` <span class="tag">Master deck</span>` : ''}${d.derived_from_document_id ? html` <span class="tag">Working copy</span>` : ''}</td><td>${d.kind.replace('_', ' ')}</td><td>${d.versions}</td><td>${d.opp_name ?? ''}</td></tr>`)}
    </tbody></table>` : empty('No documents yet', 'Upload your deck, financials or other files you send to funders.')}
    ${can(ws, 'fundraiser') ? html`<form method="post" action="/w/${ws.id}/documents" enctype="multipart/form-data" class="card"><input type="hidden" name="_csrf" value="${req.csrfToken}">
      <h2 style="margin-top:0">Upload a new document</h2>
      ${field('Title', 'title', '', { required: true })}${select('Type', 'kind', 'other', KINDS)}
      <div class="field"><label for="file">File (PDF, PPTX, DOCX, XLSX, CSV, TXT, PNG, JPG)</label><input id="file" type="file" name="file" required></div>
      <button>Upload</button></form>` : ''}`).toString());
}));

docRouter.post('/w/:ws/documents', ...W('fundraiser'), upload.single('file'), csrf, ah(async (req, res) => {
  const kind = KINDS.some(([k]) => k === req.body.kind) ? req.body.kind : 'other';
  const v = await storeUpload(req, req.file, ALLOWED.document, { title: str(req.body.title, 200) ?? undefined, kind }, 'Initial upload');
  flash(req, v.scan_status === 'quarantined' ? 'error' : 'success', v.scan_status === 'quarantined' ? 'The file failed the safety check and is quarantined; it cannot be downloaded or attached.' : 'Uploaded.');
  res.redirect(`/w/${req.ws!.id}/documents/${v.document_id}`);
}));

docRouter.get('/w/:ws/documents/:id', ...W('viewer'), ah(async (req, res) => {
  const ws = req.ws!;
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const d = await one<any>(`SELECT d.*, o.name AS opp_name, src.title AS src_title FROM documents d LEFT JOIN opportunities o ON o.id=d.opportunity_id LEFT JOIN documents src ON src.id=d.derived_from_document_id WHERE d.id=$1 AND d.workspace_id=$2`, [P(req).id, ws.id]);
  if (!d) throw new HttpError(404, 'Document not found.');
  const vs = await q<any>(`SELECT v.*, u.display_name, (SELECT count(*)::int FROM submission_snapshots s WHERE s.workspace_id=$2 AND s.items @> jsonb_build_array(jsonb_build_object('document_version_id', v.id::text))) AS used_in
    FROM document_versions v LEFT JOIN users u ON u.id=v.uploaded_by WHERE v.document_id=$1 ORDER BY v.version DESC`, [d.id, ws.id]);
  // Slide-level change summary between the two latest versions (decks only).
  let diff: string[] = [];
  if (vs.length >= 2) {
    const a = pagesOf(vs[1].extracted_text), b = pagesOf(vs[0].extracted_text);
    if (a.length || b.length) {
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if (a[i] === undefined) diff.push(`Slide ${i + 1} added`);
        else if (b[i] === undefined) diff.push(`Slide ${i + 1} removed`);
        else if (a[i].trim() !== b[i].trim()) diff.push(`Slide ${i + 1} text changed`);
      }
      if (!diff.length) diff = ['No text changes detected between the two latest versions.'];
    }
  }
  res.send(page(req, d.title, html`<p><a href="/w/${ws.id}/documents">← Documents</a></p><h1>${d.title}</h1>
    ${d.is_master_deck ? html`<p class="tag">Master deck</p>` : ''}
    ${d.derived_from_document_id ? html`<p class="callout">Working copy of “${d.src_title}”${d.opp_name ? ` for ${d.opp_name}` : ''}. Changes here never affect the master deck.</p>` : ''}
    <table><thead><tr><th>Version</th><th>File</th><th>Uploaded</th><th>SHA-256 checksum</th><th>Safety check</th><th>Used in submissions</th><th></th></tr></thead><tbody>
    ${vs.map((v) => html`<tr><td>v${v.version}${v.change_note ? html`<br><span class="muted">${v.change_note}</span>` : ''}</td><td>${v.filename} (${kb(v.size_bytes)})</td><td>${new Date(v.created_at).toISOString().slice(0, 16).replace('T', ' ')} UTC by ${v.display_name ?? '—'}</td>
      <td><code title="${v.sha256}">${v.sha256.slice(0, 16)}…</code></td><td>${v.scan_status === 'clean' ? 'Scanned: clean' : v.scan_status === 'not_scanned' ? 'Not scanned (no scanner configured)' : 'Quarantined'}</td><td>${v.used_in || '—'}</td>
      <td>${v.scan_status !== 'quarantined' ? html`<a href="/w/${ws.id}/documents/${d.id}/versions/${v.id}/download?t=${signDownload(req.user!.id, v.id)}">Download</a>` : ''}</td></tr>`)}
    </tbody></table>
    ${diff.length ? html`<details open><summary>What changed in the latest version</summary><ul>${diff.map((x) => html`<li>${x}</li>`)}</ul></details>` : ''}
    ${can(ws, 'fundraiser') ? html`<form method="post" action="/w/${ws.id}/documents/${d.id}/versions" enctype="multipart/form-data" class="card"><input type="hidden" name="_csrf" value="${req.csrfToken}">
      <h2 style="margin-top:0">Upload a new version</h2>
      <div class="field"><label for="file">File</label><input id="file" type="file" name="file" required></div>${field('What changed?', 'note', '')}<button>Upload new version</button></form>` : ''}
  `).toString());
}));

docRouter.post('/w/:ws/documents/:id/versions', ...W('fundraiser'), upload.single('file'), csrf, ah(async (req, res) => {
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const d = await one<any>(`SELECT kind FROM documents WHERE id=$1 AND workspace_id=$2`, [P(req).id, req.ws!.id]);
  if (!d) throw new HttpError(404, 'Not found');
  await storeUpload(req, req.file, d.kind === 'pitch_deck' ? ALLOWED.deck : ALLOWED.document, { documentId: P(req).id }, str(req.body.note, 500));
  flash(req, 'success', 'New version uploaded. Earlier versions are kept.');
  res.redirect(`/w/${req.ws!.id}/documents/${P(req).id}`);
}));

docRouter.get('/w/:ws/documents/:id/versions/:vid/download', ...W('viewer'), ah(async (req, res) => {
  const { id, vid } = P(req);
  if (!uuidOk(id) || !uuidOk(vid)) throw new HttpError(404, 'Not found');
  if (!verifyDownload(req.user!.id, vid, String(req.query.t ?? ''))) throw new HttpError(403, 'This download link has expired. Go back and click Download again.');
  const v = await one<any>(`SELECT * FROM document_versions WHERE id=$1 AND document_id=$2 AND workspace_id=$3`, [vid, id, req.ws!.id]);
  if (!v) throw new HttpError(404, 'Not found');
  if (v.scan_status === 'quarantined') throw new HttpError(403, 'This file is quarantined and cannot be downloaded.');
  const buf = await storage.get(v.storage_key);
  await audit({ actor: req.user!.id, workspace: req.ws!.id, action: 'document.download', objectType: 'document_version', objectId: v.id, ip: req.ip, meta: req.ws!.viaSupportGrant ? { support: true } : {} });
  res.setHeader('Content-Type', 'application/octet-stream'); // never render uploads inline
  res.setHeader('Content-Disposition', `attachment; filename="${v.filename.replace(/[^\w.\- ]/g, '_')}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(buf);
}));
