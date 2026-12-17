import type { Request } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** Content hash of the stylesheet, so browsers fetch the new file right after each deploy. */
const CSS_VERSION = (() => { try { return crypto.createHash('sha256').update(fs.readFileSync(path.resolve('public/styles.css'))).digest('hex').slice(0, 10); } catch { return '1'; } })();
import { html, SafeHtml, esc, raw } from '../lib/html.js';
import { takeFlash } from '../lib/http.js';
import { LABELS } from '../domain/format.js';
import { deadlineView, freshness, DeadlineBasis } from '../domain/deadlines.js';

const LOGO = raw(`<svg class="logo" viewBox="0 0 32 32" width="28" height="28" aria-hidden="true" focusable="false"><defs><linearGradient id="fsg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0e6e5c"/><stop offset="1" stop-color="#1fa386"/></linearGradient></defs><rect width="32" height="32" rx="9" fill="url(#fsg)"/><path d="M10 23V9h11M10 16h8" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/><circle cx="23.5" cy="22.5" r="3.2" fill="#f2a93b"/></svg>`);

function navItems(base: string, path: string) {
  const items: [string, string][] = [['', 'Dashboard'], ['/opportunities', 'Find funding'], ['/intake', 'Check a link or poster'], ['/applications', 'Track applications'],
    ['/pipeline', 'Investor pipeline'], ['/documents', 'Documents'], ['/profile', 'Startup profile']];
  return items.map(([suffix, label]) => {
    const href = base + suffix;
    const on = suffix === '' ? path === base : path === href || path.startsWith(href + '/') || (suffix === '/profile' && path.startsWith(base + '/setup'));
    return html`<a href="${href}" ${on ? raw('class="on" aria-current="page"') : ''}>${label}</a>`;
  });
}

