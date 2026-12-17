import { Router } from 'express';
import { q, one, tx } from '../db.js';
import { ah, flash, str, num, HttpError, uuidOk, P } from '../lib/http.js';
import { html, extLink } from '../lib/html.js';
import { page, csrfField, leadBadge, fitBadge, eligBadge, resultBadge, deadlineLine, freshLine, demoBadge, empty, select, field, opts } from '../views/layout.js';
import { requireLogin, workspaceAccess, can } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { loadMatchProfile, VISIBLE, criteriaFor, toMatchOpp, getVisibleOpportunity, snapshotOpportunity, currentFacts } from '../domain/repo.js';
import { computeMatch } from '../domain/matching.js';
import { label, amountRange, LABELS } from '../domain/format.js';
import { STAGES, FUNDING_TYPES, SECTORS } from '../domain/options.js';
import { compareDeck } from '../domain/deckGuidance.js';
import { pagesOf } from '../lib/docs.js';
import { storage } from '../lib/storage.js';

export const oppRouter = Router();
const W = (min: 'viewer' | 'fundraiser' | 'owner') => [requireLogin, workspaceAccess(min)];

const TABS: Record<string, { title: string; types: string[]; help: string }> = {
  current: { title: 'Open calls & schemes', types: ['open_call', 'availability_unknown'], help: 'Programmes with an application window, plus records whose availability is not yet confirmed.' },
  investors: { title: 'Rolling & investor leads', types: ['rolling_confirmed', 'potential_investor'], help: 'Organisations that may take pitches at any time. “Rolling applications confirmed” means they say so publicly; “Potential investor lead” means it is not confirmed.' },
  historical: { title: 'Historical funding leads', types: ['historical'], help: 'Funding activity from the past five years that may show who backs startups like yours. These are not open opportunities.' },
};

