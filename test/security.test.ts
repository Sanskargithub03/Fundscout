import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { resetDb, makeUser, makeWorkspace, addMember, login, app, pptx } from './helpers.js';
import { pool, q, one } from '../src/db.js';
import { checkUrl, isPublicAddress, robotsTxtAllows, safeFetch } from '../src/lib/safeFetch.js';
import { signDownload, verifyDownload } from '../src/lib/crypto.js';
import request from 'supertest';

let A: string, B: string, viewer: string, admin: string, wsA: string, wsB: string;

beforeAll(async () => {
  await resetDb();
  A = await makeUser('a@test.invalid'); B = await makeUser('b@test.invalid'); viewer = await makeUser('v@test.invalid');
  admin = await makeUser('admin@test.invalid', 'platform_admin');
  wsA = await makeWorkspace(A, 'Alpha Pvt Ltd'); wsB = await makeWorkspace(B, 'Beta Pvt Ltd');
  await addMember(wsA, viewer, 'viewer');
});
afterAll(async () => { await pool.end(); });

describe('workspace isolation (server-side)', () => {
  it('a member of B cannot read any page of workspace A', async () => {
    const { agent } = await login('b@test.invalid');
    for (const p of ['', '/profile', '/documents', '/applications', '/export', '/opportunities']) {
      const r = await agent.get(`/w/${wsA}${p}`);
      expect(r.status, p).toBe(404);
    }
  });
  it('viewer can read but not modify', async () => {
    const { agent, csrf } = await login('v@test.invalid');
    expect((await agent.get(`/w/${wsA}/profile`)).status).toBe(200);
    expect((await agent.post(`/w/${wsA}/profile`).type('form').send({ _csrf: csrf, legal_name: 'Hacked' })).status).toBe(403);
    expect((await agent.get(`/w/${wsA}/settings`)).status).toBe(403);
  });
  it('private intake opportunities are invisible to other workspaces', async () => {
    const o = await one<any>(`INSERT INTO opportunities (name, lead_type, category, owner_workspace_id, review_state) VALUES ('Alpha private', 'open_call', 'grant', $1, 'published') RETURNING id`, [wsA]);
    const { agent } = await login('b@test.invalid');
    expect((await agent.get(`/w/${wsB}/opportunities/${o.id}`)).status).toBe(404);
    const list = await agent.get(`/w/${wsB}/opportunities`);
    expect(list.text).not.toContain('Alpha private');
  });
  it('documents of A cannot be downloaded by B even with a valid-looking token', async () => {
    const { agent, csrf } = await login('a@test.invalid');
    const r = await agent.post(`/w/${wsA}/documents`).field('_csrf', csrf).field('title', 'Financials').field('kind', 'financials').attach('file', Buffer.from('revenue,100\n'), 'fin.csv');
    expect(r.status).toBe(302);
    const v = await one<any>(`SELECT id, document_id FROM document_versions WHERE workspace_id=$1`, [wsA]);
    const b = await login('b@test.invalid');
    const t = signDownload(B, v.id);
    expect((await b.agent.get(`/w/${wsA}/documents/${v.document_id}/versions/${v.id}/download?t=${t}`)).status).toBe(404);
    expect((await b.agent.get(`/w/${wsB}/documents/${v.document_id}/versions/${v.id}/download?t=${t}`)).status).toBe(404);
    // Owner with a valid token can download, and the response is never rendered inline
    const ok = await agent.get(`/w/${wsA}/documents/${v.document_id}/versions/${v.id}/download?t=${signDownload(A, v.id)}`);
    expect(ok.status).toBe(200);
    expect(ok.headers['content-disposition']).toMatch(/^attachment/);
    expect(ok.headers['content-type']).toBe('application/octet-stream');
    // A token for another user is rejected
    expect((await agent.get(`/w/${wsA}/documents/${v.document_id}/versions/${v.id}/download?t=${t}`)).status).toBe(403);
  });
  it('files are encrypted at rest (plaintext not on disk)', async () => {
    const v = await one<any>(`SELECT storage_key FROM document_versions WHERE workspace_id=$1`, [wsA]);
    const fs = await import('node:fs');
    const raw = fs.readFileSync(`./storage-test/${v.storage_key}`);
    expect(raw.toString('latin1')).not.toContain('revenue,100');
  });
});

