import { config } from '../../config.js';
import { redactPII, Proposal } from './text.js';

/**
 * Optional LLM extraction. Only used when AI_PROVIDER=anthropic and the user consented for this item.
 * Text is redacted (emails/phones) and truncated before sending. The prompt forbids inventing values and
 * requires a verbatim excerpt for each proposal; proposals without a verbatim excerpt are dropped.
 */
export const aiEnabled = () => config.aiProvider === 'anthropic' && !!config.anthropicKey;

export async function aiPropose(kind: 'deck' | 'opportunity', pages: string[]): Promise<Proposal[] | null> {
  if (!aiEnabled()) return null;
  const text = redactPII(pages.map((p, i) => `--- page ${i + 1} ---\n${p}`).join('\n')).slice(0, 60_000);
  const fields = kind === 'deck'
    ? 'description, sector, sub_sector, business_model, customer_type, stage, themes, revenue_annual (value|CURRENCY), customers, team_size, target_amount (value|CURRENCY), instrument, use_of_funds, geography_served, pilots, partnerships'
    : 'name, funder, category (grant|government_scheme|equity|debt|accelerator|prize|other), deadline (YYYY-MM-DD), amount_max (value|CURRENCY), eligibility_text, application_url, sectors';
  const body = {
    model: config.anthropicModel,
    max_tokens: 2000,
    system: 'You extract facts from documents. Never invent or estimate values. Only propose a field if the text states it. ' +
      'For each proposal give a verbatim excerpt copied exactly from the text, and the page number. Respond with JSON only: ' +
      '{"proposals":[{"field":"","value":"","excerpt":"","page":1,"confidence":"high|medium|low"}]}',
    messages: [{ role: 'user', content: `Fields to look for: ${fields}\n\nDocument text:\n${text}` }],
  };
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': config.anthropicKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  if (!r.ok) throw new Error(`AI extraction failed with status ${r.status}`);
  const j: any = await r.json();
  const out = String(j?.content?.[0]?.text ?? '');
  const json = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
  const haystack = pages.join('\n').replace(/\s+/g, ' ').toLowerCase();
  return (json.proposals ?? [])
    .filter((p: any) => p && typeof p.field === 'string' && typeof p.value === 'string' && typeof p.excerpt === 'string')
    .filter((p: any) => haystack.includes(p.excerpt.replace(/\s+/g, ' ').toLowerCase().slice(0, 80))) // drop anything not grounded in the text
    .map((p: any) => ({ field: p.field, label: p.field.replace(/_/g, ' '), value: p.value, excerpt: p.excerpt, page: Number(p.page) || null, confidence: ['high', 'medium', 'low'].includes(p.confidence) ? p.confidence : 'low' }));
}
