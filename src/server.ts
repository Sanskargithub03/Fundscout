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

  app.get('/', (req, res) => {
    if (req.user) return res.redirect('/workspaces');
    res.send(page(req, 'Welcome', html`<h1>Find startup funding you actually fit</h1>
      <p>FundScout helps startup teams find grants, government schemes, accelerators, investors and loans; explains fit and eligibility with sources; and keeps a record of every application and the exact files you sent.</p>
      <div class="row"><a class="btn" href="/signup">Create account</a><a class="btn secondary" href="/login">Sign in</a></div>
      <div class="callout">Every fact shows its source and when it was last checked. Unknown stays unknown. FundScout never applies or contacts funders for you.</div>`).toString());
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
