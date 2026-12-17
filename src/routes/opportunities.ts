import { profileCompleteness } from '../domain/completeness.js';
import { setupPrompt } from './workspace.js';
import { Router } from 'express';
import { q, one, tx } from '../db.js';
import { ah, flash, str, num, HttpError, uuidOk, P } from '../lib/http.js';
import { html, extLink, raw, safeHref } from '../lib/html.js';
import { page, csrfField, leadBadge, fitBadge, fitScore, eligBadge, resultBadge, deadlineLine, freshLine, demoBadge, empty, select, field, opts } from '../views/layout.js';
import { requireLogin, workspaceAccess, can } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { loadMatchProfile, VISIBLE, criteriaFor, toMatchOpp, getVisibleOpportunity, snapshotOpportunity, currentFacts } from '../domain/repo.js';
import { computeMatch } from '../domain/matching.js';
import { label, amountRange, LABELS } from '../domain/format.js';
import { STAGES, FUNDING_TYPES, SECTORS } from '../domain/options.js';
import { compareDeck } from '../domain/deckGuidance.js';
import { pagesOf } from '../lib/docs.js';
import { storage } from '../lib/storage.js';
import { appliedYears, currentYear, yearChoices, markApplied, undoApplied } from '../domain/applied.js';

export const oppRouter = Router();
const W = (min: 'viewer' | 'fundraiser' | 'owner') => [requireLogin, workspaceAccess(min)];

const TABS: Record<string, { title: string; types: string[]; help: string }> = {
  all: { title: 'All active', types: ['open_call', 'availability_unknown', 'rolling_confirmed', 'potential_investor'], help: 'Every current lead: open calls, schemes whose status is not confirmed, and investors or programmes that may take pitches.' },
  current: { title: 'Calls & schemes', types: ['open_call', 'availability_unknown'], help: 'Programmes with an application window, plus records whose availability is not yet confirmed.' },
  investors: { title: 'Investors & rolling', types: ['rolling_confirmed', 'potential_investor'], help: '“Rolling applications confirmed” means the organisation says publicly it takes pitches any time. “Potential investor lead” means that is not confirmed.' },
  historical: { title: 'Historical', types: ['historical'], help: 'Funding activity from the past five years that may show who backs startups like yours. These are not open opportunities.' },
};
/** Funding-type groups shown as chips. Grants and government schemes are grouped because founders look for them together. */
export const TYPE_GROUPS: Record<string, { label: string; cats: string[] }> = {
  grants: { label: 'Grants & schemes', cats: ['grant', 'government_scheme'] },
  equity: { label: 'Equity investors', cats: ['equity'] },
  debt: { label: 'Debt & loans', cats: ['debt'] },
  accelerator: { label: 'Accelerators & incubators', cats: ['accelerator'] },
  prize: { label: 'Prizes & challenges', cats: ['prize'] },
};
const ANY = (o: Record<string, string>): [string, string][] => [['', 'Any'], ...Object.entries(o)];
const stageText = (st: string[]) => st.length ? st.map((x) => LABELS.stage[x] ?? x).join(', ') : 'Not stated';
const sectorText = (se: string[]) => !se.length ? 'Not stated' : se.includes('any') ? 'Any sector' : se.map((x) => (SECTORS as Record<string, string>)[x] ?? x).join(', ');
const GEO: Record<string, string> = { IN: 'India', GLOBAL: 'Global' };
const geoText = (o: any) => o.is_international ? 'International' : (o.geographies?.length ? o.geographies.map((g: string) => GEO[g] ?? g.replace(/^IN-/, '')).join(', ') : 'Not stated');
/** Returns a same-site URL with one query parameter set (or removed when value is empty). */
const setParam = (url: string, k: string, v: string) => { const u = new URL(url, 'http://x'); if (v) u.searchParams.set(k, v); else u.searchParams.delete(k); return u.pathname + u.search; };
const isInvestorLead = (t: string) => ['rolling_confirmed', 'potential_investor'].includes(t);
function availability(o: any) {
  if (o.lead_type === 'rolling_confirmed') return html`Takes pitches any time <span class="muted">(stated publicly)</span>`;
  if (o.lead_type === 'potential_investor') return html`<span class="muted">Not confirmed whether taking pitches now</span>`;
  if (o.lead_type === 'historical') return html`<span class="muted">Past funding, not open</span>`;
  return deadlineLine(o);
}
/**
 * The official link to send founders to: the application page, else the funder's submission route, else its website.
 * Only for records verified from an official source; demo records and reserved .invalid addresses never get a link.
 */
export function officialLink(o: any): string | null {
  if (o.is_demo || o.verification !== 'verified') return null;
  for (const u of [o.application_url, o.submission_route, o.org_website]) {
    const h = safeHref(u);
    if (h && !/\.invalid(\/|:|$)/i.test(new URL(h).hostname + '/')) return h;
  }
  return null;
}
export const noLinkReason = (o: any) => o.is_demo ? 'Demo record: no real website' : 'No verified official link yet';
export const officialBtn = (o: any, cls = 'btn small') => {
  const h = officialLink(o);
  return h ? html`<a class="${cls}" href="${h}" target="_blank" rel="noopener noreferrer nofollow">Official site ↗<span class="sr-only"> (opens ${new URL(h).hostname} in a new tab)</span></a>`
    : html`<span class="nolink">${noLinkReason(o)}</span>`;
};

