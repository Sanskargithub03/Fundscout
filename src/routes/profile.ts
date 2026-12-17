import { Router } from 'express';
import { q, one, tx } from '../db.js';
import { ah, flash, str, num, list, HttpError, uuidOk, P } from '../lib/http.js';
import { html } from '../lib/html.js';
import { page, csrfField, field, textarea, select, checkboxes, verifySelect, opts, empty } from '../views/layout.js';
import { requireLogin, workspaceAccess, can } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { getProfile, getPrefs, currentFacts, notify } from '../domain/repo.js';
import { STAGES, FUNDING_TYPES, ENTITY_TYPES, SECTORS, THEMES, BUSINESS_MODELS, FACT_KEYS } from '../domain/options.js';
import { money } from '../domain/format.js';
import { upload, storeUpload, pagesOf } from '../lib/docs.js';
import { ALLOWED } from '../lib/uploads.js';
import { csrf } from '../lib/auth.js';
import { proposeFromDeck } from '../domain/extract/text.js';
import { aiEnabled, aiPropose } from '../domain/extract/ai.js';
import { DEFAULT_WEIGHTS } from '../domain/matching.js';

export const profileRouter = Router();
const W = (min: 'viewer' | 'fundraiser' | 'owner') => [requireLogin, workspaceAccess(min)];

