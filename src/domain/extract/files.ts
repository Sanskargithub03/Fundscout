import JSZip from 'jszip';
import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FileKind } from '../../lib/uploads.js';

/** Extract text per page (PDF) or per slide (PPTX). */
export async function extractPages(buf: Buffer, kind: FileKind): Promise<string[]> {
  if (kind === 'pdf') {
    const pages: string[] = [];
    await pdfParse(buf, {
      pagerender: async (pageData: any) => {
        const tc = await pageData.getTextContent();
        const t = tc.items.map((i: any) => i.str).join(' ');
        pages.push(t);
        return t;
      },
    });
    return pages;
  }
  if (kind === 'pptx') {
    const zip = await JSZip.loadAsync(buf);
    const slides = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
      .sort((a, b) => Number(a.match(/(\d+)\.xml$/)![1]) - Number(b.match(/(\d+)\.xml$/)![1]));
    const out: string[] = [];
    for (const s of slides) {
      const xml = await zip.files[s].async('string');
      out.push([...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join(' ').replace(/&amp;/g, '&'));
    }
    return out;
  }
  return [];
}

function decodeImage(buf: Buffer, kind: FileKind): { data: Uint8ClampedArray; width: number; height: number } | null {
  try {
    if (kind === 'png') { const p = PNG.sync.read(buf); return { data: new Uint8ClampedArray(p.data), width: p.width, height: p.height }; }
    if (kind === 'jpeg') { const j = jpeg.decode(buf, { useTArray: true, maxMemoryUsageInMB: 256 }); return { data: new Uint8ClampedArray(j.data), width: j.width, height: j.height }; }
  } catch { return null; }
  return null;
}

/** Decode a QR code locally. The destination is shown to the user; it is never opened automatically. */
export function decodeQr(buf: Buffer, kind: FileKind): string[] {
  const img = decodeImage(buf, kind);
  if (!img) return [];
  const r = jsQR(img.data, img.width, img.height);
  return r?.data ? [r.data] : [];
}

/** OCR via a locally installed tesseract binary, if present. Returns null when OCR is unavailable. */
export async function ocrImage(buf: Buffer): Promise<string | null> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fs-ocr-'));
  const f = path.join(dir, 'img');
  try {
    await fs.writeFile(f, buf, { mode: 0o600 });
    return await new Promise<string | null>((resolve) => {
      execFile('tesseract', [f, 'stdout'], { timeout: 30_000, maxBuffer: 2_000_000 }, (err, stdout) => resolve(err ? null : stdout));
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
