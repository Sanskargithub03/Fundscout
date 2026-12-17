import express from 'express';
import session from 'express-session';
import pgSession from 'connect-pg-simple';
import helmet from 'helmet';
import path from 'node:path';
import { config } from './config.js';
import { pool } from './db.js';
import { loadUser, csrf } from './lib/auth.js';
import { HttpError } from './lib/http.js';
import { html } from './lib/html.js';
import { page } from './views/layout.js';
import { authRouter } from './routes/auth.js';
import { wsRouter } from './routes/workspace.js';
import { profileRouter } from './routes/profile.js';
import { setupRouter } from './routes/setup.js';
import { oppRouter } from './routes/opportunities.js';
import { docRouter } from './routes/documents.js';
import { appRouter } from './routes/applications.js';
import { intakeRouter } from './routes/intake.js';
import { adminRouter } from './routes/admin.js';
import { importsRouter } from './routes/imports.js';
import { migrate } from './migrate.js';

// Multipart routes verify CSRF after multer parses the body; every other multipart POST is rejected.
const MULTIPART_ROUTES = [/^\/w\/[^/]+\/profile\/deck$/, /^\/w\/[^/]+\/documents$/, /^\/w\/[^/]+\/documents\/[^/]+\/versions$/, /^\/w\/[^/]+\/intake\/image$/];

