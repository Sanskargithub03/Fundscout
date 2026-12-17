import { describe, it, expect, beforeAll } from 'vitest';
import { resetDb, makeUser, makeWorkspace, addMember, login } from './helpers.js';
import { one, q } from '../src/db.js';
import { currentYear } from '../src/domain/applied.js';

let ws: string, opp: string;
const Y = currentYear();
beforeAll(async () => {
  await resetDb();
  const owner = await makeUser('owner@applied.invalid');
  const viewer = await makeUser('viewer@applied.invalid');
  ws = await makeWorkspace(owner, 'Applied Co');
  await addMember(ws, viewer, 'viewer');
  opp = (await one<any>(`INSERT INTO opportunities (name, lead_type, category, review_state) VALUES ('Zeta Grant Call', 'open_call', 'grant', 'published') RETURNING id`)).id;
});

describe('already applied', () => {
  it('hides this-year applications from the finder, tracks them, and undo restores', async () => {
    const { agent, csrf } = await login('owner@applied.invalid');
    expect((await agent.get(`/w/${ws}/opportunities`)).text).toContain('Zeta Grant Call');
    const r = await agent.post(`/w/${ws}/opportunities/${opp}/applied`).type('form').send({ _csrf: csrf, year: String(Y), back: `/w/${ws}/opportunities?tab=all` });
    expect(r.headers.location).toBe(`/w/${ws}/opportunities?tab=all`);
    const list = await agent.get(`/w/${ws}/opportunities`);
    expect(list.text).not.toContain('Zeta Grant Call');
    expect(list.text).toContain(`1 already applied in ${Y} hidden`);
    expect((await agent.get(`/w/${ws}/opportunities?applied=1`)).text).toContain('Zeta Grant Call');
    const a = await one<any>(`SELECT * FROM applications WHERE workspace_id=$1 AND opportunity_id=$2`, [ws, opp]);
    expect(a.status).toBe('submitted');
    expect(a.applied_year).toBe(Y);
    expect((await agent.get(`/w/${ws}/applications`)).text).toContain('Zeta Grant Call');
    await agent.post(`/w/${ws}/opportunities/${opp}/applied/undo`).type('form').send({ _csrf: csrf });
    expect(await one(`SELECT id FROM applications WHERE workspace_id=$1`, [ws])).toBeUndefined();
    expect((await agent.get(`/w/${ws}/opportunities`)).text).toContain('Zeta Grant Call');
  });

  it('a past-year application stays recommended with a label, and keeps a tracked application', async () => {
    const { agent, csrf } = await login('owner@applied.invalid');
    await agent.post(`/w/${ws}/applications`).type('form').send({ _csrf: csrf, opportunity_id: opp });
    await agent.post(`/w/${ws}/opportunities/${opp}/applied`).type('form').send({ _csrf: csrf, year: String(Y - 1) });
    const list = await agent.get(`/w/${ws}/opportunities`);
    expect(list.text).toContain('Zeta Grant Call');
    expect(list.text).toContain(`You applied in ${Y - 1}`);
    await agent.post(`/w/${ws}/opportunities/${opp}/applied/undo`).type('form').send({ _csrf: csrf });
    const a = await one<any>(`SELECT * FROM applications WHERE workspace_id=$1`, [ws]);
    expect(a).toBeTruthy(); // the user's own tracked application is kept
    expect(a.applied_year).toBeNull();
  });

  it('rejects odd years, outside back links and viewers', async () => {
    const { agent, csrf } = await login('owner@applied.invalid');
    expect((await agent.post(`/w/${ws}/opportunities/${opp}/applied`).type('form').send({ _csrf: csrf, year: '1990' })).status).toBe(400);
    const r = await agent.post(`/w/${ws}/opportunities/${opp}/applied`).type('form').send({ _csrf: csrf, year: String(Y), back: 'https://evil.example/' });
    expect(r.headers.location).toBe(`/w/${ws}/opportunities/${opp}`);
    await q(`DELETE FROM applications WHERE workspace_id=$1`, [ws]);
    const v = await login('viewer@applied.invalid');
    expect((await v.agent.post(`/w/${ws}/opportunities/${opp}/applied`).type('form').send({ _csrf: v.csrf, year: String(Y) })).status).toBe(403);
  });
});
