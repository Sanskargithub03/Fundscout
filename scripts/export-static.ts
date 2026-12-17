/**
 * Builds a read-only, single-file snapshot of the app for sharing (dist-static/index.html).
 * It signs in as the synthetic demo founder and demo curator, crawls their pages,
 * and stitches them into one HTML file where every page is a #section.
 * Nothing is submitted; forms in the snapshot do nothing.
 *
 *   SEED_PASSWORD=... npx tsx scripts/export-static.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { verify as _v, generate } from 'otplib';
import { createApp } from '../src/server.js';
import { one, pool } from '../src/db.js';
import { decryptString } from '../src/lib/crypto.js';

void _v;
const PASSWORD = process.env.SEED_PASSWORD ?? 'demo-password-123';
const app = createApp();
const OUT = path.resolve('dist-static');

type Page = { id: string; title: string; body: string; group: 'founder' | 'curator' | 'public' };
const pages = new Map<string, Page>();

function idFor(url: string) {
  const u = url.replace(/^\/w\/[0-9a-f-]{36}/, '').replace(/^\//, '') || 'dashboard';
  return 'p-' + u.replace(/[?=&/]+/g, '-').replace(/[^a-zA-Z0-9-]/g, '').replace(/-+$/, '').slice(0, 90);
}

async function signIn(email: string) {
  const agent = request.agent(app);
  const lp = await agent.get('/login');
  let csrf = /name="_csrf" value="([^"]+)"/.exec(lp.text)![1];
  const r = await agent.post('/login').type('form').send({ _csrf: csrf, email, password: PASSWORD });
  if (r.status !== 302) throw new Error(`login failed for ${email}`);
  if (r.headers.location === '/mfa/verify') {
    const vp = await agent.get('/mfa/verify');
    csrf = /name="_csrf" value="([^"]+)"/.exec(vp.text)![1];
    const u = await one<any>(`SELECT mfa_secret_enc FROM users WHERE email=$1`, [email]);
    const token = await generate({ secret: decryptString(u.mfa_secret_enc) });
    const m = await agent.post('/mfa/verify').type('form').send({ _csrf: csrf, token });
    if (m.status !== 302 || m.headers.location?.includes('mfa')) throw new Error('mfa failed');
  }
  return agent;
}

function extract(htmlText: string) {
  const title = (/<title>([^<]*)<\/title>/.exec(htmlText)?.[1] ?? '').replace(/ · FundScout$/, '');
  const body = /<main id="main" tabindex="-1">([\s\S]*)<\/main>/.exec(htmlText)?.[1] ?? '';
  return { title, body };
}

const hrefs = (body: string) => [...body.matchAll(/href="(\/[^"#]*)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));

async function crawl(agent: request.Agent, starts: string[], allow: (u: string) => boolean, group: Page['group'], limit: number) {
  const queue = [...starts];
  let n = 0;
  while (queue.length && n < limit) {
    const url = queue.shift()!;
    const id = idFor(url);
    if (pages.has(id)) continue;
    const r = await agent.get(url);
    if (r.status !== 200 || !/text\/html/.test(r.headers['content-type'] ?? '')) continue;
    const { title, body } = extract(r.text);
    pages.set(id, { id, title, body, group });
    n++;
    for (const h of hrefs(body)) if (allow(h) && !pages.has(idFor(h))) queue.push(h);
  }
}

function rewrite(p: Page, known: Set<string>) {
  let b = p.body;
  // keep element ids unique across stitched pages
  b = b.replace(/\b(id|for|aria-describedby|aria-labelledby)="([^"]+)"/g, (_m, a, v) => `${a}="${p.id}--${v}"`);
  b = b.replace(/href="#([^"]+)"/g, (_m, v) => (known.has(v) ? `href="#${v}"` : `href="#${p.id}--${v}"`));
  b = b.replace(/href="(\/[^"]*)"/g, (_m, u) => {
    const id = idFor(u.replace(/&amp;/g, '&'));
    return known.has(id) ? `href="#${id}"` : 'href="#p-not-in-demo"';
  });
  b = b.replace(/<input type="hidden" name="_csrf" value="[^"]*">/g, '');
  b = b.replace(/<form method="post"/g, '<form method="post" data-demo');
  return b;
}

function guide(counts: Record<string, number>, verifiedSources: number) {
  const chip = (id: string, label: string, n: number | undefined) => `<a class="chip" href="#${id}">${label} <span class="n">${n ?? 0}</span></a>`;
  return `
<section class="hero">
  <p class="eyebrow">For Indian startups</p>
  <h1>Find every kind of startup funding in one place, and see what fits you</h1>
  <p class="lede">Grants, government schemes, angel and VC investors, venture debt, accelerators and prizes. Each result shows a fit score for your startup and, separately, whether you look eligible, with the source and the date it was last checked.</p>
  <nav class="chips" aria-label="Browse by funding type">
    ${chip('p-opportunities-tab-all-type-grants', 'Grants &amp; schemes', counts.grants)}
    ${chip('p-opportunities-tab-all-type-equity', 'Equity investors', counts.equity)}
    ${chip('p-opportunities-tab-all-type-debt', 'Debt &amp; loans', counts.debt)}
    ${chip('p-opportunities-tab-all-type-accelerator', 'Accelerators &amp; incubators', counts.accelerator)}
    ${chip('p-opportunities-tab-all-type-prize', 'Prizes &amp; challenges', counts.prize)}
  </nav>
  <p class="help">Counts are records in this demo, including synthetic examples. <strong>${verifiedSources}</strong> real funders and programmes have been checked on their official websites so far.</p>
  <p><a class="btn" href="#p-opportunities">Open the funding finder</a> <a class="btn secondary" href="#p-dashboard">See the founder dashboard</a></p>
</section>
<p class="muted">This is a <strong>read-only demo</strong>: the startup, its documents and some funders are made up and marked <span class="tag demo">DEMO DATA — not real</span>. Nothing you type here is saved.</p>
<h2>How it works</h2>
<ol class="steps">
<li><h3>1. Fill in your profile once</h3><p>Sector, stage, location, founding date, revenue, and how much you want to raise and in what form. Upload a pitch deck and FundScout suggests facts from it; nothing is used until you approve it. <a href="#p-profile">Demo profile</a></p></li>
<li><h3>2. Search everything together</h3><p>Pick a funding type, or search all of them. Filter by stage, sector, deadline or eligibility, and hide anything you are not eligible for. <a href="#p-opportunities">Find funding</a></p></li>
<li><h3>3. See fit and eligibility, separately</h3><p>A <strong>fit score from 1 to 5</strong> says how relevant something is. The <strong>eligibility check</strong> (Eligible, Likely eligible, Potential blocker, Not eligible, Cannot determine) shows each rule and its evidence. Fit is never your chance of getting funded.</p></li>
<li><h3>4. Know what is actually open</h3><p>Open calls, investors who say they take pitches any time, possible investor leads and past funding are labelled differently, so nothing unconfirmed looks like an open call.</p></li>
<li><h3>5. Track what you sent</h3><p>Save leads, move investors through a pipeline, and log applications. When you submit, FundScout freezes exactly which documents you sent. <a href="#p-applications">Track applications</a></p></li>
<li><h3>6. Your data stays yours</h3><p>Files are encrypted and visible only to your team. FundScout never contacts funders or applies for you, and never trains AI on your data. <a href="#p-privacy">Privacy</a></p></li>
</ol>
<h2>Why you can trust a result</h2>
<ul class="trust"><li><strong>Official sources only.</strong> Every real record links to the funder's own page and quotes it.</li><li><strong>Dated.</strong> Each record says when it was last checked and flags when it may be out of date.</li><li><strong>No guessing.</strong> If a fact is not on the official page, it stays “not publicly confirmed”.</li><li><strong>Curated.</strong> A curator verifies sources before founders see them. <a href="#p-admin-imports">See the source list</a></li></ul>`;
}

const NOT_IN_DEMO = `<h1>Not in this demo</h1><p>This page needs a signed-in account (for example downloads, data export, account settings or a page outside the demo's sample). In the full app it works normally. <a href="#p-guide">Back to how it works</a></p>`;

async function main() {
  const ws = (await one<any>(`SELECT id FROM workspaces WHERE legal_name LIKE '[DEMO]%' ORDER BY created_at LIMIT 1`)).id as string;
  const base = `/w/${ws}`;
  const founder = await signIn('founder@demo.fundscout.invalid');
  const okFounder = (u: string) => u.startsWith(base) && !/\/download|\/export|\/history\?/.test(u);
  const types = ['grants', 'equity', 'debt', 'accelerator', 'prize'].map((t) => `${base}/opportunities?tab=all&type=${t}`);
  await crawl(founder, [base, `${base}/opportunities`, ...types, `${base}/intake`, `${base}/applications`, `${base}/pipeline`, `${base}/documents`, `${base}/profile`, `${base}/notifications`, `${base}/settings`], okFounder, 'founder', 320);
  await crawl(founder, ['/privacy'], () => false, 'public', 1);

  const curator = await signIn('curator@demo.fundscout.invalid');
  const checked = await pool.query(`SELECT id FROM catalog_imports ORDER BY row_no`);
  const okCurator = (u: string) => /^\/admin(\/(imports|review|sources|organizations|opportunities|duplicates)(\/[0-9a-f-]{36})?)?(\?|$)/.test(u) && !/\/imports\/[0-9a-f-]{36}/.test(u);
  await crawl(curator, ['/admin', '/admin/imports', '/admin/review', '/admin/sources', '/admin/organizations', '/admin/opportunities'], okCurator, 'curator', 160);
  await crawl(curator, checked.rows.map((r) => `/admin/imports/${r.id}`), () => false, 'curator', 260);

  const counts: Record<string, number> = {};
  for (const r of (await pool.query(`SELECT category, count(*)::int AS n FROM opportunities WHERE review_state='published' AND owner_workspace_id IS NULL AND duplicate_of IS NULL AND lead_type <> 'historical' GROUP BY 1`)).rows) {
    const g = ({ grant: 'grants', government_scheme: 'grants', equity: 'equity', debt: 'debt', accelerator: 'accelerator', prize: 'prize' } as Record<string, string>)[r.category];
    if (g) counts[g] = (counts[g] ?? 0) + r.n;
  }
  const verifiedSources = (await one<any>(`SELECT count(*)::int AS n FROM catalog_imports WHERE status='verified'`)).n as number;
  pages.set('p-guide', { id: 'p-guide', title: 'How it works', body: guide(counts, verifiedSources), group: 'public' });
  pages.set('p-not-in-demo', { id: 'p-not-in-demo', title: 'Not in this demo', body: NOT_IN_DEMO, group: 'public' });
  const known = new Set(pages.keys());

  const css = fs.readFileSync('public/styles.css', 'utf8');
  const sections = [...pages.values()].map((p) => `<section class="pg" id="${p.id}" aria-label="${p.title.replace(/"/g, '&quot;')}">${rewrite(p, known)}</section>`).join('\n');
  const nav = [['p-guide', 'Home'], ['p-dashboard', 'Dashboard'], ['p-opportunities', 'Find funding'], ['p-intake', 'Check a link or poster'], ['p-applications', 'Track applications'], ['p-pipeline', 'Investor pipeline'], ['p-documents', 'Documents'], ['p-profile', 'Startup profile'], ['p-admin', 'Curator view']]
    .map(([h, t]) => `<a href="#${h}">${t}</a>`).join('');
  const out = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>FundScout demo</title>
<meta name="claude:search" content="A read-only demo of FundScout, a funding finder for startups. Visitors browse a sample startup's matched grants and investors with fit scores, eligibility checks, application tracking and a curator view of verified sources. Uses synthetic demo data; nothing typed is saved.">
<style>${css}
.pg{display:none}.pg:target{display:block}body:not(:has(.pg:target)) #p-guide{display:block}
.demobar{background:var(--demobg);color:var(--demo);padding:8px 20px;font-weight:600;font-size:.95rem}
.lede{font-size:1.1rem;max-width:70ch}.hero{padding:28px 0 8px}.hero h1{font-size:clamp(1.8rem,4vw,2.6rem);line-height:1.1;max-width:22ch;margin:.1em 0 .4em}.eyebrow{font-weight:700;color:var(--accent);margin:0}\n.trust{display:grid;gap:8px;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));list-style:none;padding:0}.trust li{border:1px solid var(--line);border-radius:10px;padding:12px}\n.steps{list-style:none;padding:0;display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr))}
.steps li{border:1px solid var(--line);border-radius:8px;padding:14px 16px;background:var(--soft)}.steps h3{font-size:1.05rem;margin:0 0 6px}.steps p{margin:0}
#toast{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);background:#1b1f24;color:#fff;padding:10px 16px;border-radius:8px;display:none;z-index:20}
</style>
</head>
<body>
<div class="demobar">Read-only demo with synthetic data. Nothing you type is saved, and no funder is contacted.</div>
<header class="top"><div class="brand"><a href="#p-guide">FundScout</a></div><div class="wsname">[DEMO] Sample Agri AI Pvt Ltd</div><div class="userbox"><a href="#p-notifications">Notifications</a><a href="#p-privacy">Privacy</a></div></header>
<nav aria-label="Main" class="mainnav">${nav}</nav>
<main id="main">${sections}</main>
<footer class="foot"><p>FundScout shows information with its source and the date it was last checked. Fit scores show relevance, not your chances of getting funded. FundScout never contacts funders or submits applications for you.</p></footer>
<div id="toast" role="status">This is a read-only demo, so nothing was saved.</div>
<script>{const t=document.getElementById('toast');let h;document.addEventListener('submit',e=>{e.preventDefault();t.style.display='block';clearTimeout(h);h=setTimeout(()=>t.style.display='none',2500)});addEventListener('hashchange',()=>scrollTo(0,0))}</script>
</body></html>`;
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'index.html'), out);
  console.log(`Wrote ${pages.size} pages, ${(out.length / 1024).toFixed(0)} KB to dist-static/index.html`);
  await pool.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