export function createApp() {
  const app = express();
  if (config.isProd) app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'none'"], styleSrc: ["'self'"], imgSrc: ["'self'"], formAction: ["'self'"], frameAncestors: ["'none'"], objectSrc: ["'none'"], baseUri: ["'none'"] } },
    referrerPolicy: { policy: 'same-origin' },
    hsts: config.isProd,
  }));
  app.use('/static', express.static(path.resolve('public'), { maxAge: '1h' }));
  app.use(express.urlencoded({ extended: false, limit: '300kb', parameterLimit: 2000 }));
  const Store = pgSession(session);
  app.use(session({
    store: new Store({ pool, tableName: 'session', createTableIfMissing: false }),
    name: 'fs.sid',
    secret: config.sessionSecret,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: { httpOnly: true, sameSite: 'lax', secure: config.isProd, maxAge: 8 * 3600_000 },
  }));
  app.use((req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); }); // private pages must not be cached
  app.use((req, _res, next) => {
    if (req.method === 'POST' && req.is('multipart/form-data') && !MULTIPART_ROUTES.some((r) => r.test(req.path))) return next(new HttpError(415, 'Unsupported upload.'));
    next();
  });
  app.use((req, res, next) => loadUser(req, res, next).catch(next));
  app.use((req, res, next) => (req.is('multipart/form-data') ? next() : csrf(req, res, next)));

  app.get('/', async (req, res, next) => {
    try {
      if (req.user) return res.redirect('/workspaces');
      const GROUP: Record<string, string> = { grant: 'grants', government_scheme: 'grants', equity: 'equity', debt: 'debt', accelerator: 'accelerator', prize: 'prize' };
      const counts: Record<string, number> = {};
      for (const r of (await pool.query(`SELECT category, count(*)::int AS n FROM opportunities WHERE review_state='published' AND owner_workspace_id IS NULL AND duplicate_of IS NULL AND lead_type <> 'historical' AND NOT is_demo GROUP BY 1`)).rows) {
        const g = GROUP[r.category]; if (g) counts[g] = (counts[g] ?? 0) + r.n;
      }
      const verified = (await pool.query(`SELECT count(*)::int AS n FROM catalog_imports WHERE status='verified'`)).rows[0]?.n ?? 0;
      const chip = (label: string, n?: number) => html`<a class="chip" href="/signup">${label} <span class="n">${n ?? 0}</span></a>`;
      res.send(page(req, 'Welcome', html`<section class="hero">
  <p class="eyebrow">For Indian startups</p>
  <h1>Find every kind of startup funding in one place, and see what fits you</h1>
  <p class="lede">Grants, government schemes, angel and VC investors, venture debt, accelerators and prizes. Each result shows a fit score for your startup and, separately, whether you look eligible, with the source and the date it was last checked.</p>
  <nav class="chips" aria-label="Funding types">
    ${chip('Grants & schemes', counts.grants)}${chip('Equity investors', counts.equity)}${chip('Debt & loans', counts.debt)}${chip('Accelerators & incubators', counts.accelerator)}${chip('Prizes & challenges', counts.prize)}
  </nav>
  <p class="help"><strong>${verified}</strong> funders and programmes checked on their official websites so far. Create a free account to see fit and eligibility for your startup.</p>
  <p><a class="btn" href="/signup">Create account</a> <a class="btn secondary" href="/login">Sign in</a></p>
</section>
<h2>How it works</h2>
<ol class="steps">
<li><h3>1. Fill in your profile once</h3><p>Sector, stage, location, founding date, revenue, and how much you want to raise and in what form. Upload a pitch deck and FundScout suggests facts from it; nothing is used until you approve it.</p></li>
<li><h3>2. Search everything together</h3><p>Pick a funding type, or search all of them. Filter by stage, sector, deadline or eligibility, and hide anything you are not eligible for.</p></li>
<li><h3>3. See fit and eligibility, separately</h3><p>A <strong>fit score from 1 to 5</strong> says how relevant something is. The <strong>eligibility check</strong> shows each rule and its evidence. Fit is never your chance of getting funded.</p></li>
<li><h3>4. Know what is actually open</h3><p>Open calls, investors who say they take pitches any time, possible investor leads and past funding are labelled differently, so nothing unconfirmed looks like an open call.</p></li>
<li><h3>5. Track what you sent</h3><p>Save leads, move investors through a pipeline, and log applications. When you submit, FundScout freezes exactly which documents you sent.</p></li>
<li><h3>6. Your data stays yours</h3><p>Files are encrypted and visible only to your team. FundScout never contacts funders or applies for you, and never trains AI on your data. <a href="/privacy">Privacy</a></p></li>
</ol>
<h2>Why you can trust a result</h2>
<ul class="trust"><li><strong>Official sources only.</strong> Every record links to the funder's own page.</li><li><strong>Dated.</strong> Each record says when it was last checked and flags when it may be out of date.</li><li><strong>No guessing.</strong> If a fact is not on the official page, it stays “not publicly confirmed”.</li><li><strong>Curated.</strong> A curator verifies sources before founders see them.</li></ul>`).toString());
    } catch (e) { next(e); }
  });
  app.get('/healthz', async (_req, res) => { await pool.query('SELECT 1'); res.json({ ok: true }); });
  app.get('/privacy', (req, res) => res.send(page(req, 'Privacy & data', html`<h1>Privacy and data</h1>
    <p>See <code>docs/PRIVACY.md</code> in the codebase for the full data inventory. In short:</p>
    <ul><li>Startup profiles, facts, decks, documents, screenshots and application answers are visible only to members of that workspace.</li>
    <li>Staff cannot see workspace data unless an owner grants temporary, read-only support access. Every such access is logged.</li>
    <li>Files are encrypted at rest and downloaded only through short-lived links. Uploads are checked for type and size, and scanned for malware when a scanner is configured.</li>
    <li>Your data is never used to train AI models. AI extraction is off unless the operator enables it, and then only runs after you consent for each file, with emails and phone numbers removed first.</li>
    <li>Owners can export everything as JSON and permanently delete the workspace. Backups roll off within the operator's backup retention window.</li>
    <li>FundScout does not claim to be “fully secure”. See the documentation for current safeguards and limitations.</li></ul>`).toString()));

  app.use(authRouter);
  app.use(wsRouter);
  app.use(profileRouter);
  app.use(setupRouter);
  app.use(oppRouter);
  app.use(docRouter);
  app.use(appRouter);
  app.use(intakeRouter);
  app.use(adminRouter);
  app.use(importsRouter);

  app.use((req, res) => res.status(404).send(page(req, 'Not found', html`<h1>Page not found</h1><p><a href="/">Go home</a></p>`).toString()));
  // Error handler: never echo request data or internal details back to the user or into logs.
  app.use((err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    let status = err instanceof HttpError ? err.status : err?.code === 'LIMIT_FILE_SIZE' ? 413 : 500;
    const msg = err instanceof HttpError ? err.publicMessage : status === 413 ? `That file is too large (limit ${Math.round(config.maxUploadBytes / 1048576)} MB).` : 'Something went wrong on our side. Please try again.';
    if (status >= 500 && !config.isTest) console.error(`[error] ${req.method} ${req.path.replace(/[0-9a-f-]{36}/g, ':id')} ${err?.name ?? 'Error'}: ${String(err?.message ?? '').slice(0, 200)}`);
    if (!req.csrfToken) req.csrfToken = '';
    res.status(status).send(page(req, 'Problem', html`<h1>${status === 404 ? 'Not found' : status === 403 ? 'Not allowed' : 'There was a problem'}</h1><p role="alert">${msg}</p><p><a href="/">Home</a></p>`).toString());
  });
  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  migrate(false).then(() => {
    createApp().listen(config.port, () => console.log(`FundScout listening on ${config.baseUrl} (port ${config.port})`));
    if (process.env.RUN_WORKER_IN_WEB === 'true') import('./worker.js').then((w) => w.runWorkerLoop());
  }).catch((e) => { console.error(e.message); process.exit(1); });
}
