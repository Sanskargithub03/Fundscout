/**
 * First-start setup for a hosted (production) instance. Safe to run on every start:
 *  1. Applies database migrations.
 *  2. If the catalog is empty, loads the REAL researched catalog (no synthetic demo data): the starter schemes,
 *     the user's source list as unverified drafts, and the verification batches done so far.
 *  3. If ADMIN_EMAIL and ADMIN_PASSWORD are set and that account does not exist yet, creates it as platform admin.
 *     The admin must set up two-factor sign-in on first login. The password is never logged.
 */
import { spawnSync } from 'node:child_process';
import bcrypt from 'bcryptjs';
import { pool, one, q } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { applyCriteriaBatch } from './criteria-batch-1.js';
import { applySchemesBatch } from './catalog-batch-schemes.js';

const STEPS: string[][] = [
  ['scripts/seed-catalog.ts'],
  ['scripts/import-sources.ts', 'data/startup-funding-sources-india-200.xlsx', 'user-list-2026-12-17'],
  ['scripts/verify-batch-1.ts'],
  ['scripts/verify-batch-2.ts'],
  ['scripts/verify-batch-3.ts'],
];

async function main() {
  await migrate(false);
  const loaded = await one<any>(`SELECT count(*)::int AS n FROM catalog_imports`);
  if (loaded.n === 0) {
    console.log('bootstrap: empty catalog, loading the researched catalog');
    for (const s of STEPS) {
      const r = spawnSync(process.execPath, ['--import', 'tsx', ...s], { stdio: 'inherit', env: process.env });
      // Keep going so the site still starts; the log says what to re-run.
      if (r.status !== 0) { console.error(`bootstrap: step failed (${s[0]}); the app will start without it`); break; }
    }
  } else console.log(`bootstrap: catalog already loaded (${loaded.n} source rows)`);
  // Researched government schemes: added or refreshed on every start.
  try { const r = await applySchemesBatch(); console.log(`bootstrap: government schemes ${r.added} added, ${r.updated} refreshed`); }
  catch (e: any) { console.error(`bootstrap: government schemes not loaded (${e.message})`); }
  // Researched eligibility rules: replaced on every start so updates ship with a deploy.
  try { const r = await applyCriteriaBatch(); console.log(`bootstrap: eligibility rules ${r.rules} on ${r.records} records${r.missing.length ? `, not found: ${r.missing.join(', ')}` : ''}`); }
  catch (e: any) { console.error(`bootstrap: eligibility rules not loaded (${e.message})`); }

  const email = (process.env.ADMIN_EMAIL ?? '').trim().toLowerCase();
  const pw = process.env.ADMIN_PASSWORD ?? '';
  if (email && pw && pw.length < 12) console.error('bootstrap: ADMIN_PASSWORD is shorter than 12 characters, admin account NOT created. Set a longer one in the service Environment settings and redeploy.');
  else if (email && pw) {
    const ex = await one(`SELECT 1 FROM users WHERE email=$1`, [email]);
    if (!ex) {
      await q(`INSERT INTO users (email, display_name, password_hash, platform_role) VALUES ($1,$2,$3,'platform_admin')`,
        [email, 'Platform admin', await bcrypt.hash(pw, 12)]);
      console.log('bootstrap: admin account created (set up two-factor sign-in at first login)');
    }
  }
}

/** Aggregate sign-up numbers only (no names or emails), printed on each start for the operator. */
async function signupStats() {
  const r = await one<any>(`SELECT count(*)::int AS total,
      count(*) FILTER (WHERE platform_role='user')::int AS founders,
      count(*) FILTER (WHERE created_at > now() - interval '24 hours')::int AS last24h,
      max(created_at) FILTER (WHERE platform_role='user') AS latest
    FROM users`);
  const ws = await one<any>(`SELECT count(*)::int AS n FROM workspaces`);
  console.log(`stats: ${r.total} accounts (${r.founders} founder accounts), ${r.last24h} created in last 24h, latest founder sign-up ${r.latest ? new Date(r.latest).toISOString() : 'none'}, ${ws.n} startup workspaces`);
}

main().then(signupStats).then(() => pool.end()).catch((e) => { console.error(e.message); process.exit(1); });
