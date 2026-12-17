import crypto from 'node:crypto';
import { config } from '../config.js';

const key = Buffer.from(config.dataKeyHex, 'hex');

/** AES-256-GCM. Output: 12-byte IV | 16-byte tag | ciphertext */
export function encryptBuffer(plain: Buffer): Buffer {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]);
}

export function decryptBuffer(blob: Buffer): Buffer {
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(blob.subarray(28)), d.final()]);
}

export const encryptString = (s: string) => encryptBuffer(Buffer.from(s, 'utf8')).toString('base64');
export const decryptString = (s: string) => decryptBuffer(Buffer.from(s, 'base64')).toString('utf8');

export const sha256 = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');

/** Short-lived, HMAC-signed download token bound to user + object. */
export function signDownload(userId: string, versionId: string, ttlSeconds = 300): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `${userId}.${versionId}.${exp}`;
  const sig = crypto.createHmac('sha256', config.downloadKey).update(payload).digest('base64url');
  return `${exp}.${sig}`;
}

export function verifyDownload(userId: string, versionId: string, token: string): boolean {
  const [expS, sig] = token.split('.');
  const exp = Number(expS);
  if (!exp || !sig || exp < Date.now() / 1000) return false;
  const expected = crypto.createHmac('sha256', config.downloadKey).update(`${userId}.${versionId}.${exp}`).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export const randomToken = (n = 32) => crypto.randomBytes(n).toString('base64url');
