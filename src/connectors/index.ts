import { q, one } from '../db.js';
import { safeFetch, robotsAllows, FetchBlockedError } from '../lib/safeFetch.js';
import { htmlToText, proposeOpportunity } from '../domain/extract/text.js';
import { sha256 } from '../lib/crypto.js';
import { storage } from '../lib/storage.js';

export type Source = { id: string; name: string; url: string; connector_type: 'manual' | 'http_page' | 'rss'; config: any; consecutive_failures: number };
export type RunOutcome = { fetchStatus: 'ok' | 'unchanged' | 'blocked' | 'error' | 'robots_disallowed'; message: string };

/**
 * Connectors are modular: add a new type by implementing `run` and registering it below.
 * Every connector only reads public content, respects robots.txt, goes through the SSRF-safe fetcher,
 * and never publishes directly — it creates review items for curators.
 */
export interface Connector { run(src: Source): Promise<RunOutcome> }

async function lastHash(sourceId: string) {
  return (await one<{ content_hash: string }>(`SELECT content_hash FROM source_observations WHERE source_id=$1 AND content_hash IS NOT NULL ORDER BY observed_at DESC LIMIT 1`, [sourceId]))?.content_hash;
}

async function observe(src: Source, o: { url: string; finalUrl?: string; http?: number; status: RunOutcome['fetchStatus']; hash?: string; bytes?: number; key?: string; changed?: boolean; error?: string }) {
  await q(`INSERT INTO source_observations (source_id, url, final_url, http_status, fetch_status, content_hash, content_bytes, storage_key, changed, error) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [src.id, o.url, o.finalUrl ?? null, o.http ?? null, o.status, o.hash ?? null, o.bytes ?? null, o.key ?? null, !!o.changed, o.error ?? null]);
}

async function guardedGet(src: Source) {
  if (!(await robotsAllows(src.url))) {
    await observe(src, { url: src.url, status: 'robots_disallowed', error: 'robots.txt disallows this path' });
    return null;
  }
  return safeFetch(src.url);
}

const httpPage: Connector = {
  async run(src) {
    const r = await guardedGet(src);
    if (!r) return { fetchStatus: 'robots_disallowed', message: 'robots.txt disallows this page; switch to manual curation or an official API/feed.' };
    if (r.status >= 400) {
      await observe(src, { url: src.url, finalUrl: r.finalUrl, http: r.status, status: 'error', error: `HTTP ${r.status}` });
      return { fetchStatus: 'error', message: `HTTP ${r.status}` };
    }
    const { title, text } = htmlToText(r.body.toString('utf8'));
    // Optional CSS-free narrowing: only hash the region between two marker strings, to ignore unrelated page chrome.
    const start = src.config?.start_marker ? text.indexOf(src.config.start_marker) : -1;
    const region = start >= 0 ? text.slice(start, src.config?.end_marker ? text.indexOf(src.config.end_marker, start) >>> 0 : undefined) : text;
    const hash = sha256(region);
    const prev = await lastHash(src.id);
    if (prev === hash) {
      await observe(src, { url: src.url, finalUrl: r.finalUrl, http: r.status, status: 'unchanged', hash, bytes: r.body.length });
      return { fetchStatus: 'unchanged', message: 'No change since last check.' };
    }
    const key = await storage.put(`sources/${src.id}`, Buffer.from(region, 'utf8'));
    await observe(src, { url: src.url, finalUrl: r.finalUrl, http: r.status, status: 'ok', hash, bytes: r.body.length, key, changed: !!prev });
    await q(`INSERT INTO review_items (kind, source_id, details) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [prev ? 'source_changed' : 'new_extraction', src.id,
      { title, url: r.finalUrl, proposals: proposeOpportunity(region, title), sample: region.slice(0, 1500), note: prev ? 'Page content changed since the last check. Review linked opportunities for deadline, amount, eligibility or status changes.' : 'First successful check of this source. Create or link opportunity records from it.' }]);
    return { fetchStatus: 'ok', message: prev ? 'Content changed — sent to review.' : 'First snapshot stored — sent to review.' };
  },
};