/** SQL: hides opportunities this workspace marked as applied in the given year. $1 must be the workspace id. */
const notAppliedIn = (year: number) => `NOT EXISTS (SELECT 1 FROM applications ap WHERE ap.workspace_id=$1 AND ap.opportunity_id=o.id AND ap.applied_year=${Math.trunc(year)} AND ap.status <> 'archived')`;
/** "Already applied" control: a year picker, or the applied tag with an undo button. */
export function appliedControl(req: any, base: string, o: any, year: number | undefined, edit: boolean, back: string, big = false) {
  const now = currentYear();
  if (year) {
    return html`<div class="applied ${year === now ? 'now' : 'past'}"><span class="tag applied-tag">${year === now ? `Applied in ${year}` : `You applied in ${year}`}</span>
      ${edit ? html`<form method="post" action="${base}/opportunities/${o.id}/applied/undo" class="inline">${csrfField(req)}<input type="hidden" name="back" value="${back}"><button class="linklike">Undo</button></form>` : ''}
      ${year !== now && edit ? html`<form method="post" action="${base}/opportunities/${o.id}/applied" class="inline">${csrfField(req)}<input type="hidden" name="back" value="${back}"><input type="hidden" name="year" value="${now}"><button class="linklike">Applied again in ${now}</button></form>` : ''}
    </div>`;
  }
  if (!edit) return '';
  return html`<form method="post" action="${base}/opportunities/${o.id}/applied" class="applied-form ${big ? 'big' : ''}">${csrfField(req)}<input type="hidden" name="back" value="${back}">
    <label class="sr-only" for="ay-${o.id}">Year you applied</label><select id="ay-${o.id}" name="year">${yearChoices().map((y) => html`<option value="${y}">${y}</option>`)}</select>
    <button class="secondary small">Already applied</button></form>`;
}

