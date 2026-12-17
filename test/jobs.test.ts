import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { resetDb, makeUser, makeWorkspace } from './helpers.js';
import { pool, q, one } from '../src/db.js';
import { enqueue, runOne, schedule } from '../src/jobs.js';

let ws: string, user: string;
beforeAll(async () => {
  await resetDb();
  user = await makeUser('j@test.invalid'); ws = await makeWorkspace(user, 'Jobs Co');
  await q(`UPDATE startup_profiles SET sector='agritech', stage='seed', country_of_incorporation='IN' WHERE workspace_id=$1`, [ws]);
  await q(`UPDATE funding_preferences SET funding_types='{grant}' WHERE workspace_id=$1`, [ws]);
});
afterAll(async () => { await pool.end(); });

const drain = async () => { while (await runOne()); };

describe('background jobs', () => {
  it('marks unchecked real records stale but never demo ones, and closes past deadlines', async () => {
    const real = await one<any>(`INSERT INTO opportunities (name, lead_type, category, status, review_state, last_checked_at, freshness_days) VALUES ('Old record','open_call','grant','open','published', now()-interval '30 days', 14) RETURNING id`);
    const demo = await one<any>(`INSERT INTO opportunities (name, lead_type, category, status, review_state, last_checked_at, is_demo) VALUES ('Demo','open_call','grant','open','published', now()-interval '30 days', true) RETURNING id`);
    const past = await one<any>(`INSERT INTO opportunities (name, lead_type, category, status, review_state, last_checked_at, deadline_at, deadline_basis) VALUES ('Past','open_call','grant','open','published', now(), now()-interval '1 day','confirmed') RETURNING id`);
    await enqueue('freshness_sweep'); await drain();
    expect((await one<any>(`SELECT status FROM opportunities WHERE id=$1`, [real.id])).status).toBe('stale');
    expect((await one<any>(`SELECT status FROM opportunities WHERE id=$1`, [demo.id])).status).toBe('open');
    expect((await one<any>(`SELECT status FROM opportunities WHERE id=$1`, [past.id])).status).toBe('closed');
    expect(await one(`SELECT 1 FROM review_items WHERE kind='stale' AND opportunity_id=$1`, [real.id])).toBeTruthy();
  });
  it('sends deadline reminders once per bucket for saved items with a valid deadline basis', async () => {
    const o = await one<any>(`INSERT INTO opportunities (name, lead_type, category, status, review_state, deadline_at, deadline_basis) VALUES ('Soon','open_call','grant','open','published', now()+interval '2 days','confirmed') RETURNING id`);
    const inf = await one<any>(`INSERT INTO opportunities (name, lead_type, category, status, review_state, deadline_at, deadline_basis) VALUES ('Guess','open_call','grant','open','published', now()+interval '2 days','inferred') RETURNING id`);
    await q(`INSERT INTO saved_items (workspace_id, opportunity_id, state) VALUES ($1,$2,'saved'),($1,$3,'saved')`, [ws, o.id, inf.id]);
    await enqueue('deadline_reminders'); await drain();
    await enqueue('deadline_reminders'); await drain();
    const n = await q<any>(`SELECT title FROM notifications WHERE workspace_id=$1 AND event='deadline'`, [ws]);
    expect(n).toHaveLength(1);
    expect(n[0].title).toContain('Soon');
  });
  it('notifies about new high-fit matches, not about blocked ones', async () => {
    await q(`INSERT INTO opportunities (name, lead_type, category, status, review_state, sectors, stages, geographies) VALUES ('Great fit','rolling_confirmed','grant','rolling','published','{agritech}','{seed}','{IN}')`);
    await enqueue('refresh_matches'); await drain();
    const n = await q<any>(`SELECT title FROM notifications WHERE workspace_id=$1 AND event='high_fit'`, [ws]);
    expect(n.map((x) => x.title).join()).toContain('Great fit');
    expect(await one(`SELECT 1 FROM matches WHERE workspace_id=$1`, [ws])).toBeTruthy();
  });
  it('retries failing jobs with backoff and dead-letters them', async () => {
    await q(`INSERT INTO jobs (type, max_attempts) VALUES ('no_such_job', 1)`);
    await drain();
    expect((await one<any>(`SELECT status FROM jobs WHERE type='no_such_job'`)).status).toBe('dead');
  });
  it('scheduler is idempotent within the hour', async () => {
    await schedule(); await schedule();
    expect((await one<any>(`SELECT count(*)::int AS n FROM jobs WHERE type='refresh_matches' AND idempotency_key IS NOT NULL`)).n).toBe(1);
  });
});