profileRouter.get('/w/:ws/profile', ...W('viewer'), ah(async (req, res) => {
  const ws = req.ws!;
  const [p, prefs, facts] = await Promise.all([getProfile(ws.id), getPrefs(ws.id), currentFacts(ws.id)]);
  const w = await one<any>(`SELECT legal_name, trading_name FROM workspaces WHERE id=$1`, [ws.id]);
  const deck = await one<any>(`SELECT d.id, v.id AS vid, v.filename, v.created_at, v.version FROM documents d JOIN document_versions v ON v.document_id=d.id WHERE d.workspace_id=$1 AND d.is_master_deck ORDER BY v.version DESC LIMIT 1`, [ws.id]);
  const pendingEx = await one<any>(`SELECT id FROM deck_extractions WHERE workspace_id=$1 AND status='proposed' ORDER BY created_at DESC LIMIT 1`, [ws.id]);
  const editable = can(ws, 'fundraiser');
  const weights = { ...DEFAULT_WEIGHTS, ...(prefs.weights ?? {}) };
  const fs = p.field_status ?? {};
  res.send(page(req, 'Startup profile', html`
    <h1>Startup profile</h1>
    ${editable ? html`<p><a class="btn secondary" href="/w/${ws.id}/setup?step=1">Use the guided setup instead</a></p>` : ''}
    <p>This profile is private to your workspace. It is used to rank opportunities and check eligibility rules. Leave anything you are unsure about as “Unknown”.</p>
    <section class="card"><h2>Master pitch deck</h2>
      ${deck ? html`<p>Current master deck: <strong>${deck.filename}</strong> (version ${deck.version}, uploaded ${new Date(deck.created_at).toISOString().slice(0, 10)}). <a href="/w/${ws.id}/documents/${deck.id}">View versions</a></p>` : html`<p>Upload your master deck to pre-fill this profile. You will review every suggested value before anything is saved.</p>`}
      ${pendingEx ? html`<p class="callout">Suggestions from your deck are waiting for review. <a href="/w/${ws.id}/profile/extractions/${pendingEx.id}">Review suggestions</a></p>` : ''}
      ${editable ? html`<form method="post" action="/w/${ws.id}/profile/deck" enctype="multipart/form-data">
        <input type="hidden" name="_csrf" value="${req.csrfToken}">
        <div class="field" id="f-deck"><label for="deck">Pitch deck (PDF or PPTX)</label><input id="deck" type="file" name="file" accept=".pdf,.pptx" required></div>
        <label><input type="checkbox" name="consent" value="1" required> I agree to FundScout reading this deck to suggest profile details. ${aiEnabled() ? 'Text (with emails and phone numbers removed) will be sent to the configured AI provider under no-training settings.' : 'Processing happens on FundScout’s own server; nothing is sent to an external AI service.'} The deck stays private to this workspace and is never used to train AI models.</label>
        <p><button>Upload and suggest details</button></p></form>` : ''}
    </section>

    <form method="post" action="/w/${ws.id}/profile" class="card">${csrfField(req)}
      <h2>Company</h2>
      ${field('Legal name', 'legal_name', w.legal_name, { required: true })}
      ${field('Trading name', 'trading_name', w.trading_name)}
      ${field('Website', 'website', p.website, { type: 'url', placeholder: 'https://' })}
      ${field('Country of incorporation', 'country_of_incorporation', p.country_of_incorporation, { help: 'Two-letter code, e.g. IN for India.' })}
      ${field('Operating geographies', 'operating_geographies', (p.operating_geographies ?? []).join(', '), { help: 'Comma-separated, e.g. IN-MH, IN-KA for Maharashtra and Karnataka, or IN for India-wide.' })}
      ${field('Incorporation date', 'incorporation_date', p.incorporation_date, { type: 'date' })}
      ${select('Entity type', 'entity_type', p.entity_type, opts(ENTITY_TYPES))}
      ${textarea('What the company does', 'description', p.description)}
      ${textarea('Mission', 'mission', p.mission)}
      <h2>Business</h2>
      ${select('Sector', 'sector', p.sector, opts(SECTORS))}
      ${field('Sub-sector', 'sub_sector', p.sub_sector)}
      ${select('Business model', 'business_model', p.business_model, opts(BUSINESS_MODELS))}
      ${field('Customer type', 'customer_type', p.customer_type, { help: 'e.g. smallholder farmers, FPOs, banks' })}
      ${select('Stage', 'stage', p.stage, opts(STAGES))}
      ${field('Technology focus', 'technology_focus', (p.technology_focus ?? []).join(', '), { help: 'Comma-separated, e.g. ai, satellite imagery' })}
      ${checkboxes('Themes', 'themes', p.themes ?? [], Object.entries(THEMES))}
      ${select('How sure are the company details above?', 'company_status', fs.company ?? 'self_reported', [['self_reported', 'Self-reported'], ['verified', 'Verified'], ['unknown', 'Unknown']])}

      <h2>Fundraising preferences</h2>
      ${checkboxes('Funding types you want', 'funding_types', prefs.funding_types ?? [], Object.entries(FUNDING_TYPES))}
      ${checkboxes('Stages you are raising for', 'stages', prefs.stages ?? [], Object.entries(STAGES))}
      ${field('Target amount', 'target_amount', prefs.target_amount, { type: 'number', help: 'Full number, e.g. 5000000 for ₹50 lakh.' })}
      ${select('Currency', 'currency', prefs.currency, [['INR', 'INR (₹)'], ['USD', 'USD ($)'], ['EUR', 'EUR (€)'], ['GBP', 'GBP (£)']])}
      ${field('Preferred instrument', 'instrument', prefs.instrument, { help: 'e.g. grant, equity, SAFE / convertible note, debt' })}
      ${field('Fundraising timeline', 'timeline', prefs.timeline, { help: 'e.g. close by June 2027' })}
      ${textarea('Intended use of funds', 'use_of_funds', prefs.use_of_funds)}
      ${select('Where should we look?', 'geo_scope', prefs.geo_scope, [['india_only', 'India only'], ['india_plus_international', 'India plus international']], false as any)}
      ${select('If international: what should come first?', 'intl_priority', prefs.intl_priority, [['india_first', 'Indian results first'], ['balanced', 'No preference'], ['international_first', 'International results first']])}
      ${select('When a hard requirement is not met', 'blocker_policy', prefs.blocker_policy, [['flag_and_rank_lower', 'Show it, but rank it lower'], ['flag_only', 'Show it and keep ranking by fit only']])}
      <details><summary>Advanced: fit score weights</summary>
        <p class="help">How much each factor counts toward the 1–5 fit score. Numbers are relative and are normalised. Fit shows relevance, not your chance of funding.</p>
        ${Object.entries(weights).map(([k, v]) => field(`${k[0].toUpperCase()}${k.slice(1)} weight`, `w_${k}`, v, { type: 'number' }))}
      </details>
      ${editable ? html`<button>Save profile</button>` : html`<p class="muted">You have read-only access.</p>`}
    </form>

    <section class="card"><h2>Traction and eligibility facts</h2>
      <p>Facts that change over time are kept with dates. Adding a new value keeps the old one in history.</p>
      <table><thead><tr><th>Fact</th><th>Current value</th><th>Period / as of</th><th>Status</th><th>Source</th></tr></thead><tbody>
      ${Object.entries(FACT_KEYS).map(([k, meta]) => {
        const f = facts[k];
        return html`<tr><td>${meta.label}</td><td>${f ? (meta.money ? money(f.value_num, f.currency) : f.value_text ?? f.value_num) : html`<span class="muted">Unknown</span>`}</td>
          <td>${f ? [f.period, f.valid_from].filter(Boolean).join(' · ') : ''}</td><td>${f ? f.verification.replace('_', '-') : ''}</td><td>${f ? (f.origin === 'deck' ? 'From deck (confirmed by you)' : 'Entered manually') : ''}</td></tr>`;
      })}</tbody></table>
      ${editable ? html`<form method="post" action="/w/${ws.id}/profile/facts">${csrfField(req)}
        <h3>Add or update a fact</h3>
        ${select('Fact', 'key', '', Object.entries(FACT_KEYS).map(([k, m]) => [k, m.label] as [string, string]))}
        ${field('Number (if numeric)', 'value_num', '', { type: 'number', help: 'Full number, no lakh/crore shorthand.' })}
        ${field('Text value (if not numeric)', 'value_text', '')}
        ${select('Currency (for money)', 'currency', 'INR', [['', 'Not money'], ['INR', 'INR'], ['USD', 'USD'], ['EUR', 'EUR'], ['GBP', 'GBP']])}
        ${field('Period', 'period', '', { help: 'e.g. FY2025-26 or Trailing 12 months to Nov 2026' })}
        ${field('Effective date', 'valid_from', '', { type: 'date' })}
        ${verifySelect('verification', 'self_reported')}
        <button>Save fact</button></form>` : ''}
      <p><a href="/w/${ws.id}/profile/facts/history">See fact history</a></p>
    </section>`).toString());
}));

