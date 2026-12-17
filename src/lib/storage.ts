import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { encryptBuffer, decryptBuffer } from './crypto.js';

/** Private object storage. Objects are encrypted at rest with AES-256-GCM before they touch disk. */
export interface ObjectStore {
  put(prefix: string, data: Buffer): Promise<string>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
  deletePrefix(prefix: string): Promise<void>;
}

class LocalEncryptedStore implements ObjectStore {
  constructor(private root: string) {}
  private resolve(key: string) {
    if (!/^[a-z0-9/_-]+$/i.test(key) || key.includes('..')) throw new Error('invalid storage key');
    return path.join(this.root, key);
  }
  async put(prefix: string, data: Buffer) {
    const key = `${prefix}/${crypto.randomUUID()}`;
    const p = this.resolve(key);
    await fs.mkdir(path.dirname(p), { recursive: true, mode: 0o700 });
    await fs.writeFile(p, encryptBuffer(data), { mode: 0o600 });
    return key;
  }
  async get(key: string) { return decryptBuffer(await fs.readFile(this.resolve(key))); }
  async delete(key: string) { await fs.rm(this.resolve(key), { force: true }); }
  async deletePrefix(prefix: string) { await fs.rm(this.resolve(prefix), { recursive: true, force: true }); }
}

// S3 extension point: implement ObjectStore with SSE-KMS, a private bucket (Block Public Access on), and
// presigned GET URLs of <= 5 minutes. Not bundled to avoid an unused AWS SDK dependency in the MVP.
export const storage: ObjectStore = (() => {
  if (config.storageDriver !== 'local') throw new Error(`STORAGE_DRIVER=${config.storageDriver} is not implemented in this MVP; use "local".`);
  return new LocalEncryptedStore(path.resolve(config.storageDir));
})();
