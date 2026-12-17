// Minimal auto-escaping HTML templating. Every interpolated value is escaped unless it is SafeHtml.
export class SafeHtml {
  constructor(public readonly value: string) {}
  toString() { return this.value; }
}

export function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function render(v: unknown): string {
  if (v === null || v === undefined || v === false) return '';
  if (v instanceof SafeHtml) return v.value;
  if (Array.isArray(v)) return v.map(render).join('');
  return esc(v);
}

export function html(strings: TemplateStringsArray, ...vals: unknown[]): SafeHtml {
  let out = '';
  strings.forEach((s, i) => {
    out += s;
    if (i < vals.length) out += render(vals[i]);
  });
  return new SafeHtml(out);
}

export const raw = (s: string) => new SafeHtml(s);

/** Only allow http(s) links in href attributes; anything else renders as plain text. */
export function safeHref(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch { return null; }
}

export function extLink(url: string | null | undefined, label?: string): SafeHtml {
  const h = safeHref(url);
  if (!h) return html`<span>${label ?? url ?? 'No link'}</span>`;
  return html`<a href="${h}" rel="noopener noreferrer nofollow" target="_blank">${label ?? h}<span class="sr-only"> (opens external site)</span></a>`;
}