oppRouter.get('/w/:ws/opportunities', ...W('viewer'), ah(async (req, res) => {
  const ws = req.ws!;
  const tab = TABS[String(req.query.tab)] ? String(req.query.tab) : 'all';
  const type = TYPE_GROUPS[String(req.query.type)] ? String(req.query.type) : '';
  const f = {
    q: str(req.query.q, 200), stage: str(req.query.stage, 40), sector: str(req.query.sector, 40),
    status: str(req.query.status, 40), geo: str(req.query.geo, 20), minFit: num(String(req.query.min_fit ?? '')), elig: str(req.query.elig, 40),
    within: num(String(req.query.within ?? '')), verification: str(req.query.verification, 40), saved: req.query.saved === '1',
    showDismissed: req.query.dismissed === '1', showApplied: req.query.applied === '1', hideNotEligible: req.query.hide_ne === '1', sort: str(req.query.sort, 20) ?? 'relevance',
  };
  const profile = await loadMatchProfile(ws.id);
  const params: unknown[] = [ws.id, TABS[tab].types];
  const where = [VISIBLE, `o.lead_type = ANY($2)`];
  const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
  if (f.q) where.push(`(o.search @@ websearch_to_tsquery('english', ${p(f.q)}) OR org.name ILIKE ${p('%' + f.q.replace(/[%_]/g, '') + '%')})`);
  if (type) where.push(`o.category = ANY(${p(TYPE_GROUPS[type].cats)})`);
  if (f.stage) where.push(`${p(f.stage)} = ANY(o.stages)`);
  if (f.sector) where.push(`(${p(f.sector)} = ANY(o.sectors) OR 'any' = ANY(o.sectors))`);
  if (f.status) where.push(`o.status = ${p(f.status)}`);
  if (f.verification) where.push(`o.verification = ${p(f.verification)}`);
  if (f.within) where.push(`o.deadline_at BETWEEN now() AND now() + (${p(String(f.within))} || ' days')::interval AND o.deadline_basis IN ('confirmed','source_reported')`);
  if (profile.prefs.geo_scope === 'india_only' || f.geo === 'india') where.push(`o.is_international = false`);
  if (f.geo === 'international') where.push(`o.is_international = true`);
  if (f.saved) where.push(`s.state = 'saved'`);
  if (!f.showDismissed) where.push(`coalesce(s.state,'') <> 'dismissed'`);
  const year = currentYear();
  if (!f.showApplied) where.push(notAppliedIn(year));
  const rows = await q<any>(`SELECT o.*, org.name AS org_name, org.website AS org_website, org.submission_route, s.state AS saved_state, coalesce(o.freshness_days, 14) AS fresh_days
    FROM opportunities o LEFT JOIN organizations org ON org.id=o.organization_id LEFT JOIN saved_items s ON s.workspace_id=$1 AND s.opportunity_id=o.id
    WHERE ${where.join(' AND ')} LIMIT 500`, params);
  const crit = await criteriaFor(rows.map((r) => r.id));
  let items = rows.map((o) => ({ o, m: computeMatch(profile, toMatchOpp(o, crit[o.id] ?? [])) }));
  // Counts per type chip, before the type filter, so the chips show where results are.
  const typeCounts: Record<string, number> = {};
  if (true) {
    const cp: unknown[] = [ws.id, TABS[tab].types];
    const cw = [VISIBLE, `o.lead_type = ANY($2)`];
    if (profile.prefs.geo_scope === 'india_only') cw.push(`o.is_international = false`);
    for (const r of await q<any>(`SELECT o.category, count(*)::int AS n FROM opportunities o LEFT JOIN saved_items s ON s.workspace_id=$1 AND s.opportunity_id=o.id
      WHERE ${cw.join(' AND ')} AND coalesce(s.state,'') <> 'dismissed' ${f.showApplied ? '' : `AND ${notAppliedIn(year)}`} GROUP BY 1`, cp)) {
      for (const [k, g] of Object.entries(TYPE_GROUPS)) if (g.cats.includes(r.category)) typeCounts[k] = (typeCounts[k] ?? 0) + r.n;
      typeCounts[''] = (typeCounts[''] ?? 0) + r.n;
    }
  }
  if (f.minFit) items = items.filter((i) => i.m.fit >= f.minFit!);
  if (f.elig) items = items.filter((i) => i.m.eligibility === f.elig);
  if (f.hideNotEligible) items = items.filter((i) => i.m.eligibility !== 'Not eligible');
  if (f.sort === 'deadline') items.sort((a, b) => (a.o.deadline_at ? new Date(a.o.deadline_at).getTime() : Infinity) - (b.o.deadline_at ? new Date(b.o.deadline_at).getTime() : Infinity));
  else if (f.sort === 'checked') items.sort((a, b) => new Date(b.o.last_checked_at ?? 0).getTime() - new Date(a.o.last_checked_at ?? 0).getTime());
  else if (f.sort === 'fit') items.sort((a, b) => b.m.fitExact - a.m.fitExact);
  else items.sort((a, b) => b.m.rankingScore - a.m.rankingScore);
  const applied = await appliedYears(ws.id);
  const appliedNow = (await q<any>(`SELECT count(DISTINCT ap.opportunity_id)::int AS n FROM applications ap JOIN opportunities o ON o.id=ap.opportunity_id
    LEFT JOIN saved_items s ON s.workspace_id=$1 AND s.opportunity_id=o.id
    WHERE ap.workspace_id=$1 AND ap.applied_year=$3 AND ap.status <> 'archived' AND ${VISIBLE} AND o.lead_type = ANY($2)`, [ws.id, TABS[tab].types, year]))[0]?.n ?? 0;
  const edit = can(ws, 'fundraiser');
  const back = req.originalUrl;
  const base = `/w/${ws.id}`;
  const link = (t: string, ty: string) => `${base}/opportunities?tab=${t}${ty ? `&type=${ty}` : ''}`;
  const demoCount = items.filter((i) => i.o.is_demo).length;
  const comp = await profileCompleteness(ws.id);
  const okCount = items.filter((i) => ['Eligible', 'Likely eligible'].includes(i.m.eligibility) && i.o.lead_type !== 'historical').length;
  const soon = items.filter((i) => i.o.deadline_at && ['confirmed', 'source_reported'].includes(i.o.deadline_basis) && new Date(i.o.deadline_at).getTime() - Date.now() < 30 * 864e5 && new Date(i.o.deadline_at).getTime() > Date.now()).length;
  const moreOpen = !!(f.stage || f.sector || f.status || f.geo || f.minFit || f.elig || f.within || f.verification || f.saved || f.showDismissed);

  res.send(page(req, 'Find funding', html`
    <div class="finder-head">
      <h1>Find funding</h1>
      <p class="lede">Grants, government schemes, investors, venture debt, accelerators and prizes in one place. Each result shows how well it fits your profile and, separately, whether you look eligible.</p>
    </div>
    <nav aria-label="Funding type" class="chips">
      <a class="chip ${type ? '' : 'on'}" href="${link(tab, '')}" ${type ? '' : html`aria-current="page"`}>All types <span class="n">${typeCounts[''] ?? 0}</span></a>
      ${Object.entries(TYPE_GROUPS).map(([k, g]) => html`<a class="chip t-${k} ${type === k ? 'on' : ''}" href="${link(tab, k)}" ${type === k ? html`aria-current="page"` : ''}>${g.label} <span class="n">${typeCounts[k] ?? 0}</span></a>`)}
    </nav>
    <nav aria-label="Availability" class="tabs">${Object.entries(TABS).map(([k, t]) => html`<a class="${k === tab ? 'on' : ''}" href="${link(k, type)}" ${k === tab ? html`aria-current="page"` : ''}>${t.title}</a>`)}</nav>
    <p class="help">${TABS[tab].help} Searching ${profile.prefs.geo_scope === 'india_only' ? 'India only' : `India plus international (${profile.prefs.intl_priority.replace('_', ' ')})`}. <a href="${base}/profile">Change</a></p>
    <form method="get" class="searchbar" role="search"><input type="hidden" name="tab" value="${tab}">${type ? html`<input type="hidden" name="type" value="${type}">` : ''}
      <div class="sb-main">
        <label class="sr-only" for="f-q">Search</label><input id="f-q" name="q" type="text" value="${f.q ?? ''}" placeholder="Search by name, funder or keyword">
        <label class="sr-only" for="f-sort">Sort by</label><select id="f-sort" name="sort">${[['relevance', 'Best match'], ['fit', 'Highest fit'], ['deadline', 'Closing soonest'], ['checked', 'Recently checked']].map(([v, l]) => html`<option value="${v}" ${f.sort === v ? raw('selected') : ''}>${l}</option>`)}</select>
        <label class="toggle"><input type="checkbox" name="hide_ne" value="1" ${f.hideNotEligible ? html`checked` : ''}> Hide “Not eligible”</label>
        <button>Search</button>
      </div>
      <details class="more" ${moreOpen ? html`open` : ''}><summary>More filters</summary><div class="filters">
        ${select('Stage', 'stage', f.stage, ANY(STAGES))}
        ${select('Sector', 'sector', f.sector, ANY(SECTORS))}
        ${select('Status', 'status', f.status, ANY(LABELS.status))}
        ${profile.prefs.geo_scope === 'india_plus_international' ? select('Geography', 'geo', f.geo, [['', 'Any'], ['india', 'India'], ['international', 'International']]) : ''}
        ${select('Minimum fit', 'min_fit', f.minFit, [['', 'Any'], ['3', '3+'], ['4', '4+'], ['5', '5']])}
        ${select('Eligibility', 'elig', f.elig, [['', 'Any'], ...['Eligible', 'Likely eligible', 'Potential blocker', 'Not eligible', 'Cannot determine'].map((e) => [e, e] as [string, string])])}
        ${select('Deadline within', 'within', f.within, [['', 'Any time'], ['7', '7 days'], ['30', '30 days'], ['90', '90 days']])}
        ${select('Source', 'verification', f.verification, ANY(LABELS.verification))}
        <div class="field"><label><input type="checkbox" name="saved" value="1" ${f.saved ? html`checked` : ''}> Saved only</label><label><input type="checkbox" name="dismissed" value="1" ${f.showDismissed ? html`checked` : ''}> Include dismissed</label></div>
        <div class="field"><a href="${link(tab, type)}">Clear all filters</a></div>
      </div></details>
    </form>
    ${comp.pct < 70 && can(ws, 'fundraiser') ? setupPrompt(base, comp) : ''}
    <p class="summary" role="status"><strong>${items.length}</strong> result${items.length === 1 ? '' : 's'}${tab !== 'historical' ? html` · ${okCount} look eligible` : ''}${soon ? html` · ${soon} closing within 30 days` : ''}${demoCount ? html` · <span class="tag demo">${demoCount} synthetic demo</span>` : ''}${appliedNow ? html` · ${f.showApplied ? html`including ${appliedNow} you applied to in ${year} · <a href="${setParam(back, 'applied', '')}">Hide them</a>` : html`${appliedNow} already applied in ${year} hidden · <a href="${setParam(back, 'applied', '1')}">Show</a>`}` : ''}</p>
    ${items.length ? html`<div class="results">${items.map(({ o, m }) => {
      const hist = o.lead_type === 'historical';
      const blocker = m.criteria.find((c) => c.result === 'not_met');
      return html`<article class="opp cat-${o.category}">
        <div class="opp-main">
          <div class="opp-tags"><span class="typechip cat-${o.category}">${label('category', o.category)}</span> ${leadBadge(o.lead_type)} ${demoBadge(o.is_demo)} ${o.owner_workspace_id ? html`<span class="tag">Added by your team</span>` : ''} ${o.saved_state === 'saved' ? html`<span class="tag">Saved</span>` : ''}</div>
          <h3><a href="${base}/opportunities/${o.id}">${o.name}</a></h3>
          <p class="by">${o.org_name ? html`by ${o.org_name}` : 'Funder not recorded'}</p>
          ${o.summary ? html`<p class="sum">${o.summary}</p>` : ''}
          <dl class="facts">
            <div><dt>Amount</dt><dd>${amountRange(o.amount_min, o.amount_max, o.currency, o.amount_text)}</dd></div>
            <div><dt>Stage</dt><dd>${stageText(o.stages)}</dd></div>
            <div><dt>${hist ? 'When' : isInvestorLead(o.lead_type) ? 'Availability' : 'Deadline'}</dt><dd>${hist ? (o.historical_date ?? 'Not publicly confirmed') : availability(o)}</dd></div>
            <div><dt>Where</dt><dd>${geoText(o)}</dd></div>
          </dl>
          <p class="src">${freshLine(o.last_checked_at, o.fresh_days)} · ${label('verification', o.verification)}</p>
        </div>
        ${hist ? html`<div class="opp-side"><p class="muted">Past funding lead. No fit or eligibility shown.</p><div class="side-links">${officialBtn(o)}<a class="btn secondary small" href="${base}/opportunities/${o.id}">Details</a></div>${appliedControl(req, base, o, applied.get(o.id), edit, back)}</div>` : html`<div class="opp-side">
          ${fitScore(m.fit)}
          ${eligBadge(m.eligibility)}
          ${blocker ? html`<p class="why">${blocker.explanation}</p>` : ''}
          <div class="side-links">${officialBtn(o)}<a class="btn secondary small" href="${base}/opportunities/${o.id}">Details</a></div>
          ${appliedControl(req, base, o, applied.get(o.id), edit, back)}
        </div>`}
      </article>`;
    })}</div>`
      : empty('No matches for these filters', html`Try another funding type or <a href="${link('all', '')}">clear all filters</a>. You can also <a href="${base}/intake">add an opportunity from a link or poster</a>.`)}
  `).toString());
}));

