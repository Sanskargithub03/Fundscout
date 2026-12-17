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
  b = b.replace(/href="#([^"]+)"/g, (_m, v) => `href="#${p.id}--${v}"`);
  b = b.replace(/href="(\/[^"]*)"/g, (_m, u) => {
    const id = idFor(u.replace(/&amp;/g, '&'));
    return known.has(id) ? `href="#${id}"` : 'href="#p-not-in-demo"';
  });
  b = b.replace(/<input type="hidden" name="_csrf" value="[^"]*">/g, '');
  b = b.replace(/<form method="post"/g, '<form method="post" data-demo');
  return b;
}

const GUIDE = `
<h1>How FundScout works</h1>
<p class="lede">FundScout helps a startup find grants, investors and programmes that fit it, check whether it is eligible, and keep track of what it applied for and which documents it sent. This page is a <strong>read-only demo</strong>: the startup, its documents and most funders are made up and marked <span class="tag demo">DEMO DATA — not real</span>. Nothing you type here is saved.</p>
<ol class="steps">
<li><h2>1. Fill in your startup profile once</h2><p>Sector, stage, location, founding date, revenue, how much you want to raise and in what form (grant, debt, convertible or equity). You can upload a pitch deck: FundScout suggests profile facts from it, and nothing is used until you approve each one. <a href="#p-profile">See the demo profile</a></p></li>
<li><h2>2. FundScout collects funding opportunities</h2><p>A curator adds funders and calls from official pages only. Every record shows where it came from and when it was last checked. If a fact is not on the official page, it stays “unknown” instead of being guessed. A grant with an open deadline, an investor who takes pitches any time and an investor who might be a fit are labelled differently.</p></li>
<li><h2>3. You see what fits, and why</h2><p>Each opportunity gets a <strong>fit score from 1 to 5</strong> (how relevant it is) and, separately, an <strong>eligibility check</strong> (Eligible, Likely eligible, Potential blocker, Not eligible, or Cannot determine). Each rule shows the evidence behind it. The fit score is about relevance, not your chance of getting funded. <a href="#p-opportunities">Find funding</a></p></li>
<li><h2>4. Check a link or poster you found</h2><p>Paste a link from LinkedIn or a Google Form, or upload a poster. FundScout reads what it can, flags warning signs such as an application fee, and shows its fit verdict. Captures stay private to your workspace. <a href="#p-intake">Check a link or poster</a></p></li>
<li><h2>5. Track applications and investors</h2><p>Save opportunities, move investors through a simple pipeline, and log each application. When you mark one as submitted, FundScout freezes a copy of exactly which documents and versions you sent, so months later you can answer “which deck did we send in round 1?”. <a href="#p-applications">Track applications</a> · <a href="#p-pipeline">Investor pipeline</a></p></li>
<li><h2>6. Your documents stay yours</h2><p>Files are encrypted at rest, checked for type and macros, and only members of your workspace can open them. FundScout never contacts funders, never submits anything for you, and never uses your data to train AI. <a href="#p-documents">Documents</a> · <a href="#p-privacy">Privacy &amp; data</a></p></li>
<li><h2>Behind the scenes: the curator</h2><p>Curators verify sources before founders see them. The <a href="#p-admin-imports">imported funding list</a> shows 207 sources from a spreadsheet: each starts as unverified, and only rows checked against an official page are marked verified, with the URL and date. <a href="#p-admin">Curator dashboard</a></p></li>
</ol>
<p class="muted">Real records in this demo (for example Startup India Seed Fund Scheme, BIRAC BIG and the investor leads) were checked on their official websites on 17 Dec 2026; their current status is shown as unknown unless the official page said otherwise. Always confirm on the funder's own page before applying.</p>`;

const NOT_IN_DEMO = `<h1>Not in this demo</h1><p>This page needs a signed-in account (for example downloads, data export, account settings or a page outside the demo's sample). In the full app it works normally. <a href="#p-guide">Back to how it works</a></p>`;

async function main() {
  const ws = (await one<any>(`SELECT id FROM workspaces WHERE legal_name LIKE '[DEMO]%' ORDER BY created_at LIMIT 1`)).id as string;
  const base = `/w/${ws}`;
  const founder = await signIn('founder@demo.fundscout.invalid');
  const okFounder = (u: string) => u.startsWith(base) && !/\/download|\/export|\/history\?/.test(u);
  await crawl(founder, [base, `${base}/opportunities`, `${base}/intake`, `${base}/applications`, `${base}/pipeline`, `${base}/documents`, `${base}/profile`, `${base}/notifications`, `${base}/settings`], okFounder, 'founder', 140);
  await crawl(founder, ['/privacy'], () => false, 'public', 1);

  const curator = await signIn('curator@demo.fundscout.invalid');
  const checked = await pool.query(`SELECT id FROM catalog_imports ORDER BY row_no`);
  const okCurator = (u: string) => /^\/admin(\/(imports|review|sources|organizations|opportunities|duplicates)(\/[0-9a-f-]{36})?)?(\?|$)/.test(u) && !/\/imports\/[0-9a-f-]{36}/.test(u);
  await crawl(curator, ['/admin', '/admin/imports', '/admin/review', '/admin/sources', '/admin/organizations', '/admin/opportunities'], okCurator, 'curator', 160);
  await crawl(curator, checked.rows.map((r) => `/admin/imports/${r.id}`), () => false, 'curator', 260);

  pages.set('p-guide', { id: 'p-guide', title: 'How it works', body: GUIDE, group: 'public' });
  pages.set('p-not-in-demo', { id: 'p-not-in-demo', title: 'Not in this demo', body: NOT_IN_DEMO, group: 'public' });
  const known = new Set(pages.keys());

  const css = fs.readFileSync('public/styles.css', 'utf8');
  const sections = [...pages.values()].map((p) => `<section class="pg" id="${p.id}" aria-label="${p.title.replace(/"/g, '&quot;')}">${rewrite(p, known)}</section>`).join('\n');
  const nav = [['p-guide', 'How it works'], ['p-dashboard', 'Dashboard'], ['p-opportunities', 'Find funding'], ['p-intake', 'Check a link or poster'], ['p-applications', 'Track applications'], ['p-pipeline', 'Investor pipeline'], ['p-documents', 'Documents'], ['p-profile', 'Startup profile'], ['p-admin', 'Curator view']]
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
.lede{font-size:1.1rem;max-width:70ch}.steps{list-style:none;padding:0;display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr))}
.steps li{border:1px solid var(--line);border-radius:8px;padding:14px 16px;background:var(--soft)}.steps h2{font-size:1.1rem;margin:0 0 6px}.steps p{margin:0}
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