profileRouter.post('/w/:ws/profile', ...W('fundraiser'), ah(async (req, res) => {
  const ws = req.ws!; const b = req.body;
  const pick = (v: unknown, allowed: object) => (typeof v === 'string' && v in allowed ? v : null);
  const date = typeof b.incorporation_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.incorporation_date) ? b.incorporation_date : null;
  const weights: Record<string, number> = {};
  for (const k of Object.keys(DEFAULT_WEIGHTS)) { const n = num(b[`w_${k}`]); if (n !== null && n >= 0 && n <= 100) weights[k] = n; }
  await tx(async (c) => {
    if (str(b.legal_name, 200)) await q(`UPDATE workspaces SET legal_name=$2, trading_name=$3 WHERE id=$1`, [ws.id, str(b.legal_name, 200), str(b.trading_name, 200)], c);
    await q(`UPDATE startup_profiles SET website=$2, country_of_incorporation=$3, operating_geographies=$4, incorporation_date=$5, entity_type=$6, description=$7, mission=$8,
      sector=$9, sub_sector=$10, business_model=$11, customer_type=$12, stage=$13, technology_focus=$14, themes=$15, field_status=jsonb_set(field_status,'{company}',to_jsonb($16::text)), updated_at=now() WHERE workspace_id=$1`,
      [ws.id, str(b.website, 300), str(b.country_of_incorporation, 10)?.toUpperCase() ?? null, list(b.operating_geographies).map((s) => s.toUpperCase()), date, pick(b.entity_type, ENTITY_TYPES),
       str(b.description), str(b.mission), pick(b.sector, SECTORS), str(b.sub_sector, 200), pick(b.business_model, BUSINESS_MODELS), str(b.customer_type, 200), pick(b.stage, STAGES),
       list(b.technology_focus).map((s) => s.toLowerCase()), list(b.themes).filter((t) => t in THEMES), ['self_reported', 'verified', 'unknown'].includes(b.company_status) ? b.company_status : 'self_reported'], c);
    await q(`UPDATE funding_preferences SET funding_types=$2, stages=$3, target_amount=$4, currency=$5, instrument=$6, timeline=$7, use_of_funds=$8, geo_scope=$9, intl_priority=$10, blocker_policy=$11, weights=$12, updated_at=now() WHERE workspace_id=$1`,
      [ws.id, list(b.funding_types).filter((t) => t in FUNDING_TYPES), list(b.stages).filter((t) => t in STAGES), num(b.target_amount), ['INR', 'USD', 'EUR', 'GBP'].includes(b.currency) ? b.currency : 'INR',
       str(b.instrument, 200), str(b.timeline, 200), str(b.use_of_funds), b.geo_scope === 'india_plus_international' ? 'india_plus_international' : 'india_only',
       ['india_first', 'balanced', 'international_first'].includes(b.intl_priority) ? b.intl_priority : 'india_first', b.blocker_policy === 'flag_only' ? 'flag_only' : 'flag_and_rank_lower',
       Object.keys(weights).length ? weights : null], c);
    await audit({ actor: req.user!.id, workspace: ws.id, action: 'profile.update', ip: req.ip }, c);
  });
  flash(req, 'success', 'Profile saved. Matches now use the updated details.');
  res.redirect(`/w/${ws.id}/profile`);
}));