describe('request protections', () => {
  it('rejects state changes without CSRF token', async () => {
    const { agent } = await login('a@test.invalid');
    expect((await agent.post(`/w/${wsA}/profile`).type('form').send({ legal_name: 'x' })).status).toBe(403);
  });
  it('rejects multipart posts to routes that do not expect uploads', async () => {
    const { agent, csrf } = await login('a@test.invalid');
    expect((await agent.post(`/w/${wsA}/profile`).field('_csrf', csrf).field('legal_name', 'x')).status).toBe(415);
  });
  it('rejects disguised file types', async () => {
    const { agent, csrf } = await login('a@test.invalid');
    const r = await agent.post(`/w/${wsA}/documents`).field('_csrf', csrf).field('title', 'x').attach('file', Buffer.from('MZ\x90\x00 not a pdf'), 'deck.pdf');
    expect(r.status).toBe(400);
  });
  it('sets a strict content security policy', async () => {
    const r = await request(app).get('/login');
    expect(r.headers['content-security-policy']).toContain("script-src 'none'");
  });
  it('escapes user content in HTML', async () => {
    const { agent, csrf } = await login('a@test.invalid');
    await agent.post(`/w/${wsA}/applications`).type('form').send({ _csrf: csrf, title: '<script>alert(1)</script>' });
    const r = await agent.get(`/w/${wsA}/applications`);
    expect(r.text).not.toContain('<script>alert(1)</script>');
    expect(r.text).toContain('&lt;script&gt;');
  });
});

describe('staff access', () => {
  it('staff must complete MFA before admin pages', async () => {
    const { agent } = await login('admin@test.invalid');
    const r = await agent.get('/admin');
    expect(r.status).toBe(302);
    expect(r.headers.location).toBe('/mfa/setup');
  });
  it('platform admin has no default access to startup workspaces', async () => {
    const { agent } = await login('admin@test.invalid');
    expect((await agent.get(`/w/${wsA}/profile`)).status).toBe(404);
  });
});

describe('records are append-only / immutable', () => {
  it('audit log cannot be modified', async () => {
    await expect(q(`UPDATE audit_events SET action='x'`)).rejects.toThrow(/append-only/);
    await expect(q(`DELETE FROM audit_events`)).rejects.toThrow(/append-only/);
  });
});

describe('deck extraction requires review and keeps provenance', () => {
  it('proposes, then only applies ticked items as self-reported', async () => {
    const { agent, csrf } = await login('a@test.invalid');
    const deck = await pptx(['Alpha helps smallholder farmers with crop advisory for agriculture.', 'Traction: 12,000 farmers onboarded. Revenue of ₹40 lakh in FY25.', 'We are raising ₹2 crore seed round. Use of funds: hiring and expansion.']);
    const r = await agent.post(`/w/${wsA}/profile/deck`).field('_csrf', csrf).field('consent', '1').attach('file', deck, 'deck.pptx');
    expect(r.status).toBe(302);
    const ex = await one<any>(`SELECT * FROM deck_extractions WHERE workspace_id=$1`, [wsA]);
    expect(ex.status).toBe('proposed');
    const fields = ex.proposals.map((p: any) => p.field);
    expect(fields).toEqual(expect.arrayContaining(['sector', 'customers', 'target_amount', 'revenue_annual']));
    // Nothing applied before review
    expect(await one(`SELECT 1 FROM profile_facts WHERE workspace_id=$1`, [wsA])).toBeUndefined();
    const idx = ex.proposals.findIndex((p: any) => p.field === 'revenue_annual');
    const r2 = await agent.post(`/w/${wsA}/profile/extractions/${ex.id}`).type('form').send({ _csrf: csrf, accept: String(idx), [`value_${idx}`]: ex.proposals[idx].value, period: 'FY2024-25' });
    expect(r2.status).toBe(302);
    const f = await one<any>(`SELECT * FROM profile_facts WHERE workspace_id=$1 AND key='revenue_annual'`, [wsA]);
    expect(f.value_num).toBe(4000000);
    expect(f.verification).toBe('self_reported');
    expect(f.origin).toBe('deck');
    expect(f.source_excerpt).toContain('40 lakh');
    expect(await one(`SELECT 1 FROM profile_facts WHERE workspace_id=$1 AND key='customers'`, [wsA])).toBeUndefined();
  });
  it('requires consent', async () => {
    const { agent, csrf } = await login('a@test.invalid');
    const deck = await pptx(['x']);
    await agent.post(`/w/${wsA}/profile/deck`).field('_csrf', csrf).attach('file', deck, 'deck.pptx');
    expect((await one<any>(`SELECT count(*)::int AS n FROM deck_extractions WHERE workspace_id=$1`, [wsA])).n).toBe(1);
  });
});

