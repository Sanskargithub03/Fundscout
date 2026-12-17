import 'dotenv/config';

function req(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === '' || v.startsWith('CHANGE_ME')) {
    throw new Error(`Missing required environment variable ${name}. See .env.example.`);
  }
  return v;
}

const isTest = process.env.NODE_ENV === 'test';

export const config = {
  env: process.env.NODE_ENV ?? 'development',
  isProd: process.env.NODE_ENV === 'production',
  isTest,
  port: Number(process.env.PORT ?? 3000),
  baseUrl: process.env.APP_BASE_URL || process.env.RENDER_EXTERNAL_URL || 'http://localhost:3000',
  databaseUrl: isTest ? req('TEST_DATABASE_URL', process.env.DATABASE_URL?.replace(/\/fundscout$/, '/fundscout_test')) : req('DATABASE_URL'),
  sessionSecret: req('SESSION_SECRET'),
  dataKeyHex: req('DATA_ENCRYPTION_KEY'),
  downloadKey: req('DOWNLOAD_SIGNING_KEY'),
  storageDriver: process.env.STORAGE_DRIVER ?? 'local',
  storageDir: isTest ? './storage-test' : process.env.STORAGE_DIR ?? './storage',
  maxUploadBytes: Number(process.env.MAX_UPLOAD_MB ?? 20) * 1024 * 1024,
  clamdAddress: process.env.CLAMD_ADDRESS || '',
  aiProvider: process.env.AI_PROVIDER || '',
  anthropicKey: process.env.ANTHROPIC_API_KEY || '',
  anthropicModel: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
  fetchUserAgent: process.env.FETCH_USER_AGENT ?? 'FundScoutBot/0.1',
  fetchMaxBytes: Number(process.env.FETCH_MAX_BYTES ?? 2_000_000),
  fetchTimeoutMs: Number(process.env.FETCH_TIMEOUT_MS ?? 10_000),
  requireAdminMfa: (process.env.REQUIRE_ADMIN_MFA ?? 'true') !== 'false',
};

/** 32-byte data key: 64 hex characters, or base64 of 32 bytes (the format hosting platforms such as Render generate). */
export const dataKey: Buffer = (() => {
  const v = config.dataKeyHex.trim();
  if (/^[0-9a-f]{64}$/i.test(v)) return Buffer.from(v, 'hex');
  const b = /^[A-Za-z0-9+/_-]{43}={0,1}$/.test(v) ? Buffer.from(v.replace(/-/g, '+').replace(/_/g, '/'), 'base64') : Buffer.alloc(0);
  if (b.length === 32) return b;
  throw new Error('DATA_ENCRYPTION_KEY must be 32 bytes: 64 hex characters or 44 base64 characters.');
})();