profileRouter.post('/w/:ws/profile/facts', ...W('fundraiser'), ah(async (req, res) => {
  const ws = req.ws!; const b = req.body;
  if (!(b.key in FACT_KEYS)) throw new HttpError(400, 'Unknown fact.');
  const meta = FACT_KEYS[b.key];
  const vn = meta.numeric ? num(b.value_num) : null;
  const vt = str(b.value_text, 1000);
  if (vn === null && !vt && b.verification !== 'unknown') { flash(req, 'error', 'Enter a value, or mark it as Unknown.'); return res.redirect(`/w/${ws.id}/profile`); }
  await tx(async (c) => {
    await q(`UPDATE profile_facts SET superseded_at=now() WHERE workspace_id=$1 AND key=$2 AND superseded_at IS NULL`, [ws.id, b.key], c);
    await q(`INSERT INTO profile_facts (workspace_id, key, value_num, value_text, currency, period, valid_from, verification, origin, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'manual',$9)`,
      [ws.id, b.key, vn, vt, meta.money ? (['INR', 'USD', 'EUR', 'GBP'].includes(b.currency) ? b.currency : null) : null, str(b.period, 100),
       /^\d{4}-\d{2}-\d{2}$/.test(b.valid_from ?? '') ? b.valid_from : null, ['self_reported', 'verified', 'unknown'].includes(b.verification) ? b.verification : 'self_reported', req.user!.id], c);
    await audit({ actor: req.user!.id, workspace: ws.id, action: 'profile.fact_set', objectType: 'fact', objectId: b.key, ip: req.ip }, c); // value deliberately not logged
  });
  flash(req, 'success', `${meta.label} saved.`);
  res.redirect(`/w/${ws.id}/profile`);
}));

profileRouter.get('/w/:ws/profile/facts/history', ...W('viewer'), ah(async (req, res) => {
  const rows = await q<any>(`SELECT f.*, u.display_name FROM profile_facts f LEFT JOIN users u ON u.id=f.created_by WHERE workspace_id=$1 ORDER BY key, created_at DESC`, [req.ws!.id]);
  res.send(page(req, 'Fact history', html`<h1>Fact history</h1>
    ${rows.length ? html`<table><thead><tr><th>Fact</th><th>Value</th><th>Period</th><th>Status</th><th>Origin</th><th>Recorded</th><th>Current?</th></tr></thead><tbody>
      ${rows.map((f) => html`<tr><td>${FACT_KEYS[f.key]?.label ?? f.key}</td><td>${f.currency ? money(f.value_num, f.currency) : f.value_text ?? f.value_num ?? 'Unknown'}</td><td>${f.period ?? ''} ${f.valid_from ?? ''}</td><td>${f.verification}</td>
      <td>${f.origin}${f.source_excerpt ? html`<br><span class="muted">“${f.source_excerpt}”</span>` : ''}</td><td>${new Date(f.created_at).toISOString().slice(0, 10)} by ${f.display_name ?? '—'}</td><td>${f.superseded_at ? 'No' : 'Yes'}</td></tr>`)}
    </tbody></table>` : empty('No facts yet', 'Add facts from your profile page.')}`).toString());
}));

