import { Router } from 'express';
import { q, one, tx } from '../db.js';
import { ah, flash, str, num, list } from '../lib/http.js';
import { html, raw, SafeHtml } from '../lib/html.js';
import { page, csrfField } from '../views/layout.js';
import { requireLogin, workspaceAccess } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { getProfile, getPrefs, currentFacts } from '../domain/repo.js';
import { STAGES, FUNDING_TYPES, ENTITY_TYPES, SECTORS, THEMES, BUSINESS_MODELS } from '../domain/options.js';
import { profileCompleteness } from '../domain/completeness.js';

/**
 * Guided setup: the startup profile in four short steps, in plain language.
 * Writes the same tables as the full profile page, so either can be used to edit later.
 */
export const setupRouter = Router();
const W = [requireLogin, workspaceAccess('fundraiser')];

export const IN_STATES: [string, string][] = [
  ['IN-AP', 'Andhra Pradesh'], ['IN-AR', 'Arunachal Pradesh'], ['IN-AS', 'Assam'], ['IN-BR', 'Bihar'], ['IN-CT', 'Chhattisgarh'],
  ['IN-DL', 'Delhi'], ['IN-GA', 'Goa'], ['IN-GJ', 'Gujarat'], ['IN-HR', 'Haryana'], ['IN-HP', 'Himachal Pradesh'], ['IN-JK', 'Jammu & Kashmir'],
  ['IN-JH', 'Jharkhand'], ['IN-KA', 'Karnataka'], ['IN-KL', 'Kerala'], ['IN-LA', 'Ladakh'], ['IN-MP', 'Madhya Pradesh'], ['IN-MH', 'Maharashtra'],
  ['IN-MN', 'Manipur'], ['IN-ML', 'Meghalaya'], ['IN-MZ', 'Mizoram'], ['IN-NL', 'Nagaland'], ['IN-OR', 'Odisha'], ['IN-PB', 'Punjab'],
  ['IN-RJ', 'Rajasthan'], ['IN-SK', 'Sikkim'], ['IN-TN', 'Tamil Nadu'], ['IN-TG', 'Telangana'], ['IN-TR', 'Tripura'], ['IN-UP', 'Uttar Pradesh'],
  ['IN-UT', 'Uttarakhand'], ['IN-WB', 'West Bengal'], ['IN-AN', 'Andaman & Nicobar'], ['IN-CH', 'Chandigarh'], ['IN-DH', 'Dadra, Nagar Haveli, Daman & Diu'],
  ['IN-LD', 'Lakshadweep'], ['IN-PY', 'Puducherry'],
];
const STATE_CODES = new Set(IN_STATES.map(([c]) => c));

const STEPS = ['Your startup', 'Where you are', 'What you’re raising', 'Extras'];
const UNITS: [string, string, number][] = [['lakh', '₹ lakh', 1e5], ['crore', '₹ crore', 1e7]];

/** Split a rupee amount into a friendly number + unit for the form. */
function toUnits(v: number | null | undefined): { n: string; unit: string } {
  if (v == null) return { n: '', unit: 'lakh' };
  if (v >= 1e7 && v % 1e5 === 0 && (v / 1e7) * 100 % 1 === 0) return { n: String(+(v / 1e7).toFixed(2)), unit: 'crore' };
  return { n: String(+(v / 1e5).toFixed(2)), unit: 'lakh' };
}
function fromUnits(n: unknown, unit: unknown): number | null {
  const v = num(n);
  if (v === null || v < 0) return null;
  const mult = UNITS.find(([u]) => u === unit)?.[2] ?? 1e5;
  return Math.round(v * mult);
}

const choice = (type: 'radio' | 'checkbox', name: string, value: string, label: string, on: boolean, hint?: string) =>
  html`<label class="choice"><input type="${type}" name="${name}" value="${value}" ${on ? raw('checked') : ''}><span>${label}${hint ? html`<small>${hint}</small>` : ''}</span></label>`;
const group = (legend: string, help: string | null, body: SafeHtml) =>
  html`<fieldset class="field"><legend>${legend}</legend>${help ? html`<p class="help">${help}</p>` : ''}<div class="choices">${body}</div></fieldset>`;