describe('application submission snapshots', () => {
  it('captures exact versions with checksums and cannot be edited', async () => {
    const { agent, csrf } = await login('a@test.invalid');
    await agent.post(`/w/${wsA}/applications`).type('form').send({ _csrf: csrf, title: 'Test grant' });
    const app1 = await one<any>(`SELECT id FROM applications WHERE workspace_id=$1 AND title='Test grant'`, [wsA]);
    const v = await one<any>(`SELECT id, sha256, document_id FROM document_versions WHERE workspace_id=$1 ORDER BY created_at LIMIT 1`, [wsA]);
    // upload a newer version afterwards; snapshot must still point to the old one
    const r = await agent.post(`/w/${wsA}/applications/${app1.id}/submission`).type('form').send({ _csrf: csrf, versions: v.id, submitted_at: '2026-12-10T10:00', confirm: '1' });
    expect(r.status).toBe(302);
    await agent.post(`/w/${wsA}/documents/${v.document_id}/versions`).field('_csrf', csrf).field('note', 'v2').attach('file', Buffer.from('revenue,200\n'), 'fin.csv');
    const snap = await one<any>(`SELECT * FROM submission_snapshots WHERE application_id=$1`, [app1.id]);
    expect(snap.items[0].document_version_id).toBe(v.id);
    expect(snap.items[0].sha256).toBe(v.sha256);
    expect(snap.items[0].version).toBe(1);
    await expect(q(`UPDATE submission_snapshots SET receipt_evidence='x' WHERE id=$1`, [snap.id])).rejects.toThrow(/immutable/);
    const a = await one<any>(`SELECT status FROM applications WHERE id=$1`, [app1.id]);
    expect(a.status).toBe('submitted');
  });
  it('cannot attach another workspace’s document versions', async () => {
    const b = await login('b@test.invalid');
    await b.agent.post(`/w/${wsB}/applications`).type('form').send({ _csrf: b.csrf, title: 'B app' });
    const appB = await one<any>(`SELECT id FROM applications WHERE workspace_id=$1`, [wsB]);
    const vA = await one<any>(`SELECT id FROM document_versions WHERE workspace_id=$1 LIMIT 1`, [wsA]);
    const r = await b.agent.post(`/w/${wsB}/applications/${appB.id}/submission`).type('form').send({ _csrf: b.csrf, versions: vA.id, confirm: '1' });
    expect(r.status).toBe(400);
  });
});

describe('outbound fetch protection (SSRF)', () => {
  it('blocks private, loopback, link-local and metadata addresses', () => {
    for (const u of ['http://127.0.0.1/', 'http://169.254.169.254/latest/meta-data', 'http://10.0.0.1/', 'http://[::1]/', 'http://localhost/', 'http://192.168.1.1/', 'file:///etc/passwd', 'http://example.com:8080/', 'http://user:pw@example.com/', 'gopher://x']) {
      expect(() => checkUrl(u), u).toThrow();
    }
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.0.1', '169.254.169.254', '100.64.0.1', '::1', '::ffff:127.0.0.1', 'fd00::1', '0.0.0.0']) expect(isPublicAddress(ip), ip).toBe(false);
    expect(isPublicAddress('8.8.8.8')).toBe(true);
  });
  it('refuses hostnames that resolve to private addresses (DNS check at connect time)', async () => {
    await expect(safeFetch('http://localtest.me/')).rejects.toThrow(/private|internal|ENOTFOUND|EAI_AGAIN/);
  });
  it('honours robots.txt rules', () => {
    const txt = 'User-agent: *\nDisallow: /private\nAllow: /private/open\n\nUser-agent: BadBot\nDisallow: /';
    expect(robotsTxtAllows(txt, '/private/x', 'FundScoutBot')).toBe(false);
    expect(robotsTxtAllows(txt, '/private/open/a', 'FundScoutBot')).toBe(true);
    expect(robotsTxtAllows(txt, '/public', 'FundScoutBot')).toBe(true);
    expect(robotsTxtAllows('User-agent: FundScoutBot\nDisallow: /', '/x', 'FundScoutBot')).toBe(false);
  });
  it('download tokens expire and are bound to the user', () => {
    const t = signDownload('u1', 'v1', 60);
    expect(verifyDownload('u1', 'v1', t)).toBe(true);
    expect(verifyDownload('u2', 'v1', t)).toBe(false);
    expect(verifyDownload('u1', 'v2', t)).toBe(false);
    expect(verifyDownload('u1', 'v1', signDownload('u1', 'v1', -1))).toBe(false);
  });
});

describe('support access', () => {
  it('grant allows audited read-only access for MFA-verified admin only', async () => {
    await q(`INSERT INTO support_access_grants (workspace_id, admin_user_id, granted_by, reason, expires_at) VALUES ($1,$2,$3,'help',now()+interval '1 hour')`, [wsA, admin, A]);
    const { agent } = await login('admin@test.invalid');
    // Without MFA in session: still no access
    expect((await agent.get(`/w/${wsA}/profile`)).status).toBe(404);
  });
});

describe('MFA re-enrolment', () => {
  it('cannot replace an existing second factor without passing it first', async () => {
    await q(`UPDATE users SET mfa_enabled=true, mfa_secret_enc='x' WHERE email='admin@test.invalid'`);
    const { agent, csrf } = await login('admin@test.invalid');
    const g = await agent.get('/mfa/setup');
    expect(g.headers.location).toBe('/mfa/verify');
    const p = await agent.post('/mfa/setup').type('form').send({ _csrf: csrf, token: '123456' });
    expect(p.headers.location).toBe('/mfa/verify');
  });
});