oppRouter.get('/w/:ws/opportunities', ...W('viewer'), ah(async (req, res) => {
  const ws = req.ws!;
  const tab = TABS[String(req.query.tab)] ? String(req.query.tab) : 'current';
  const f = {
    q: str(req.query.q, 200), category: str(req.query.category, 40), stage: str(req.query.stage, 40), sector: str(req.query.sector, 40),
    status: str(req.query.status, 40), geo: str(req.query.geo, 20), minFit: num(String(req.query.min_fit ?? '')), elig: str(req.query.elig, 40),
    within: num(String(req.query.within ?? '')), verification: str(req.query.verification, 40), saved: req.query.saved === '1',
    showDismissed: req.query.dismissed === '1', sort: str(req.query.sort, 20) ?? 'relevance',
  };
  const profile = await loadMatchProfile(ws.id);
  const params: unknown[] = [ws.id, TABS[tab].types];
  const where = [VISIBLE, `o.lead_type = ANY($2)`];
  const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
  if (f.q) where.push(`(o.search @@ websearch_to_tsquery('english', ${p(f.q)}) OR org.name ILIKE ${p('%' + f.q.replace(/[%_]/g, '') + '%')})`);
  if (f.category) where.push(`o.category = ${p(f.category)}`);
  if (f.stage) where.push(`${p(f.stage)} = ANY(o.stages)`);
  if (f.sector) where.push(`${p(f.sector)} = ANY(o.sectors)`);
  if (f.status) where.push(`o.status = ${p(f.status)}`);
  if (f.verification) where.push(`o.verification = ${p(f.verification)}`);
  if (f.within) where.push(`o.deadline_at BETWEEN now() AND now() + (${p(String(f.within))} || ' days')::interval AND o.deadline_basis IN ('confirmed','source_reported')`);
  if (profile.prefs.geo_scope === 'india_only' || f.geo === 'india') where.push(`o.is_international = false`);
  if (f.geo === 'international') where.push(`o.is_international = true`);
  if (f.saved) where.push(`s.state = 'saved'`);
  if (!f.showDismissed) where.push(`coalesce(s.state,'') <> 'dismissed'`);
  const rows = await q<any>(`SELECT o.*, org.name AS org_name, s.state AS saved_state, coalesce(o.freshness_days, 14) AS fresh_days
    FROM opportunities o LEFT JOIN organizations org ON org.id=o.organization_id LEFT JOIN saved_items s ON s.workspace_id=$1 AND s.opportunity_id=o.id
    WHERE ${where.join(' AND ')} LIMIT 500`, params);
  const crit = await criteriaFor(rows.map((r) => r.id));
  let items = rows.map((o) => ({ o, m: computeMatch(profile, toMatchOpp(o, crit[o.id] ?? [])) }));
  if (f.minFit) items = items.filter((i) => i.m.fit >= f.minFit!);
  if (f.elig) items = items.filter((i) => i.m.eligibility === f.elig);
  if (f.sort === 'deadline') items.sort((a, b) => (a.o.deadline_at ? new Date(a.o.deadline_at).getTime() : Infinity) - (b.o.deadline_at ? new Date(b.o.deadline_at).getTime() : Infinity));
  else if (f.sort === 'checked') items.sort((a, b) => new Date(b.o.last_checked_at ?? 0).getTime() - new Date(a.o.last_checked_at ?? 0).getTime());
  else items.sort((a, b) => b.m.rankingScore - a.m.rankingScore);
  const base = `/w/${ws.id}`;
  const qs = (t: string) => `${base}/opportunities?tab=${t}`;
  const demoCount = items.filter((i) => i.o.is_demo).length;

  res.send(page(req, 'Find funding', html`
    <h1>Find funding</h1>
    <nav aria-label="Result types" class="row">${Object.entries(TABS).map(([k, t]) => html`<a class="btn ${k === tab ? '' : 'secondary'}" href="${qs(k)}" ${k === tab ? html`aria-current="page"` : ''}>${t.title}</a>`)}</nav>
    <p class="help">${TABS[tab].help}</p>
    <p class="help">Searching: ${profile.prefs.geo_scope === 'india_only' ? 'India only' : `India plus international (${profile.prefs.intl_priority.replace('_', ' ')})`}. <a href="${base}/profile">Change</a></p>
    <form method="get" class="filters" role="search"><input type="hidden" name="tab" value="${tab}">
      ${field('Search', 'q', f.q, { placeholder: 'Name, funder, keyword' })}
      ${select('Funding type', 'category', f.category, opts(FUNDING_TYPES))}
      ${select('Stage', 'stage', f.stage, opts(STAGES))}
      ${select('Sector', 'sector', f.sector, opts(SECTORS))}
      ${select('Status', 'status', f.status, opts(LABELS.status))}
      ${profile.prefs.geo_scope === 'india_plus_international' ? select('Geography', 'geo', f.geo, [['', 'All'], ['india', 'India'], ['international', 'International']]) : ''}
      ${select('Minimum fit', 'min_fit', f.minFit, [['', 'Any'], ['3', '3+'], ['4', '4+'], ['5', '5']])}
      ${select('Eligibility', 'elig', f.elig, [['', 'Any'], ...['Eligible', 'Likely eligible', 'Potential blocker', 'Not eligible', 'Cannot determine'].map((e) => [e, e] as [string, string])])}
      ${select('Deadline within', 'within', f.within, [['', 'Any time'], ['7', '7 days'], ['30', '30 days'], ['90', '90 days']])}
      ${select('Source verification', 'verification', f.verification, opts(LABELS.verification))}
      ${select('Sort by', 'sort', f.sort, [['relevance', 'Relevance'], ['deadline', 'Deadline'], ['checked', 'Recently checked']])}
      <div class="field"><label><input type="checkbox" name="saved" value="1" ${f.saved ? html`checked` : ''}> Saved only</label><label><input type="checkbox" name="dismissed" value="1" ${f.showDismissed ? html`checked` : ''}> Include dismissed</label></div>
      <div><button>Apply filters</button> <a href="${qs(tab)}">Clear</a></div>
    </form>
    <p role="status">${items.length} result${items.length === 1 ? '' : 's'}${demoCount ? html` · <strong>${demoCount} are synthetic demo records</strong>` : ''}</p>
    ${items.length ? items.map(({ o, m }) => html`<article class="card">
        <h3><a href="${base}/opportunities/${o.id}">${o.name}</a> ${demoBadge(o.is_demo)} ${o.owner_workspace_id ? html`<span class="tag">Added by your team</span>` : ''}</h3>
        <div class="meta"><span>${o.org_name ?? 'Funder not recorded'}</span> · <span>${label('category', o.category)}</span> · <span>${amountRange(o.amount_min, o.amount_max, o.currency, o.amount_text)}</span></div>
        <div class="meta">${leadBadge(o.lead_type)} ${o.lead_type !== 'historical' ? fitBadge(m.fit) : ''} ${o.lead_type !== 'historical' ? eligBadge(m.eligibility) : ''} <span class="tag">${label('status', o.status)}</span> ${o.saved_state === 'saved' ? html`<span class="tag">Saved</span>` : ''}</div>
        ${o.lead_type === 'historical' ? html`<div class="meta">Funded: ${o.historical_startup ?? 'Not publicly confirmed'} · When: ${o.historical_date ?? 'Not publicly confirmed'}</div>` : html`<div class="meta">${deadlineLine(o)}</div>`}
        ${m.criteria.filter((c) => c.result === 'not_met').slice(0, 2).map((c) => html`<p class="tag res-not_met">${c.explanation}</p>`)}
        <div class="meta">${freshLine(o.last_checked_at, o.fresh_days)} · <span class="muted">${label('verification', o.verification)}</span></div>
      </article>`)
      : empty('No matches for these filters', html`Try clearing filters${tab === 'current' ? ', or check the investor and historical tabs' : ''}. You can also <a href="${base}/intake">add an opportunity from a link or poster</a>.`)}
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
  const facts = await currentFacts(ws.id);
  const guidance = deck && o.lead_type !== 'historical' ? compareDeck(pagesOf(deck.extracted_text), o.deck_requirements ?? [], facts) : null;
  const base = `/w/${ws.id}`;
  const hist = o.lead_type === 'historical';
  const edit = can(ws, 'fundraiser');
  await q(`UPDATE saved_items SET seen_version=$3 WHERE workspace_id=$1 AND opportunity_id=$2`, [ws.id, o.id, o.version]);

  res.send(page(req, o.name, html`
    <p><a href="${base}/opportunities?tab=${hist ? 'historical' : ['rolling_confirmed', 'potential_investor'].includes(o.lead_type) ? 'investors' : 'current'}">← Back to results</a></p>
    <h1>${o.name}</h1>
    ${o.is_demo ? html`<div class="callout warn"><strong>Demo data.</strong> This is a synthetic record created to test FundScout. The organisation, programme, amounts and links are not real.</div>` : ''}
    ${o.owner_workspace_id ? html`<div class="callout">Added by your team from a link or poster. Visible only to this workspace. Details are as you confirmed them and have not been verified by FundScout.</div>` : ''}
    <div class="meta">${leadBadge(o.lead_type)} <span class="tag">${label('status', o.status)}</span> <span class="tag">${label('verification', o.verification)}</span> <span class="tag">Confidence: ${o.confidence}</span></div>
    <p class="help">${LABELS.lead_help[o.lead_type]}</p>
    <section class="card" aria-labelledby="key">
      <h2 id="key" style="margin-top:0">Key details</h2>
      <table><tbody>
        <tr><th scope="row">Funder / organisation</th><td>${o.org_name ?? 'Not recorded'} ${o.org_website ? extLink(o.org_website, 'official website') : ''}</td></tr>
        <tr><th scope="row">Type</th><td>${label('category', o.category)}${o.instrument ? ` · ${o.instrument}` : ''}</td></tr>
        <tr><th scope="row">${hist ? 'Amount reported' : 'Amount'}</th><td>${amountRange(o.amount_min, o.amount_max, o.currency, o.amount_text)}</td></tr>
        ${hist ? html`<tr><th scope="row">Previously funded startup</th><td>${o.historical_startup ?? 'Not publicly confirmed'}${o.historical_description ? html`<br><span class="muted">${o.historical_description}</span>` : ''}</td></tr>
          <tr><th scope="row">Approximate date</th><td>${o.historical_date ?? 'Not publicly confirmed'}</td></tr>`
          : html`<tr><th scope="row">Deadline</th><td>${deadlineLine(o)}</td></tr>${o.open_date ? html`<tr><th scope="row">Opens</th><td>${o.open_date}</td></tr>` : ''}`}
        ${['rolling_confirmed', 'potential_investor'].includes(o.lead_type) ? html`<tr><th scope="row">Accepts pitches on an ongoing basis?</th><td>${o.accepts_rolling_pitches === 'confirmed' ? 'Yes — stated publicly (see evidence)' : o.accepts_rolling_pitches === 'not_stated' ? 'Not stated publicly' : 'Unknown'}</td></tr>
          <tr><th scope="row">Official submission route</th><td>${o.submission_route ? extLink(o.submission_route) : 'Not publicly confirmed'}</td></tr>` : ''}
        <tr><th scope="row">Last checked</th><td>${freshLine(o.last_checked_at, o.fresh_days)}</td></tr>
        <tr><th scope="row">Sectors · stages · geography</th><td>${o.sectors.join(', ') || 'Not stated'} · ${o.stages.join(', ') || 'Not stated'} · ${o.geographies.join(', ') || 'Not stated'}</td></tr>
      </tbody></table>
      ${o.summary ? html`<p>${o.summary}</p>` : ''}
      ${hist ? html`<p class="callout warn">Historical funding lead — not an open opportunity. Past funding may show relevance, but does not mean this funder is accepting applications now or that you are eligible.</p>` : ''}
    </section>

    ${!hist ? html`<section class="card"><h2 style="margin-top:0">Fit: ${fitBadge(m.fit)} <span class="muted">(${m.fitExact.toFixed(1)} of 5)</span></h2>
      <p class="help">Fit shows how relevant this is to your profile. It is not the chance of getting funded. Unknown factors count as neutral and are marked.</p>
      <table><thead><tr><th>Factor</th><th>Weight</th><th>Match</th><th>Why</th></tr></thead><tbody>
      ${m.factors.map((x) => html`<tr><td>${x.label}</td><td>${x.weight}%</td><td>${x.value === null ? 'Unknown' : `${Math.round(x.value * 100)}%`}</td><td>${x.explanation}</td></tr>`)}
      </tbody></table>
      ${m.rankingNotes.length ? html`<p class="muted">${m.rankingNotes.join(' ')}</p>` : ''}
    </section>

    <section class="card"><h2 style="margin-top:0">${eligBadge(m.eligibility)}</h2><p>${m.eligibilityReason}</p>
      ${m.criteria.length ? html`<table><thead><tr><th>Requirement</th><th>Source says</th><th>Your profile</th><th>Result</th><th>Evidence</th></tr></thead><tbody>
        ${m.criteria.map((c) => html`<tr><td>${c.label}${c.hard ? '' : html` <span class="muted">(preference)</span>`}</td><td>${c.requirement}${c.source_wording ? html`<br><span class="muted">“${c.source_wording}”</span>` : ''}</td>
          <td>${c.profileValue}</td><td>${resultBadge(c.result)}<br><span class="help">${c.explanation}</span></td><td>${c.evidence_url ? extLink(c.evidence_url, 'source') : 'No link recorded'}</td></tr>`)}
      </tbody></table>` : html`<p class="muted">No eligibility rules are recorded for this record yet. Read the official guidelines before applying.</p>`}
      ${m.criteria.some((c) => c.result === 'unknown') ? html`<p><a href="${base}/profile">Add missing details to your profile</a> to resolve unknown checks.</p>` : ''}
    </section>` : ''}

    ${!hist ? html`<section class="card"><h2 style="margin-top:0">How to apply</h2>
      <p>${o.application_steps ?? 'Application steps are not recorded. Follow the official page.'}</p>
      <p>Application page: ${o.application_url ? extLink(o.application_url) : 'Not publicly confirmed'}</p>
      ${o.required_documents.length ? html`<p>Required documents (from source):</p><ul>${o.required_documents.map((d: string) => html`<li>${d}</li>`)}</ul>` : ''}
      ${o.terms_text ? html`<p>Disclosed terms: ${o.terms_text}</p>` : ''}
      <p class="help">FundScout never submits applications or contacts funders for you.</p>
    </section>` : ''}

    ${guidance ? html`<section class="card"><h2 style="margin-top:0">Pitch deck check for this opportunity</h2>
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

    <section class="card"><h2 style="margin-top:0">Evidence and sources</h2>
      ${sources.length ? html`<ul>${sources.map((s) => html`<li>${extLink(s.url)} — ${label('verification', s.verification)}, observed ${new Date(s.observed_at).toISOString().slice(0, 10)}${s.evidence_quote ? html`<br><span class="muted">“${s.evidence_quote}”</span>` : ''}</li>`)}</ul>` : html`<p>No sources recorded.</p>`}
      ${versions.length > 1 ? html`<details><summary>Change history</summary><ul>${versions.map((v) => html`<li>Version ${v.version} (${new Date(v.created_at).toISOString().slice(0, 10)}): ${v.changed_fields.join(', ') || 'created'}</li>`)}</ul></details>` : ''}
    </section>

    ${edit ? html`<section class="row">
      <form method="post" action="${base}/opportunities/${o.id}/save">${csrfField(req)}<input type="hidden" name="state" value="${saved?.state === 'saved' ? 'unsave' : 'saved'}"><button>${saved?.state === 'saved' ? 'Remove from saved' : 'Save'}</button></form>
      <form method="post" action="${base}/opportunities/${o.id}/save">${csrfField(req)}<input type="hidden" name="state" value="${saved?.state === 'dismissed' ? 'unsave' : 'dismissed'}"><button class="secondary">${saved?.state === 'dismissed' ? 'Undo dismiss' : 'Not relevant — dismiss'}</button></form>
      ${!hist ? html`<form method="post" action="${base}/applications">${csrfField(req)}<input type="hidden" name="opportunity_id" value="${o.id}"><button class="secondary">Track an application</button></form>` : ''}
    </section>` : ''}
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
