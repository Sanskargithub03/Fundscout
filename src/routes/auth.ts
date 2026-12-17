import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { generateSecret, generateURI, verify } from 'otplib';
import { q, one } from '../db.js';
import { ah, flash, str, HttpError } from '../lib/http.js';
import { html } from '../lib/html.js';
import { page, csrfField, field } from '../views/layout.js';
import { audit } from '../lib/audit.js';
import { requireLogin, needsMfa } from '../lib/auth.js';
import { encryptString, decryptString } from '../lib/crypto.js';

export const authRouter = Router();

const pwOk = (p: string) => p.length >= 12;
// Used to equalise timing when the email does not exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);

const AUTH_ASIDE = html`<aside class="auth-aside" aria-label="Why FundScout">
  <p class="eyebrow">For Indian startups</p>
  <h2>Every kind of funding, matched to your startup</h2>
  <ul class="ticks"><li>Grants, schemes, investors, debt, accelerators and prizes in one search</li>
  <li>Fit score and eligibility shown separately, with the official source</li>
  <li>Track applications and exactly which deck you sent</li>
  <li>Private to your team. Never used to train AI.</li></ul></aside>`;

authRouter.get('/signup', (req, res) => {
  res.send(page(req, 'Create account', html`
    <div class="auth"><div class="auth-main">
    <h1>Create your free account</h1>
    <p class="muted">It takes a minute.</p>
    <form method="post" action="/signup" class="card">${csrfField(req)}
      ${field('Your name', 'display_name', '', { required: true })}
      ${field('Work email', 'email', '', { type: 'email', required: true })}
      ${field('Password', 'password', '', { type: 'password', required: true, help: 'At least 12 characters. A passphrase is easiest to remember.' })}
      <button class="wide">Create account</button>
    </form>
    <p class="muted">Already have an account? <a href="/login">Sign in</a></p></div>${AUTH_ASIDE}</div>`).toString());
});

authRouter.post('/signup', ah(async (req, res) => {
  const email = str(req.body.email, 200)?.toLowerCase();
  const name = str(req.body.display_name, 120);
  const pw = typeof req.body.password === 'string' ? req.body.password : '';
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !name) { flash(req, 'error', 'Please enter your name and a valid email.'); return res.redirect('/signup'); }
  if (!pwOk(pw)) { flash(req, 'error', 'Password must be at least 12 characters.'); return res.redirect('/signup'); }
  const exists = await one(`SELECT 1 FROM users WHERE email=$1`, [email]);
  if (exists) { flash(req, 'error', 'An account with that email may already exist. Try signing in.'); return res.redirect('/login'); }
  const hash = await bcrypt.hash(pw, 12);
  const u = await one<{ id: string }>(`INSERT INTO users (email, display_name, password_hash) VALUES ($1,$2,$3) RETURNING id`, [email, name, hash]);
  await audit({ actor: u!.id, action: 'user.signup', objectType: 'user', objectId: u!.id, ip: req.ip });
  req.session.regenerate((err) => {
    if (err) throw err;
    (req.session as any).userId = u!.id;
    res.redirect('/workspaces');
  });
}));

authRouter.get('/login', (req, res) => {
  res.send(page(req, 'Sign in', html`
    <div class="auth"><div class="auth-main">
    <h1>Welcome back</h1>
    <form method="post" action="/login" class="card">${csrfField(req)}
      ${field('Email', 'email', '', { type: 'email', required: true })}
      ${field('Password', 'password', '', { type: 'password', required: true })}
      <button class="wide">Sign in</button>
    </form>
    <p class="muted">New here? <a href="/signup">Create an account</a>.</p></div>${AUTH_ASIDE}</div>`).toString());
});

authRouter.post('/login', ah(async (req, res) => {
  const email = str(req.body.email, 200)?.toLowerCase() ?? '';
  const pw = typeof req.body.password === 'string' ? req.body.password : '';
  const u = await one<any>(`SELECT * FROM users WHERE email=$1`, [email]);
  const fail = async () => {
    if (u) await q(`UPDATE users SET failed_logins=failed_logins+1, locked_until = CASE WHEN failed_logins+1 >= 5 THEN now() + interval '15 minutes' ELSE locked_until END WHERE id=$1`, [u.id]);
    await audit({ actor: u?.id ?? null, action: 'user.login_failed', ip: req.ip });
    flash(req, 'error', 'Email or password is incorrect, or the account is temporarily locked after too many attempts.');
    res.redirect('/login');
  };
  if (!u || u.status !== 'active') { await bcrypt.compare(pw, DUMMY_HASH); return fail(); }
  if (u.locked_until && new Date(u.locked_until) > new Date()) return fail();
  if (!(await bcrypt.compare(pw, u.password_hash))) return fail();
  await q(`UPDATE users SET failed_logins=0, locked_until=NULL WHERE id=$1`, [u.id]);
  await audit({ actor: u.id, action: 'user.login', ip: req.ip });
  req.session.regenerate((err) => {
    if (err) throw err;
    (req.session as any).userId = u.id;
    if (u.mfa_enabled) return res.redirect('/mfa/verify');
    if (needsMfa(u)) return res.redirect('/mfa/setup');
    res.redirect('/workspaces');
  });
}));

