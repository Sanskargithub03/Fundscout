import { describe, it, expect, beforeAll } from 'vitest';
import { resetDb, makeUser, makeWorkspace, addMember, login } from './helpers.js';
import { one } from '../src/db.js';
import { profileCompleteness } from '../src/domain/completeness.js';

let ws: string;
beforeAll(async () => {
  await resetDb();
  const owner = await makeUser('owner@setup.invalid');
  const viewer = await makeUser('viewer@setup.invalid');
  ws = await makeWorkspace(owner, 'Setup Co');
  await addMember(ws, viewer, 'viewer');
});

describe('guided setup', () => {
  it('saves each step, converts lakh/crore amounts and fills completeness', async () => {
    const { agent, csrf } = await login('owner@setup.invalid');
    expect((await profileCompleteness(ws)).pct).toBe(0);
    const post = (step: number, body: Record<string, unknown>) => agent.post(`/w/${ws}/setup?step=${step}`).type('form').send({ _csrf: csrf, ...body });
    expect((await post(1, { description: 'Soil testing', sector: 'agritech', business_model: 'b2b', entity_type: 'private_limited' })).headers.location).toContain('step=2');
    await post(2, { stage: 'seed', all_india: '1', states: ['IN-MH', 'IN-XX'], incorporation_date: '2024-01-10', dpiit: 'yes', team_size: '6' });
    await post(3, { funding_types: ['grant', 'bogus'], target: '50', target_unit: 'lakh', revenue: '1.2', revenue_unit: 'crore', geo_scope: 'india_only' });
    const done = await post(4, { themes: 'agriculture' });
    expect(done.headers.location).toContain('/opportunities');
    const p = await one<any>(`SELECT * FROM startup_profiles WHERE workspace_id=$1`, [ws]);
    const pr = await one<any>(`SELECT * FROM funding_preferences WHERE workspace_id=$1`, [ws]);
    const rev = await one<any>(`SELECT value_num FROM profile_facts WHERE workspace_id=$1 AND key='revenue_annual' AND superseded_at IS NULL`, [ws]);
    expect(p.operating_geographies).toEqual(['IN', 'IN-MH']); // unknown state code dropped
    expect(pr.funding_types).toEqual(['grant']);
    expect(pr.stages).toEqual(['seed']);
    expect(Number(pr.target_amount)).toBe(5_000_000);
    expect(Number(rev.value_num)).toBe(12_000_000);
    expect((await profileCompleteness(ws)).pct).toBe(100);
  });

  it('viewers cannot use the setup', async () => {
    const { agent } = await login('viewer@setup.invalid');
    expect((await agent.get(`/w/${ws}/setup`)).status).toBe(403);
  });
});