const amountField = (label: string, name: string, value: number | null | undefined, help: string) => {
  const a = toUnits(value);
  return html`<div class="field"><label for="f-${name}">${label}</label><p class="help">${help}</p>
    <div class="amount"><input id="f-${name}" name="${name}" type="number" min="0" step="any" inputmode="decimal" value="${a.n}">
    <select name="${name}_unit" aria-label="${label} unit">${UNITS.map(([u, l]) => html`<option value="${u}" ${a.unit === u ? raw('selected') : ''}>${l}</option>`)}</select></div></div>`;
};

function stepper(step: number, base: string) {
  return html`<ol class="stepper" aria-label="Setup steps">${STEPS.map((s, i) => {
    const n = i + 1;
    const cls = n === step ? 'now' : n < step ? 'done' : '';
    return html`<li class="${cls}" ${n === step ? raw('aria-current="step"') : ''}><a href="${base}/setup?step=${n}"><span class="dot">${n < step ? '✓' : String(n)}</span>${s}</a></li>`;
  })}</ol>`;
}

setupRouter.get('/w/:ws/setup', ...W, ah(async (req, res) => {
  const ws = req.ws!;
  const base = `/w/${ws.id}`;
  const step = Math.min(4, Math.max(1, Number(req.query.step) || 1));
  const [p, prefs, facts, w, comp] = await Promise.all([getProfile(ws.id), getPrefs(ws.id), currentFacts(ws.id),
    one<any>(`SELECT legal_name, trading_name FROM workspaces WHERE id=$1`, [ws.id]), profileCompleteness(ws.id)]);
  const geos: string[] = p.operating_geographies ?? [];
  let body: SafeHtml;
  if (step === 1) {
    body = html`
      <h2>Tell us about your startup</h2>
      <p class="muted">This takes about 3 minutes. Everything stays private to your team.</p>
      <div class="field"><label for="f-trading_name">Startup name</label><input id="f-trading_name" name="trading_name" type="text" value="${w.trading_name ?? w.legal_name ?? ''}"></div>
      <div class="field"><label for="f-description">What does your startup do?</label><p class="help">One or two sentences, e.g. “Crop advice app for smallholder farmers”.</p>
        <textarea id="f-description" name="description" rows="3" maxlength="600">${p.description ?? ''}</textarea></div>
      ${group('Sector', 'Pick the closest one.', html`${Object.entries(SECTORS).map(([k, l]) => choice('radio', 'sector', k, l, p.sector === k))}`)}
      ${group('Who pays you?', null, html`${Object.entries(BUSINESS_MODELS).map(([k, l]) => choice('radio', 'business_model', k, l, p.business_model === k))}`)}
      ${group('Company type', 'Many government schemes need a registered company.', html`${Object.entries(ENTITY_TYPES).map(([k, l]) => choice('radio', 'entity_type', k, l, p.entity_type === k))}`)}
      <div class="field"><label for="f-website">Website <span class="muted">(optional)</span></label><input id="f-website" name="website" type="url" placeholder="https://" value="${p.website ?? ''}"></div>`;
  } else if (step === 2) {
    const dpiit = facts.dpiit_recognised?.value_text ?? '';
    body = html`
      <h2>Where are you today?</h2>
      ${group('Stage', null, html`${choice('radio', 'stage', 'idea', 'Idea', p.stage === 'idea', 'No product yet')}${choice('radio', 'stage', 'pre_seed', 'Pre-seed', p.stage === 'pre_seed', 'Prototype or first users')}${choice('radio', 'stage', 'seed', 'Seed', p.stage === 'seed', 'Product live, early revenue')}${choice('radio', 'stage', 'series_a', 'Series A', p.stage === 'series_a', 'Growing revenue')}${choice('radio', 'stage', 'series_b', 'Series B', p.stage === 'series_b')}${choice('radio', 'stage', 'later', 'Later stage', p.stage === 'later')}`)}
      <fieldset class="field"><legend>Where do you operate?</legend><p class="help">Tick every state where you work. Some schemes are state-specific.</p>
        <label class="choice wide"><input type="checkbox" name="all_india" value="1" ${geos.includes('IN') ? raw('checked') : ''}><span>All of India</span></label>
        <details class="states" ${geos.some((g) => g !== 'IN') ? raw('open') : ''}><summary>Choose states</summary>
          <div class="choices small">${IN_STATES.map(([c, l]) => choice('checkbox', 'states', c, l, geos.includes(c)))}</div></details>
      </fieldset>
      <div class="field"><label for="f-incorporation_date">When was the company registered?</label><p class="help">Leave blank if not registered yet. Many programmes only accept companies under 7 or 10 years old.</p>
        <input id="f-incorporation_date" name="incorporation_date" type="date" value="${p.incorporation_date ?? ''}"></div>
      ${group('Are you recognised as a startup by DPIIT?', 'Most Indian government schemes require this.', html`${choice('radio', 'dpiit', 'yes', 'Yes', dpiit === 'yes')}${choice('radio', 'dpiit', 'no', 'No', dpiit === 'no')}${choice('radio', 'dpiit', '', 'Not sure', !dpiit)}`)}
      <div class="field"><label for="f-team">Full-time team size <span class="muted">(optional)</span></label><input id="f-team" name="team_size" type="number" min="0" inputmode="numeric" value="${facts.team_size?.value_num ?? ''}"></div>`;
  } else if (step === 3) {
    const ft: string[] = prefs.funding_types ?? [];
    body = html`
      <h2>What are you looking for?</h2>
      ${group('Types of funding', 'Pick all that you would consider.', html`${Object.entries(FUNDING_TYPES).filter(([k]) => k !== 'other').map(([k, l]) => choice('checkbox', 'funding_types', k, l, ft.includes(k)))}`)}
      ${amountField('How much do you want to raise?', 'target', prefs.target_amount, 'An estimate is fine. Example: 50 lakh, or 2 crore.')}
      ${amountField('Revenue in the last 12 months', 'revenue', facts.revenue_annual?.value_num ?? null, 'Leave blank if you have no revenue yet or prefer not to say.')}
      ${group('Where should we look?', null, html`${choice('radio', 'geo_scope', 'india_only', 'India only', prefs.geo_scope === 'india_only')}${choice('radio', 'geo_scope', 'india_plus_international', 'India and international', prefs.geo_scope === 'india_plus_international', 'Indian results shown first')}`)}
      <div class="field"><label for="f-timeline">When do you want to close? <span class="muted">(optional)</span></label><input id="f-timeline" name="timeline" type="text" placeholder="e.g. by June 2027" value="${prefs.timeline ?? ''}"></div>`;
  } else {
    const wl = facts.women_led?.value_text ?? '';
    body = html`
      <h2>A few optional extras</h2>
      <p class="muted">These help with impact-focused grants and prizes. Skip anything you like.</p>
      ${group('Impact themes', null, html`${Object.entries(THEMES).map(([k, l]) => choice('checkbox', 'themes', k, l, (p.themes ?? []).includes(k)))}`)}
      ${group('Is your startup women-led?', 'Optional and private to your team. Some programmes are only for women-led startups.', html`${choice('radio', 'women_led', 'yes', 'Yes', wl === 'yes')}${choice('radio', 'women_led', 'no', 'No', wl === 'no')}${choice('radio', 'women_led', '', 'Prefer not to say', !wl)}`)}
      <div class="callout">Have a pitch deck? <a href="${base}/profile#f-deck">Upload it on your profile</a> and FundScout will suggest more details for you to approve.</div>`;
  }
  res.send(page(req, 'Set up your profile', html`
    <div class="setup">
      ${stepper(step, base)}
      <div class="meter" role="img" aria-label="Profile ${comp.pct}% complete"><span style="width:${comp.pct}%"></span></div>
      <p class="muted small">Profile ${comp.pct}% complete</p>
      <form method="post" action="${base}/setup?step=${step}" class="card">${csrfField(req)}
        ${body}
        <div class="setup-actions">
          ${step > 1 ? html`<a class="btn secondary" href="${base}/setup?step=${step - 1}">Back</a>` : html`<span></span>`}
          <span class="row"><a href="${base}/opportunities" class="skip">Skip for now</a>
          <button>${step < 4 ? 'Save and continue' : 'Finish and see my matches'}</button></span>
        </div>
      </form>
    </div>`).toString());
}));