authRouter.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

// Re-enrolling requires an already-verified session, so a stolen password alone cannot replace the second factor.
const mfaSetupAllowed = (req: any) => !req.user.mfa_enabled || (req.session as any).mfaPassed;

authRouter.get('/mfa/setup', requireLogin, ah(async (req, res) => {
  if (!mfaSetupAllowed(req)) return res.redirect('/mfa/verify');
  const s = req.session as any;
  if (!s.pendingMfa) s.pendingMfa = generateSecret();
  const uri = generateURI({ issuer: 'FundScout', label: req.user!.email, secret: s.pendingMfa });
  res.send(page(req, 'Set up two-step verification', html`
    <h1>Set up two-step verification</h1>
    <p>${needsMfa(req.user!) ? 'Staff accounts must use an authenticator app.' : 'Recommended for everyone.'}
       Add this key to an authenticator app (for example Google Authenticator, Authy or 1Password), then enter the 6-digit code.</p>
    <div class="card"><p>Setup key: <code>${s.pendingMfa}</code></p><details><summary>Show setup link</summary><code>${uri}</code></details></div>
    <form method="post" action="/mfa/setup" class="card">${csrfField(req)}
      ${field('6-digit code', 'token', '', { required: true })}<button>Turn on</button></form>`).toString());
}));

authRouter.post('/mfa/setup', requireLogin, ah(async (req, res) => {
  if (!mfaSetupAllowed(req)) return res.redirect('/mfa/verify');
  const s = req.session as any;
  const token = str(req.body.token, 10) ?? '';
  if (!s.pendingMfa || !(await verify({ secret: s.pendingMfa, token })).valid) { flash(req, 'error', 'That code did not match. Try again.'); return res.redirect('/mfa/setup'); }
  await q(`UPDATE users SET mfa_secret_enc=$1, mfa_enabled=true WHERE id=$2`, [encryptString(s.pendingMfa), req.user!.id]);
  delete s.pendingMfa;
  s.mfaPassed = true;
  await audit({ actor: req.user!.id, action: 'user.mfa_enabled', ip: req.ip });
  flash(req, 'success', 'Two-step verification is on.');
  res.redirect('/workspaces');
}));

authRouter.get('/mfa/verify', requireLogin, (req, res) => {
  res.send(page(req, 'Verify', html`<h1>Enter your verification code</h1>
    <form method="post" action="/mfa/verify" class="card">${csrfField(req)}${field('6-digit code', 'token', '', { required: true })}<button>Verify</button></form>`).toString());
});

authRouter.post('/mfa/verify', requireLogin, ah(async (req, res) => {
  const u = await one<any>(`SELECT mfa_secret_enc FROM users WHERE id=$1`, [req.user!.id]);
  if (!u?.mfa_secret_enc) throw new HttpError(400, 'Two-step verification is not set up.');
  const ok = (await verify({ secret: decryptString(u.mfa_secret_enc), token: str(req.body.token, 10) ?? '' })).valid;
  await audit({ actor: req.user!.id, action: ok ? 'user.mfa_passed' : 'user.mfa_failed', ip: req.ip });
  if (!ok) { flash(req, 'error', 'That code did not match.'); return res.redirect('/mfa/verify'); }
  (req.session as any).mfaPassed = true;
  res.redirect('/workspaces');
}));

authRouter.get('/account', requireLogin, (req, res) => {
  const u = req.user!;
  res.send(page(req, 'Account', html`<h1>Account</h1>
    <div class="card"><p><strong>${u.display_name}</strong> · ${u.email}</p>
    <p>Two-step verification: ${u.mfa_enabled ? 'On' : html`Off — <a href="/mfa/setup">turn it on</a>`}</p>
    ${u.platform_role !== 'user' ? html`<p>Staff role: ${u.platform_role}. Staff have no default access to startup workspaces.</p>` : ''}</div>`).toString());
});