oppRouter.get('/w/:ws/opportunities/:id', ...W('viewer'), ah(async (req, res) => {
  const ws = req.ws!;
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const o = await getVisibleOpportunity(ws.id, P(req).id);
  if (!o) throw new HttpError(404, 'Opportunity not found.');
  const profile = await loadMatchProfile(ws.id);
  const crit = (await criteriaFor([o.id]))[o.id] ?? [];
  const m = computeMatch(profile, toMatchOpp(o, crit));
  const sources = await q<any>(`SELECT * FROM opportunity_sources WHERE opportunity_id=$1 ORDER BY observed_at DESC`, [o.id]);
  const versions = await q<any>(`SELECT version, changed_fields, created_at FROM opportunity_versions WHERE opportunity_id=$1 ORDER BY version DESC LIMIT 10`, [o.id]);
  const saved = await one<any>(`SELECT * FROM saved_items WHERE workspace_id=$1 AND opportunity_id=$2`, [ws.id, o.id]);
  const deck = await one<any>(`SELECT d.id, v.id AS vid, v.extracted_text, v.filename, v.version FROM documents d JOIN document_versions v ON v.document_id=d.id WHERE d.workspace_id=$1 AND d.is_master_deck AND v.scan_status <> 'quarantined' ORDER BY v.version DESC LIMIT 1`, [ws.id]);
  const copy = await one<any>(`SELECT id FROM documents WHERE workspace_id=$1 AND opportunity_id=$2 AND derived_from_document_id IS NOT NULL`, [ws.id, o.id]);
  const related = o.organization_id ? await q<any>(`SELECT o.id, o.name, o.category, o.lead_type, o.is_demo FROM opportunities o WHERE o.organization_id=$2 AND o.id<>$3 AND ${VISIBLE} ORDER BY o.name LIMIT 6`, [ws.id, o.organization_id, o.id]) : [];
  const facts = await currentFacts(ws.id);
  const guidance = deck && o.lead_type !== 'historical' ? compareDeck(pagesOf(deck.extracted_text), o.deck_requirements ?? [], facts) : null;
  const base = `/w/${ws.id}`;
  const hist = o.lead_type === 'historical';
  const edit = can(ws, 'fundraiser');
  const tab = hist ? 'historical' : isInvestorLead(o.lead_type) ? 'investors' : 'current';
  const group = Object.entries(TYPE_GROUPS).find(([, g]) => g.cats.includes(o.category));
  const official = officialLink(o);
  const appliedYear = (await appliedYears(ws.id, [o.id])).get(o.id);
  await q(`UPDATE saved_items SET seen_version=$3 WHERE workspace_id=$1 AND opportunity_id=$2`, [ws.id, o.id, o.version]);

  res.send(page(req, o.name, html`
    <nav aria-label="Breadcrumb" class="crumbs"><a href="${base}/opportunities">Find funding</a> › ${group ? html`<a href="${base}/opportunities?tab=all&type=${group[0]}">${group[1].label}</a> › ` : ''}<span>${o.name}</span></nav>
    <header class="opp-head cat-${o.category}">
      <div class="opp-tags"><span class="typechip cat-${o.category}">${label('category', o.category)}</span> ${leadBadge(o.lead_type)} <span class="tag">${label('status', o.status)}</span> ${demoBadge(o.is_demo)}</div>
      <h1>${o.name}</h1>
      <p class="by">${o.org_name ? html`by ${o.org_name}` : 'Funder not recorded'}${o.org_website && !o.is_demo ? html` · ${extLink(o.org_website, 'website')}` : ''}</p>
      ${o.summary ? html`<p class="lede">${o.summary}</p>` : ''}
    </header>
    ${o.is_demo ? html`<div class="callout warn"><strong>Demo data.</strong> This is a synthetic record created to test FundScout. The organisation, programme, amounts and links are not real.</div>` : ''}
    ${o.owner_workspace_id ? html`<div class="callout">Added by your team from a link or poster. Visible only to this workspace. Details are as you confirmed them and have not been verified by FundScout.</div>` : ''}
    ${hist ? html`<p class="callout warn">Historical funding lead — not an open opportunity. Past funding may show relevance, but does not mean this funder is accepting applications now or that you are eligible.</p>` : ''}
    <div class="detail">
    <div class="detail-main">
    <section class="card glance" aria-labelledby="key">
      <h2 id="key">At a glance</h2>
      <table><tbody>
        <tr><th scope="row">${hist ? 'Amount reported' : 'Amount / terms'}</th><td>${amountRange(o.amount_min, o.amount_max, o.currency, o.amount_text)}${o.instrument ? ` · ${o.instrument}` : ''}${o.terms_text ? html`<br><span class="muted">${o.terms_text}</span>` : ''}</td></tr>
        <tr><th scope="row">Stage</th><td>${stageText(o.stages)}</td></tr>
        <tr><th scope="row">Sectors</th><td>${sectorText(o.sectors)}</td></tr>
        <tr><th scope="row">Where</th><td>${geoText(o)}</td></tr>
        ${hist ? html`<tr><th scope="row">Previously funded startup</th><td>${o.historical_startup ?? 'Not publicly confirmed'}${o.historical_description ? html`<br><span class="muted">${o.historical_description}</span>` : ''}</td></tr>
          <tr><th scope="row">Approximate date</th><td>${o.historical_date ?? 'Not publicly confirmed'}</td></tr>`
          : html`<tr><th scope="row">${isInvestorLead(o.lead_type) ? 'Availability' : 'Deadline'}</th><td>${availability(o)}${o.open_date ? html`<br><span class="muted">Opens ${o.open_date}</span>` : ''}</td></tr>`}
        ${isInvestorLead(o.lead_type) ? html`<tr><th scope="row">Official submission route</th><td>${o.submission_route ? extLink(o.submission_route) : 'Not publicly confirmed'}</td></tr>` : ''}
        <tr><th scope="row">Source</th><td>${label('verification', o.verification)} · confidence ${o.confidence}<br>${freshLine(o.last_checked_at, o.fresh_days)}</td></tr>
      </tbody></table>
      <p class="help">${LABELS.lead_help[o.lead_type]}</p>
    </section>

    ${!hist ? html`<section class="card"><h2>${eligBadge(m.eligibility)}</h2><p>${m.eligibilityReason}</p>
      ${m.criteria.length ? html`<table><thead><tr><th>Requirement</th><th>Source says</th><th>Your profile</th><th>Result</th><th>Evidence</th></tr></thead><tbody>
        ${m.criteria.map((c) => html`<tr><td>${c.label}${c.hard ? '' : html` <span class="muted">(preference)</span>`}</td><td>${c.operator === 'manual' ? html`<span class="muted">Check yourself:</span>` : c.requirement}${c.source_wording ? html`<br><span class="muted">“${c.source_wording}”</span>` : ''}</td>
          <td>${c.profileValue}</td><td>${resultBadge(c.result)}<br><span class="help">${c.explanation}</span></td><td>${c.evidence_url ? extLink(c.evidence_url, 'source') : 'No link recorded'}</td></tr>`)}
      </tbody></table>` : html`<p class="muted">No eligibility rules are recorded for this record yet. Read the official guidelines before applying.</p>`}
      ${m.criteria.some((c) => c.result === 'unknown') ? html`<p><a href="${base}/profile">Add missing details to your profile</a> to resolve unknown checks.</p>` : ''}
    </section>

    <section class="card"><h2>Why this fit score: ${m.fit} of 5 <span class="muted">(${m.fitExact.toFixed(1)})</span></h2>
      <p class="help">Fit shows how relevant this is to your profile. It is not the chance of getting funded. Unknown factors count as neutral and are marked.</p>
      <div class="bars">${m.factors.map((x) => html`<div class="bar-row"><span class="bl">${x.label} <span class="muted">${x.weight}%</span></span><span class="bt"><span class="bf ${x.value === null ? 'unk' : ''}" style="width:${x.value === null ? 50 : Math.round(x.value * 100)}%"></span></span><span class="bv">${x.value === null ? 'Unknown' : `${Math.round(x.value * 100)}%`}</span><span class="bw help">${x.explanation}</span></div>`)}</div>
      ${m.rankingNotes.length ? html`<p class="muted">${m.rankingNotes.join(' ')}</p>` : ''}
    </section>

    <section class="card"><h2>How to apply</h2>
      <p>${o.application_steps ?? 'Application steps are not recorded. Follow the official page.'}</p>
      <p>Application page: ${o.application_url ? extLink(o.application_url) : 'Not publicly confirmed'}</p>
      ${o.required_documents.length ? html`<p>Required documents (from source):</p><ul>${o.required_documents.map((d: string) => html`<li>${d}</li>`)}</ul>` : ''}
      <p class="help">FundScout never submits applications or contacts funders for you.</p>
    </section>` : ''}

    ${guidance ? html`<section class="card"><h2>Pitch deck check for this opportunity</h2>
      <p class="help">Compared with your master deck: ${deck.filename} (v${deck.version}). ${guidance.note}</p>
      ${guidance.explicit.length ? html`<h3>Funder's published requirements</h3><table><thead><tr><th>Requirement</th><th>In your deck</th><th>Suggestion</th><th>Source</th></tr></thead><tbody>
        ${guidance.explicit.map((g) => html`<tr><td>${g.requirement.label}${g.requirement.quote ? html`<br><span class="muted">“${g.requirement.quote}”</span>` : ''}</td><td>${g.status === 'missing' ? html`<span class="tag res-not_met">Appears missing</span>` : g.status === 'possibly_thin' ? html`<span class="tag elig-warn">Brief</span>` : html`<span class="tag res-met">Slide ${g.slides.join(', ')}</span>`}</td><td>${g.suggestion}</td><td>${g.requirement.source_url ? extLink(g.requirement.source_url, 'guidance') : ''}</td></tr>`)}
      </tbody></table>` : ''}
      ${guidance.general.length ? html`<h3>General suggestions (not funder requirements)</h3><ul>${guidance.general.map((g) => html`<li>${g.suggestion}</li>`)}</ul>` : ''}
      ${guidance.inconsistencies.length ? html`<h3>Possible inconsistencies</h3><ul>${guidance.inconsistencies.map((t) => html`<li>${t}</li>`)}</ul>` : ''}
      ${guidance.missingInfo.length ? html`<h3>Information you need to provide</h3><ul>${guidance.missingInfo.map((t) => html`<li>${t}</li>`)}</ul>` : ''}
      ${edit ? (copy ? html`<p>You have a working copy for this opportunity: <a href="${base}/documents/${copy.id}">open it</a>.</p>`
        : html`<form method="post" action="${base}/opportunities/${o.id}/working-copy">${csrfField(req)}<button class="secondary">Create a working copy of my deck for this opportunity</button>
          <span class="help">Your master deck stays unchanged. Upload revised versions to the copy.</span></form>`) : ''}
    </section>` : (!hist && !deck ? html`<section class="card"><p>Upload a master pitch deck on your <a href="${base}/profile">profile</a> to see deck suggestions for this opportunity.</p></section>` : '')}

    <section class="card"><h2>Evidence and sources</h2>
      ${sources.length ? html`<ul>${sources.map((s) => html`<li>${extLink(s.url)} — ${label('verification', s.verification)}, observed ${new Date(s.observed_at).toISOString().slice(0, 10)}${s.evidence_quote ? html`<br><span class="muted">“${s.evidence_quote}”</span>` : ''}</li>`)}</ul>` : html`<p>No sources recorded.</p>`}
      ${versions.length > 1 ? html`<details><summary>Change history</summary><ul>${versions.map((v) => html`<li>Version ${v.version} (${new Date(v.created_at).toISOString().slice(0, 10)}): ${v.changed_fields.join(', ') || 'created'}</li>`)}</ul></details>` : ''}
    </section>

    ${related.length ? html`<section class="card"><h2>More from ${o.org_name}</h2><ul class="related">${related.map((r) => html`<li><a href="${base}/opportunities/${r.id}">${r.name}</a> <span class="typechip cat-${r.category}">${label('category', r.category)}</span> ${leadBadge(r.lead_type)} ${demoBadge(r.is_demo)}</li>`)}</ul></section>` : ''}
    </div>

    <aside class="detail-side" aria-label="Your match and actions">
      ${official ? html`<a class="btn big" href="${official}" target="_blank" rel="noopener noreferrer nofollow">Visit official site ↗</a><p class="muted small">Opens ${new URL(official).hostname} in a new tab.</p>` : html`<p class="nolink">${noLinkReason(o)}</p>`}
      ${!hist ? html`<div class="side-score">${fitScore(m.fit)}<div>${eligBadge(m.eligibility)}</div></div>` : ''}
      ${appliedYear || edit ? html`<div class="side-applied"><p class="help">${appliedYear ? (appliedYear === currentYear() ? 'Hidden from your recommendations for the rest of this year.' : 'It will be recommended again this year. Check whether repeat applications are allowed.') : 'Applied before? Mark it so FundScout stops recommending it for that year.'}</p>${appliedControl(req, base, o, appliedYear, edit, `${base}/opportunities/${o.id}`, true)}</div>` : ''}
      ${edit ? html`<div class="side-actions">
        <form method="post" action="${base}/opportunities/${o.id}/save">${csrfField(req)}<input type="hidden" name="state" value="${saved?.state === 'saved' ? 'unsave' : 'saved'}"><button>${saved?.state === 'saved' ? 'Remove from saved' : 'Save'}</button></form>
        ${!hist ? html`<form method="post" action="${base}/applications">${csrfField(req)}<input type="hidden" name="opportunity_id" value="${o.id}"><button class="secondary">Track an application</button></form>` : ''}
        <form method="post" action="${base}/opportunities/${o.id}/save">${csrfField(req)}<input type="hidden" name="state" value="${saved?.state === 'dismissed' ? 'unsave' : 'dismissed'}"><button class="linklike">${saved?.state === 'dismissed' ? 'Undo dismiss' : 'Not relevant — dismiss'}</button></form>
      </div>` : ''}
      <p class="help">Last checked: ${freshLine(o.last_checked_at, o.fresh_days)}. Always confirm details on the official page before applying.</p>
    </aside>
    </div>
  `).toString());
}));