async function setFact(c: any, wsId: string, key: string, userId: string, v: { num?: number | null; text?: string | null; currency?: string | null }) {
  await q(`UPDATE profile_facts SET superseded_at=now() WHERE workspace_id=$1 AND key=$2 AND superseded_at IS NULL`, [wsId, key], c);
  await q(`INSERT INTO profile_facts (workspace_id, key, value_num, value_text, currency, verification, origin, created_by) VALUES ($1,$2,$3,$4,$5,'self_reported','manual',$6)`,
    [wsId, key, v.num ?? null, v.text ?? null, v.currency ?? null, userId], c);
}

setupRouter.post('/w/:ws/setup', ...W, ah(async (req, res) => {
  const ws = req.ws!; const b = req.body; const uid = req.user!.id;
  const step = Math.min(4, Math.max(1, Number(req.query.step) || 1));
  const pick = (v: unknown, allowed: object) => (typeof v === 'string' && v in allowed ? v : null);
  const facts = await currentFacts(ws.id);
  await tx(async (c) => {
    if (step === 1) {
      const name = str(b.trading_name, 200);
      if (name) await q(`UPDATE workspaces SET trading_name=$2 WHERE id=$1`, [ws.id, name], c);
      await q(`UPDATE startup_profiles SET description=$2, sector=$3, business_model=$4, entity_type=$5, website=$6, updated_at=now() WHERE workspace_id=$1`,
        [ws.id, str(b.description, 600), pick(b.sector, SECTORS), pick(b.business_model, BUSINESS_MODELS), pick(b.entity_type, ENTITY_TYPES), str(b.website, 300)], c);
    } else if (step === 2) {
      const stage = pick(b.stage, STAGES);
      const states = list(b.states).filter((s) => STATE_CODES.has(s));
      const geos = [...(b.all_india === '1' ? ['IN'] : []), ...states];
      const date = typeof b.incorporation_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.incorporation_date) ? b.incorporation_date : null;
      await q(`UPDATE startup_profiles SET stage=$2, operating_geographies=$3, incorporation_date=$4, country_of_incorporation=coalesce(country_of_incorporation, CASE WHEN $5 THEN 'IN' END), updated_at=now() WHERE workspace_id=$1`,
        [ws.id, stage, geos, date, geos.length > 0], c);
      // Raising for the current stage, unless the founder already chose stages on the full profile page.
      if (stage) await q(`UPDATE funding_preferences SET stages=CASE WHEN cardinality(stages)=0 THEN ARRAY[$2]::text[] ELSE stages END, updated_at=now() WHERE workspace_id=$1`, [ws.id, stage], c);
      if ((b.dpiit === 'yes' || b.dpiit === 'no') && facts.dpiit_recognised?.value_text !== b.dpiit) await setFact(c, ws.id, 'dpiit_recognised', uid, { text: b.dpiit });
      const team = num(b.team_size);
      if (team !== null && team >= 0 && team !== Number(facts.team_size?.value_num)) await setFact(c, ws.id, 'team_size', uid, { num: Math.round(team) });
    } else if (step === 3) {
      await q(`UPDATE funding_preferences SET funding_types=$2, target_amount=$3, currency='INR', geo_scope=$4, timeline=$5, updated_at=now() WHERE workspace_id=$1`,
        [ws.id, list(b.funding_types).filter((t) => t in FUNDING_TYPES), fromUnits(b.target, b.target_unit),
         b.geo_scope === 'india_plus_international' ? 'india_plus_international' : 'india_only', str(b.timeline, 200)], c);
      const rev = fromUnits(b.revenue, b.revenue_unit);
      if (rev !== null && rev !== Number(facts.revenue_annual?.value_num)) await setFact(c, ws.id, 'revenue_annual', uid, { num: rev, currency: 'INR' });
    } else {
      await q(`UPDATE startup_profiles SET themes=$2, updated_at=now() WHERE workspace_id=$1`, [ws.id, list(b.themes).filter((t) => t in THEMES)], c);
      if ((b.women_led === 'yes' || b.women_led === 'no') && facts.women_led?.value_text !== b.women_led) await setFact(c, ws.id, 'women_led', uid, { text: b.women_led });
    }
    await audit({ actor: uid, workspace: ws.id, action: 'profile.setup_step', objectType: 'profile', objectId: String(step), ip: req.ip }, c);
  });
  if (step < 4) return res.redirect(`/w/${ws.id}/setup?step=${step + 1}`);
  flash(req, 'success', 'Profile saved. Here are the opportunities that fit you best.');
  res.redirect(`/w/${ws.id}/opportunities?sort=fit`);
}));
