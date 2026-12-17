import net from 'node:net';
import JSZip from 'jszip';
import { config } from '../config.js';

export type FileKind = 'pdf' | 'pptx' | 'docx' | 'xlsx' | 'png' | 'jpeg' | 'csv' | 'txt';

const MIME: Record<FileKind, string> = {
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  png: 'image/png',
  jpeg: 'image/jpeg',
  csv: 'text/csv',
  txt: 'text/plain',
};

export const ALLOWED = {
  document: ['pdf', 'pptx', 'docx', 'xlsx', 'csv', 'txt', 'png', 'jpeg'] as FileKind[],
  deck: ['pdf', 'pptx'] as FileKind[],
  image: ['png', 'jpeg'] as FileKind[],
};

/** Detect file type from magic bytes (never trust the client-provided MIME type or extension alone). */
export async function sniff(buf: Buffer, filename: string): Promise<FileKind | null> {
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
    try {
      const zip = await JSZip.loadAsync(buf);
      const names = Object.keys(zip.files);
      if (names.some((n) => n.startsWith('ppt/'))) return 'pptx';
      if (names.some((n) => n.startsWith('word/'))) return 'docx';
      if (names.some((n) => n.startsWith('xl/'))) return 'xlsx';
    } catch { return null; }
    return null;
  }
  if ((ext === 'csv' || ext === 'txt') && isProbablyText(buf)) return ext as FileKind;
  return null;
}

function isProbablyText(buf: Buffer) {
  const sample = buf.subarray(0, 4096);
  for (const b of sample) if (b === 0) return false;
  return true;
}

export const mimeFor = (k: FileKind) => MIME[k];

export type ScanResult = { status: 'clean' | 'not_scanned' | 'quarantined'; detail?: string };

/** Malware scan via clamd INSTREAM when configured; also quarantines macro-enabled Office payloads. */
export async function scan(buf: Buffer, kind: FileKind): Promise<ScanResult> {
  if (kind === 'pptx' || kind === 'docx' || kind === 'xlsx') {
    try {
      const zip = await JSZip.loadAsync(buf);
      if (Object.keys(zip.files).some((n) => /vbaProject\.bin$/i.test(n))) return { status: 'quarantined', detail: 'Contains macros' };
    } catch { return { status: 'quarantined', detail: 'Corrupt archive' }; }
  }
  if (!config.clamdAddress) return { status: 'not_scanned' };
  const [host, portS] = config.clamdAddress.split(':');
  return new Promise<ScanResult>((resolve) => {
    const sock = net.createConnection({ host, port: Number(portS) });
    let resp = '';
    sock.setTimeout(30_000, () => { sock.destroy(); resolve({ status: 'quarantined', detail: 'Scanner timeout' }); });
    sock.on('connect', () => {
      sock.write('zINSTREAM\0');
      for (let i = 0; i < buf.length; i += 64 * 1024) {
        const chunk = buf.subarray(i, i + 64 * 1024);
        const len = Buffer.alloc(4); len.writeUInt32BE(chunk.length);
        sock.write(len); sock.write(chunk);
      }
      sock.write(Buffer.alloc(4));
    });
    sock.on('data', (d) => { resp += d.toString(); });
    sock.on('end', () => resolve(/OK\0?$/.test(resp.trim()) ? { status: 'clean' } : { status: 'quarantined', detail: resp.trim().slice(0, 200) }));
    sock.on('error', () => resolve({ status: 'quarantined', detail: 'Scanner unavailable' }));
  });
}

/** Strip path components and control characters from a user filename. */
export function cleanFilename(name: string) {
  const base = name.split(/[\\/]/).pop() ?? 'file';
  return base.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '_').slice(0, 180) || 'file';
}