oppRouter.post('/w/:ws/opportunities/:id/save', ...W('fundraiser'), ah(async (req, res) => {
  const ws = req.ws!;
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const o = await getVisibleOpportunity(ws.id, P(req).id);
  if (!o) throw new HttpError(404, 'Not found');
  const st = req.body.state;
  if (st === 'unsave') await q(`DELETE FROM saved_items WHERE workspace_id=$1 AND opportunity_id=$2`, [ws.id, o.id]);
  else if (st === 'saved' || st === 'dismissed') {
    const stage = st === 'saved' && ['rolling_confirmed', 'potential_investor', 'availability_unknown', 'historical'].includes(o.lead_type) ? 'to_research' : null;
    await q(`INSERT INTO saved_items (workspace_id, opportunity_id, state, pipeline_stage, seen_version) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (workspace_id, opportunity_id) DO UPDATE SET state=$3, pipeline_stage=coalesce(saved_items.pipeline_stage,$4), updated_at=now()`, [ws.id, o.id, st, stage, o.version]);
  }
  flash(req, 'success', st === 'saved' ? 'Saved. You will get reminders and change alerts for it.' : st === 'dismissed' ? 'Dismissed. It will be hidden from results.' : 'Updated.');
  res.redirect(`/w/${ws.id}/opportunities/${o.id}`);
}));