// ---- Master deck upload + extraction --------------------------------------------------------------
profileRouter.post('/w/:ws/profile/deck', ...W('fundraiser'), upload.single('file'), csrf, ah(async (req, res) => {
  const ws = req.ws!;
  if (req.body.consent !== '1') { flash(req, 'error', 'Please confirm consent to process the deck.'); return res.redirect(`/w/${ws.id}/profile`); }
  const v = await storeUpload(req, req.file, ALLOWED.deck, { title: 'Master pitch deck', kind: 'pitch_deck', isMaster: true }, 'Master deck upload');
  if (v.scan_status === 'quarantined') { flash(req, 'error', 'The file was quarantined by the safety check and was not processed.'); return res.redirect(`/w/${ws.id}/profile`); }
  const row = await one<any>(`SELECT extracted_text FROM document_versions WHERE id=$1`, [v.id]);
  const pages = pagesOf(row.extracted_text);
  let proposals = proposeFromDeck(pages); let method = 'local-rules-v1'; let error: string | null = null;
  try { const ai = await aiPropose('deck', pages); if (ai) { proposals = ai; method = `ai:${process.env.ANTHROPIC_MODEL ?? ''}`; } } catch (e) { error = 'AI extraction unavailable; showing rule-based suggestions.'; }
  const status = pages.length ? 'proposed' : 'failed';
  const ex = await one<any>(`INSERT INTO deck_extractions (workspace_id, document_version_id, status, method, consent_by, consent_at, proposals, error) VALUES ($1,$2,$3,$4,$5,now(),$6,$7) RETURNING id`,
    [ws.id, v.id, status, method, req.user!.id, JSON.stringify(proposals), pages.length ? error : 'No readable text found (the deck may be image-only). Please fill the profile manually.']);
  await audit({ actor: req.user!.id, workspace: ws.id, action: 'deck.extract', objectType: 'deck_extraction', objectId: ex.id, meta: { method, n: proposals.length }, ip: req.ip });
  await notify(ws.id, 'extraction', 'Deck suggestions are ready for review', `/w/${ws.id}/profile/extractions/${ex.id}`, `extraction:${ex.id}`);
  res.redirect(`/w/${ws.id}/profile/extractions/${ex.id}`);
}));

profileRouter.get('/w/:ws/profile/extractions/:id', ...W('viewer'), ah(async (req, res) => {
  const ws = req.ws!;
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const ex = await one<any>(`SELECT e.*, v.filename, v.created_at AS uploaded_at FROM deck_extractions e JOIN document_versions v ON v.id=e.document_version_id WHERE e.id=$1 AND e.workspace_id=$2`, [P(req).id, ws.id]);
  if (!ex) throw new HttpError(404, 'Not found');
  const props: any[] = ex.proposals;
  res.send(page(req, 'Review deck suggestions', html`<h1>Review suggestions from your deck</h1>
    <p>From <strong>${ex.filename}</strong>, uploaded ${new Date(ex.uploaded_at).toISOString().slice(0, 10)}. Method: ${ex.method}. Nothing is added to your profile until you tick it and save.</p>
    <div class="callout warn">Check every value. Figures from decks are often old or projections. Confirmed values are saved as <strong>self-reported</strong>, not verified.</div>
    ${ex.error ? html`<div class="callout warn">${ex.error}</div>` : ''}
    ${ex.status === 'reviewed' ? html`<p class="callout">These suggestions were already reviewed.</p>` : ''}
    ${props.length && ex.status === 'proposed' && can(ws, 'fundraiser') ? html`<form method="post" action="/w/${ws.id}/profile/extractions/${ex.id}">${csrfField(req)}
      <table><thead><tr><th>Use?</th><th>Field</th><th>Suggested value (edit if needed)</th><th>Evidence from deck</th><th>Confidence</th></tr></thead><tbody>
      ${props.map((p, i) => html`<tr><td><input type="checkbox" name="accept" value="${i}" aria-label="Use ${p.label}"></td><td>${p.label}</td>
        <td><input type="text" name="value_${i}" value="${p.value}" aria-label="Value for ${p.label}"></td>
        <td>“${p.excerpt}”${p.page ? html` <span class="muted">(slide ${p.page})</span>` : ''}</td><td>${p.confidence}</td></tr>`)}
      </tbody></table>
      ${field('What period do revenue figures refer to? (if you accept revenue)', 'period', '', { help: 'e.g. FY2025-26' })}
      <button>Add ticked items to profile</button> <button name="discard" value="1" class="secondary">Discard all</button></form>`
      : props.length ? '' : empty('No suggestions', 'We could not find clear details in the deck. You can fill the profile manually.')}
  `).toString());
}));