export function page(req: Request, title: string, body: SafeHtml, opts: { wsList?: { id: string; name: string }[]; unread?: number } = {}) {
  const u = req.user;
  const ws = req.ws;
  const flashes = takeFlash(req);
  const base = ws ? `/w/${ws.id}` : '';
  const nav = ws ? html`
    <nav aria-label="Main" class="mainnav">
      ${navItems(base, req.path)}
    </nav>` : '';
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · FundScout</title>
<link rel="stylesheet" href="/static/styles.css?v=${CSS_VERSION}">
</head>
<body class="${u ? 'in' : 'out'}">
<a class="skip" href="#main">Skip to content</a>
<header class="top">
  <div class="brand"><a href="/">${LOGO}<span>FundScout</span></a></div>
  ${ws ? html`<div class="wsname" title="Current workspace">${ws.name}${ws.viaSupportGrant ? html` <span class="tag warn">Support access (read-only, audited)</span>` : ''}</div>` : ''}
  <div class="userbox">
    ${u ? html`
      ${ws ? html`<a href="${base}/notifications">Notifications${opts.unread ? html` <span class="count" aria-label="${opts.unread} unread">${opts.unread}</span>` : ''}</a>` : ''}
      <a href="/workspaces">Workspaces</a>
      ${u.platform_role !== 'user' ? html`<a href="/admin">Admin</a>` : ''}
      <a href="/account">Account</a>
      <form method="post" action="/logout" class="inline"><input type="hidden" name="_csrf" value="${req.csrfToken}"><button class="linklike">Sign out</button></form>`
      : html`<a href="/login">Sign in</a> <a href="/signup">Create account</a>`}
  </div>
</header>
${nav}
<main id="main" tabindex="-1">
  ${flashes.map((f) => html`<div class="flash ${f.kind}" role="${f.kind === 'error' ? 'alert' : 'status'}">${f.text}</div>`)}
  ${body}
</main>
<footer class="foot">
  <p>FundScout shows information with its source and the date it was last checked. Fit scores show relevance, not your chances of getting funded.
  FundScout never contacts funders or submits applications for you. <a href="/privacy">Privacy &amp; data</a></p>
</footer>
</body></html>`;
}

export const csrfField = (req: Request) => html`<input type="hidden" name="_csrf" value="${req.csrfToken}">`;

export function leadBadge(t: string) {
  return html`<span class="tag lead-${t}" title="${LABELS.lead_help[t] ?? ''}">${LABELS.lead_type[t] ?? t}</span>`;
}
export function demoBadge(isDemo: boolean) {
  return isDemo ? html`<span class="tag demo" title="Synthetic example data for testing. Not a real organisation or programme.">DEMO DATA — not real</span>` : '';
}
/** Large fit score (1-5) for cards and the detail sidebar. Fit is relevance, not the chance of being funded. */
export function fitScore(fit: number) {
  return html`<div class="fitscore f${fit}" role="img" aria-label="Fit ${fit} out of 5"><span class="fs-n">${fit}</span><span class="fs-of">/5 fit</span></div>`;
}
export function fitBadge(fit: number) {
  return html`<span class="fit" aria-label="Fit ${fit} out of 5"><span aria-hidden="true">${'●'.repeat(fit)}${'○'.repeat(5 - fit)}</span> Fit ${fit}/5</span>`;
}
const ELIG_CLASS: Record<string, string> = { 'Eligible': 'ok', 'Likely eligible': 'ok', 'Potential blocker': 'warn', 'Not eligible': 'bad', 'Cannot determine': 'neutral' };
export function eligBadge(e: string) {
  return html`<span class="tag elig-${ELIG_CLASS[e] ?? 'neutral'}">Eligibility: ${e}</span>`;
}
export function resultBadge(r: string) {
  const t = r === 'met' ? 'Met' : r === 'not_met' ? 'Not met' : 'Unknown';
  return html`<span class="tag res-${r}">${t}</span>`;
}
export function deadlineLine(o: { deadline_at: any; deadline_timezone: string | null; deadline_basis: DeadlineBasis }) {
  const d = deadlineView(o.deadline_at, o.deadline_timezone, o.deadline_basis);
  return html`<span class="deadline">${d.relative ? html`<strong>${d.relative}</strong> · ` : ''}${d.dateText} <span class="muted">(${d.basisLabel})</span></span>`;
}
export function freshLine(last: any, days: number) {
  const f = freshness(last, days);
  return html`<span class="${f.stale ? 'stale' : 'muted'}">${f.text}${f.stale ? ' — may be out of date' : ''}</span>`;
}

export function field(label: string, name: string, value: unknown, opts: { type?: string; help?: string; required?: boolean; placeholder?: string } = {}) {
  const id = `f-${name}`;
  return html`<div class="field"><label for="${id}">${label}${opts.required ? html` <span aria-hidden="true">*</span>` : ''}</label>
    ${opts.help ? html`<p class="help" id="${id}-help">${opts.help}</p>` : ''}
    <input id="${id}" name="${name}" type="${opts.type ?? 'text'}" value="${value ?? ''}" ${opts.required ? raw('required') : ''} ${opts.help ? raw(`aria-describedby="${esc(id)}-help"`) : ''} ${opts.placeholder ? raw(`placeholder="${esc(opts.placeholder)}"`) : ''}></div>`;
}
export function textarea(label: string, name: string, value: unknown, help?: string) {
  const id = `f-${name}`;
  return html`<div class="field"><label for="${id}">${label}</label>${help ? html`<p class="help">${help}</p>` : ''}<textarea id="${id}" name="${name}" rows="4">${value ?? ''}</textarea></div>`;
}
export function select(label: string, name: string, value: unknown, options: [string, string][], help?: string) {
  const id = `f-${name}`;
  return html`<div class="field"><label for="${id}">${label}</label>${help ? html`<p class="help">${help}</p>` : ''}
    <select id="${id}" name="${name}">${options.map(([v, l]) => html`<option value="${v}" ${String(value ?? '') === v ? raw('selected') : ''}>${l}</option>`)}</select></div>`;
}
export function checkboxes(legend: string, name: string, values: string[], options: [string, string][], help?: string) {
  return html`<fieldset class="field"><legend>${legend}</legend>${help ? html`<p class="help">${help}</p>` : ''}
    <div class="checks">${options.map(([v, l]) => html`<label><input type="checkbox" name="${name}" value="${v}" ${values.includes(v) ? raw('checked') : ''}> ${l}</label>`)}</div></fieldset>`;
}
export function verifySelect(name: string, value: string | undefined) {
  return select('How sure is this?', name, value ?? 'self_reported', [['self_reported', 'Self-reported'], ['verified', 'Verified (we have documents)'], ['unknown', 'Unknown']]);
}
export const empty = (title: string, body: SafeHtml | string) => html`<div class="empty"><h3>${title}</h3><p>${body}</p></div>`;
export const opts = (o: Record<string, string>, withUnknown = true): [string, string][] => [...(withUnknown ? [['', 'Unknown / not set'] as [string, string]] : []), ...Object.entries(o)];