oppRouter.post('/w/:ws/opportunities/:id/working-copy', ...W('fundraiser'), ah(async (req, res) => {
  const ws = req.ws!;
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const o = await getVisibleOpportunity(ws.id, P(req).id);
  const master = await one<any>(`SELECT d.id, v.* FROM documents d JOIN document_versions v ON v.document_id=d.id WHERE d.workspace_id=$1 AND d.is_master_deck ORDER BY v.version DESC LIMIT 1`, [ws.id]);
  if (!o || !master) throw new HttpError(404, 'Opportunity or master deck not found.');
  const docId = await tx(async (c) => {
    const buf = await storage.get(master.storage_key);
    const key = await storage.put(`ws/${ws.id}/docs`, buf); // independent copy; master is never modified
    const d = await one<any>(`INSERT INTO documents (workspace_id, title, kind, derived_from_document_id, derived_from_version_id, opportunity_id, created_by) VALUES ($1,$2,'pitch_deck',$3,$4,$5,$6) RETURNING id`,
      [ws.id, `Deck for: ${o.name}`.slice(0, 200), master.document_id, master.id, o.id, req.user!.id], c);
    await q(`INSERT INTO document_versions (document_id, workspace_id, version, storage_key, filename, mime, size_bytes, sha256, scan_status, change_note, extracted_text, uploaded_by)
      VALUES ($1,$2,1,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [d.id, ws.id, key, master.filename, master.mime, master.size_bytes, master.sha256, master.scan_status, `Copied from master deck v${master.version}`, master.extracted_text, req.user!.id], c);
    await audit({ actor: req.user!.id, workspace: ws.id, action: 'document.working_copy', objectType: 'document', objectId: d.id, ip: req.ip }, c);
    return d.id;
  });
  flash(req, 'success', 'Working copy created. Upload your revised deck as a new version here; the master deck is unchanged.');
  res.redirect(`/w/${ws.id}/documents/${docId}`);
}));

const safeBack = (ws: string, v: unknown, fallback: string) => typeof v === 'string' && v.startsWith(`/w/${ws}/`) && !v.startsWith('//') && !/[\r\n\\]/.test(v) ? v : fallback;

oppRouter.post('/w/:ws/opportunities/:id/applied', ...W('fundraiser'), ah(async (req, res) => {
  const ws = req.ws!;
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const o = await getVisibleOpportunity(ws.id, P(req).id);
  if (!o) throw new HttpError(404, 'Not found');
  const year = Number(req.body.year);
  if (!yearChoices().includes(year)) throw new HttpError(400, 'Pick a year from the list.');
  await markApplied(ws.id, req.user!.id, o, year, req.ip);
  flash(req, 'success', year === currentYear()
    ? `Marked as applied in ${year}. It is hidden from your recommendations for the rest of ${year} and listed in Track applications.`
    : `Marked as applied in ${year}. It stays in your recommendations for ${currentYear()}, labelled “You applied in ${year}”.`);
  res.redirect(safeBack(ws.id, req.body.back, `/w/${ws.id}/opportunities/${o.id}`));
}));

oppRouter.post('/w/:ws/opportunities/:id/applied/undo', ...W('fundraiser'), ah(async (req, res) => {
  const ws = req.ws!;
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const o = await getVisibleOpportunity(ws.id, P(req).id);
  if (!o) throw new HttpError(404, 'Not found');
  await undoApplied(ws.id, req.user!.id, o.id, req.ip);
  flash(req, 'success', 'Undone. It is back in your recommendations.');
  res.redirect(safeBack(ws.id, req.body.back, `/w/${ws.id}/opportunities/${o.id}`));
}));