profileRouter.post('/w/:ws/profile/extractions/:id', ...W('fundraiser'), ah(async (req, res) => {
  const ws = req.ws!;
  if (!uuidOk(P(req).id)) throw new HttpError(404, 'Not found');
  const ex = await one<any>(`SELECT * FROM deck_extractions WHERE id=$1 AND workspace_id=$2 AND status='proposed'`, [P(req).id, ws.id]);
  if (!ex) throw new HttpError(404, 'Not found');
  const accepted = req.body.discard ? [] : ([] as string[]).concat(req.body.accept ?? []).map(Number).filter((i) => ex.proposals[i]);
  await tx(async (c) => {
    for (const i of accepted) {
      const p = ex.proposals[i];
      const value = str(req.body[`value_${i}`], 2000) ?? '';
      if (!value) continue;
      const profileCols: Record<string, string> = { description: 'description', sector: 'sector', sub_sector: 'sub_sector', business_model: 'business_model', customer_type: 'customer_type', stage: 'stage' };
      if (p.field in profileCols) await q(`UPDATE startup_profiles SET ${profileCols[p.field]}=$2, updated_at=now() WHERE workspace_id=$1`, [ws.id, value], c);
      else if (p.field === 'themes') await q(`UPDATE startup_profiles SET themes=array(SELECT DISTINCT unnest(themes || ARRAY[$2]::text[])) WHERE workspace_id=$1`, [ws.id, value], c);
      else if (p.field === 'target_amount') { const [n, cur] = value.split('|'); await q(`UPDATE funding_preferences SET target_amount=$2, currency=coalesce($3,currency) WHERE workspace_id=$1`, [ws.id, Number(n) || null, cur || null], c); }
      else if (p.field === 'use_of_funds' || p.field === 'instrument') await q(`UPDATE funding_preferences SET ${p.field}=$2 WHERE workspace_id=$1`, [ws.id, value], c);
      else if (p.field in FACT_KEYS) {
        const meta = FACT_KEYS[p.field];
        const [n, cur] = value.split('|');
        await q(`UPDATE profile_facts SET superseded_at=now() WHERE workspace_id=$1 AND key=$2 AND superseded_at IS NULL`, [ws.id, p.field], c);
        await q(`INSERT INTO profile_facts (workspace_id, key, value_num, value_text, currency, period, verification, origin, source_document_version_id, source_excerpt, created_by)
          VALUES ($1,$2,$3,$4,$5,$6,'self_reported','deck',$7,$8,$9)`,
          [ws.id, p.field, meta.numeric && Number.isFinite(Number(n)) ? Number(n) : null, meta.numeric ? null : value, meta.money ? cur || null : null,
           p.field === 'revenue_annual' ? str(req.body.period, 100) : null, ex.document_version_id, String(p.excerpt).slice(0, 500), req.user!.id], c);
      }
    }
    await q(`UPDATE deck_extractions SET status='reviewed', reviewed_by=$2, reviewed_at=now() WHERE id=$1`, [ex.id, req.user!.id], c);
    await audit({ actor: req.user!.id, workspace: ws.id, action: 'deck.review', objectType: 'deck_extraction', objectId: ex.id, meta: { accepted: accepted.length }, ip: req.ip }, c);
  });
  flash(req, 'success', accepted.length ? `Added ${accepted.length} item(s) to your profile.` : 'Suggestions discarded.');
  res.redirect(`/w/${ws.id}/profile`);
}));