const rss: Connector = {
  async run(src) {
    const r = await guardedGet(src);
    if (!r) return { fetchStatus: 'robots_disallowed', message: 'robots.txt disallows this feed.' };
    if (r.status >= 400) { await observe(src, { url: src.url, http: r.status, status: 'error', error: `HTTP ${r.status}` }); return { fetchStatus: 'error', message: `HTTP ${r.status}` }; }
    const xml = r.body.toString('utf8');
    const hash = sha256(xml);
    if ((await lastHash(src.id)) === hash) { await observe(src, { url: src.url, http: r.status, status: 'unchanged', hash }); return { fetchStatus: 'unchanged', message: 'No new items.' }; }
    const items = [...xml.matchAll(/<(item|entry)[\s>][\s\S]*?<\/\1>/g)].slice(0, 50).map((m) => {
      const s = m[0];
      const pick = (tag: string) => (s.match(new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`))?.[1] ?? '').trim();
      const link = pick('link') || (s.match(/<link[^>]*href="([^"]+)"/)?.[1] ?? '');
      return { title: pick('title'), link, date: pick('pubDate') || pick('updated') || pick('published') };
    });
    await observe(src, { url: src.url, http: r.status, status: 'ok', hash, bytes: xml.length, changed: true });
    let created = 0;
    for (const it of items) {
      if (!it.link) continue;
      const seen = await one(`SELECT 1 FROM review_items WHERE source_id=$1 AND details->>'url'=$2`, [src.id, it.link]);
      if (seen) continue;
      await q(`INSERT INTO review_items (kind, source_id, details, state) VALUES ('new_extraction',$1,$2,'open') ON CONFLICT DO NOTHING`, [src.id, { title: it.title, url: it.link, date: it.date, note: 'New feed item. Check whether it is a funding opportunity.' }]);
      created++;
    }
    return { fetchStatus: 'ok', message: `${created} new feed item(s) sent to review.` };
  },
};

const manual: Connector = {
  async run(src) {
    await observe(src, { url: src.url, status: 'unchanged', error: 'Manual source: curators check this source by hand.' });
    return { fetchStatus: 'unchanged', message: 'Manual source — no automatic fetching.' };
  },
};

export const connectors: Record<Source['connector_type'], Connector> = { http_page: httpPage, rss, manual };

export async function runSource(sourceId: string): Promise<RunOutcome> {
  const src = await one<Source & { status: string }>(`SELECT * FROM sources WHERE id=$1`, [sourceId]);
  if (!src) return { fetchStatus: 'error', message: 'Source not found' };
  if (src.status === 'paused' || src.status === 'draft') return { fetchStatus: 'blocked', message: `Source is ${src.status}.` };
  let out: RunOutcome;
  try { out = await connectors[src.connector_type].run(src); }
  catch (e) {
    const msg = e instanceof FetchBlockedError ? e.message : (e as Error).message?.slice(0, 300) || 'Unknown error';
    await observe(src, { url: src.url, status: e instanceof FetchBlockedError ? 'blocked' : 'error', error: msg });
    out = { fetchStatus: 'error', message: msg };
  }
  const failed = out.fetchStatus === 'error' || out.fetchStatus === 'blocked' || out.fetchStatus === 'robots_disallowed';
  await q(`UPDATE sources SET last_run_at=now(), last_success_at=CASE WHEN $2 THEN last_success_at ELSE now() END, last_error=CASE WHEN $2 THEN $3 ELSE NULL END,
    consecutive_failures=CASE WHEN $2 THEN consecutive_failures+1 ELSE 0 END, status=CASE WHEN $2 AND consecutive_failures+1 >= 3 THEN 'error' ELSE status END WHERE id=$1`, [src.id, failed, out.message]);
  if (failed && src.consecutive_failures + 1 >= 3) {
    await q(`INSERT INTO review_items (kind, source_id, details) VALUES ('source_error',$1,$2) ON CONFLICT DO NOTHING`, [src.id, { error: out.message }]);
  } else if (!failed) {
    // A successful check refreshes freshness of opportunities that cite this source.
    await q(`UPDATE opportunities SET last_checked_at=now() WHERE id IN (SELECT opportunity_id FROM opportunity_sources WHERE source_id=$1)`, [src.id]);
  }
  return out;
}
