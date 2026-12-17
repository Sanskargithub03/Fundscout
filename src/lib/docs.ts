import type { Request } from 'express';
import multer from 'multer';
import { q, one, Q, pool } from '../db.js';
import { config } from '../config.js';
import { storage } from './storage.js';
import { sniff, scan, mimeFor, cleanFilename, FileKind } from './uploads.js';
import { sha256 } from './crypto.js';
import { audit } from './audit.js';
import { HttpError } from './http.js';
import { extractPages } from '../domain/extract/files.js';

export const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadBytes, files: 1, fields: 50 } });

export type StoredVersion = { id: string; document_id: string; version: number; filename: string; sha256: string; scan_status: string; kind: FileKind };

/** Validate, scan, encrypt and store an uploaded file as a new version of a (new or existing) document. */
export async function storeUpload(
  req: Request,
  file: Express.Multer.File | undefined,
  allowed: FileKind[],
  doc: { documentId?: string; title?: string; kind?: string; isMaster?: boolean; derivedFrom?: { documentId: string; versionId: string }; opportunityId?: string | null },
  changeNote: string | null,
  c: Q = pool,
): Promise<StoredVersion> {
  if (!file) throw new HttpError(400, 'Please choose a file to upload.');
  const ws = req.ws!.id;
  const kind = await sniff(file.buffer, file.originalname);
  if (!kind || !allowed.includes(kind)) throw new HttpError(400, `That file type is not accepted here. Allowed: ${allowed.join(', ').toUpperCase()}.`);
  const sc = await scan(file.buffer, kind);
  const key = await storage.put(`ws/${ws}/docs`, file.buffer);
  let text: string | null = null;
  if (sc.status !== 'quarantined' && (kind === 'pdf' || kind === 'pptx')) {
    try { text = JSON.stringify(await extractPages(file.buffer, kind)); } catch { text = null; }
  }
  let documentId = doc.documentId;
  if (documentId) {
    const d = await one(`SELECT id FROM documents WHERE id=$1 AND workspace_id=$2`, [documentId, ws], c);
    if (!d) throw new HttpError(404, 'Document not found.');
  } else {
    if (doc.isMaster) await q(`UPDATE documents SET is_master_deck=false WHERE workspace_id=$1 AND is_master_deck`, [ws], c);
    const d = await one<{ id: string }>(`INSERT INTO documents (workspace_id, title, kind, is_master_deck, derived_from_document_id, derived_from_version_id, opportunity_id, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [ws, doc.title ?? cleanFilename(file.originalname), doc.kind ?? 'other', !!doc.isMaster, doc.derivedFrom?.documentId ?? null, doc.derivedFrom?.versionId ?? null, doc.opportunityId ?? null, req.user!.id], c);
    documentId = d!.id;
  }
  const v = await one<StoredVersion>(`INSERT INTO document_versions (document_id, workspace_id, version, storage_key, filename, mime, size_bytes, sha256, scan_status, change_note, extracted_text, uploaded_by)
    VALUES ($1,$2,(SELECT coalesce(max(version),0)+1 FROM document_versions WHERE document_id=$1),$3,$4,$5,$6,$7,$8,$9,$10,$11)
    RETURNING id, document_id, version, filename, sha256, scan_status`,
    [documentId, ws, key, cleanFilename(file.originalname), mimeFor(kind), file.size, sha256(file.buffer), sc.status, changeNote, text, req.user!.id], c);
  await audit({ actor: req.user!.id, workspace: ws, action: 'document.upload', objectType: 'document_version', objectId: v!.id, meta: { scan: sc.status, kind }, ip: req.ip }, c);
  return { ...v!, kind };
}

export function pagesOf(extracted: string | null): string[] {
  if (!extracted) return [];
  try { const p = JSON.parse(extracted); return Array.isArray(p) ? p.map(String) : []; } catch { return []; }
}
